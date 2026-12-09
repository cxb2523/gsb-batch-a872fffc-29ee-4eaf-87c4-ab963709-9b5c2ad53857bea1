// Minimal Chrome DevTools Protocol client built on Node's global WebSocket.
// No third-party dependencies.
export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  static async attach(port, retries = 60) {
    for (let i = 0; i < retries; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = await res.json();
        const page = list.find(x => x.type === "page");
        if (page && page.webSocketDebuggerUrl) {
          const cdp = new CDP(page.webSocketDebuggerUrl);
          await cdp.open();
          return cdp;
        }
      } catch { /* retry until the browser's debug socket is up */ }
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error("could not attach to the browser on port " + port);
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(this.wsUrl));
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("websocket error")));
      ws.addEventListener("message", ev => this.onMessage(ev.data));
    });
  }

  onMessage(raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === "string" ? raw : raw.toString()); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    const ls = this.listeners.get(msg.method);
    if (ls) for (const fn of ls) { try { fn(msg.params); } catch { /* ignore */ } }
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}, timeoutMs = 120000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("timeout: " + method));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, timeoutMs = 120000) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    }, timeoutMs);
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error("eval exception: " + ((d.exception && d.exception.description) || d.text));
    }
    return res.result && res.result.value;
  }

  close() {
    try { this.ws && this.ws.close(); } catch { /* already gone */ }
  }
}
