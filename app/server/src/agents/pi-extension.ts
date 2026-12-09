import { readFileSync } from 'node:fs';
import { MCP_SERVER_NAME, type RequestOf } from '@sakkan/shared';
import { postHook } from './hook-client.js';
import type { BridgeConfig } from './terminal-files.js';
export const mcpEnv = { url: 'SAKKAN_MCP_URL', token: 'SAKKAN_MCP_TOKEN' } as const;
type Server = { type: 'streamable-http'; url: string; headers: { Authorization: string }; exposure: 'direct' };
type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Entry = { id: string; type: string; message?: { role: string; content: Content[] | string } };
type Context = {
  sessionManager: {
    getSessionFile(): string | undefined;
    getSessionId(): string;
    getBranch(): Entry[];
    getLeafId?(): string | null;
  };
  ui?: { notify(message: string, level: 'warning'): void };
  isIdle?(): boolean;
};
type Pi = {
  registerMcpServer(name: string, server: Server): void;
  on?(event: string, fn: (e: { aborted?: boolean }, ctx: Context) => void | Promise<void>): void;
  sendUserMessage?(content: Content[]): void;
};
type Turn = Pick<RequestOf<'piSettled'>['body'], 'cursor' | 'text' | 'delivery'>;
type Active = { id: string; sentAt: string; entryId?: string; accepted: boolean };
const handoffWarning = 'Sakkan 尚未確認終端交接，請先不要在這個對話工作；連線後會自動重試。';
function register(pi: Pi, url: string | undefined, token: string | undefined) {
  if (!url || !token) throw Error('Sakkan MCP configuration is missing');
  pi.registerMcpServer(MCP_SERVER_NAME, {
    type: 'streamable-http',
    url,
    headers: { Authorization: `Bearer ${token}` },
    exposure: 'direct',
  });
}
function position(ctx: Context) {
  try {
    // null is a known empty branch; undefined means the leaf could not be read.
    return ctx.sessionManager.getLeafId?.();
  } catch {
    return undefined;
  }
}
const textOf = (entry?: Entry) => {
  const content = entry?.message?.content;
  return typeof content === 'string'
    ? content
    : (content ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
};
function batchOf(entry?: Entry): string | undefined {
  if (entry?.type !== 'message' || entry.message?.role !== 'user') return;
  const text = textOf(entry),
    split = text.indexOf('\n\n');
  if (split < 0) return;
  try {
    const id = JSON.parse(text.slice(0, split)).batch_id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return;
  }
}
// Only the user message carrying our receipt can own its assistant output on this branch.
function settledTurn(ctx: Context, active: Active | undefined, aborted: boolean): Turn | undefined {
  const branch = ctx.sessionManager.getBranch();
  let user: Entry | undefined, assistant: Entry | undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    // A custom message can start a separate run without a new `user` entry.
    if (entry.type === 'custom_message') break;
    if (entry.type !== 'message') continue;
    if (entry.message?.role === 'user') {
      user = entry;
      break;
    }
    if (entry.message?.role === 'assistant') assistant ??= entry;
  }
  const cursor = branch.at(-1)?.id ?? position(ctx) ?? 'empty';
  const marked = batchOf(user),
    batch_id = active?.id ?? marked;
  if (!batch_id) return aborted ? undefined : { cursor, text: '' };
  if (!aborted && marked !== batch_id && active?.sentAt === cursor) return; // repeat of the event which offered this batch
  const status =
    aborted || marked !== batch_id || (active?.entryId && user?.id !== active.entryId) ? 'aborted' : 'completed';
  return { cursor, delivery: { batch_id, status }, text: status === 'completed' ? textOf(assistant) : '' };
}
const identity = (ctx: Context, config: BridgeConfig) => ({
  work: config.work,
  agent: config.agent,
  session: ctx.sessionManager.getSessionId(),
  file: ctx.sessionManager.getSessionFile() ?? null,
});
// One queue per pi session. The pending request only changes after its response is received.
class Delivery {
  private active?: Active;
  private pending?: Turn;
  closed = false;
  constructor(
    private pi: Pi,
    private config: BridgeConfig,
  ) {}
  private post(ctx: Context, end: Turn) {
    return postHook(this.config, 'piSettled', { ...identity(ctx, this.config), ...end }, position(ctx));
  }
  private async confirm(ctx: Context) {
    const active = this.active;
    if (!active || active.accepted) return true;
    // pi defers sendUserMessage until agent_settled's handlers return. A request to enqueue is not a receipt.
    active.entryId ??= ctx.sessionManager.getBranch().find((e) => batchOf(e) === active.id)?.id;
    if (!active.entryId) return false;
    const receipt: Turn = { cursor: active.entryId, text: '', delivery: { batch_id: active.id, status: 'accepted' } };
    active.accepted = !!(await this.post(ctx, receipt));
    return active.accepted;
  }
  settle(ctx: Context, aborted: boolean) {
    // Never replace an unconfirmed completion with a later private turn.
    this.pending ??= settledTurn(ctx, this.active, aborted);
    if (!this.active && this.pending?.delivery?.status === 'completed') {
      // Rebinding the extension can lose an acceptance that pi already recorded in the session.
      this.active = { id: this.pending.delivery.batch_id, sentAt: this.pending.cursor, accepted: false };
    }
  }
  async flush(ctx: Context) {
    if (this.closed) return;
    if (this.pending?.delivery?.status !== 'aborted' && !(await this.confirm(ctx))) return;
    if (this.closed || !this.pending || ctx.isIdle?.() === false) return;
    const result = await this.post(ctx, this.pending);
    if (!result || this.closed) return;
    if (this.pending.delivery) this.active = undefined;
    if (!result.input) {
      this.pending = undefined;
      return;
    }
    // Ownership can change while pi is busy or offline. Re-fetch the offer before any later send.
    if (ctx.isIdle?.() === false) return;
    const { batch_id, text, images } = result.input;
    const branch = ctx.sessionManager.getBranch();
    // A response retry or extension reload must not inject the same user message twice.
    if (!branch.some((e) => batchOf(e) === batch_id) && this.active?.id !== batch_id) {
      if (!this.pi.sendUserMessage) return;
      this.pi.sendUserMessage([
        { type: 'text', text },
        ...images.map((i) => ({ type: 'image' as const, data: i.base64, mimeType: i.mime })),
      ]);
    }
    this.active = { id: batch_id, sentAt: branch.at(-1)?.id ?? 'empty', accepted: false };
    this.pending = undefined;
    await this.confirm(ctx);
  }
  async shutdown(ctx: Context) {
    if (this.pending?.delivery) {
      if (this.pending.delivery.status === 'aborted' || (await this.confirm(ctx))) await this.post(ctx, this.pending);
    } else if (this.active) {
      await this.post(ctx, {
        cursor: position(ctx) ?? this.active.sentAt,
        text: '',
        delivery: { batch_id: this.active.id, status: 'aborted' },
      });
    }
  }
}
function terminal(pi: Pi, config: BridgeConfig) {
  let session: Delivery | undefined;
  let timer: NodeJS.Timeout | undefined;
  let ready = false,
    registered = false,
    warned = false;
  let chain = Promise.resolve();
  const enqueue = (run: (s: Delivery) => Promise<void>) => {
    const current = session;
    return (chain = chain
      .then(() => (current && !current.closed ? run(current) : undefined))
      .catch(() => {
        // The server can be offline. Keep the pending request and never log its contents.
      }));
  };
  const warn = (ctx: Context) => {
    if (warned) return;
    warned = true;
    if (ctx.ui) ctx.ui.notify(handoffWarning, 'warning');
    else console.warn(handoffWarning);
  };
  async function heartbeat(ctx: Context) {
    try {
      if (!registered) {
        register(pi, config.mcpUrl, config.mcpToken ?? readFileSync(config.tokenPath, 'utf8'));
        registered = true;
      }
      ready = !!(await postHook(config, 'piHeartbeat', identity(ctx, config), position(ctx)));
    } catch {
      ready = false;
    }
    if (!ready) warn(ctx);
    else warned = false;
  }
  pi.on?.('session_start', (_, ctx) => {
    clearInterval(timer);
    if (session) session.closed = true;
    session = new Delivery(pi, config);
    ready = warned = false;
    const beat = () =>
      enqueue(async (s) => {
        await heartbeat(ctx);
        if (ready) await s.flush(ctx);
      });
    timer = setInterval(() => void beat(), 10000).unref();
    return beat();
  });
  pi.on?.('session_tree', (_, ctx) => enqueue(() => heartbeat(ctx)));
  pi.on?.('session_shutdown', async (_, ctx) => {
    clearInterval(timer);
    const old = session;
    if (old) old.closed = true;
    session = undefined;
    await chain;
    try {
      await old?.shutdown(ctx);
    } catch {
      /* Reclaim handles persisted batches while offline. */
    }
    await postHook(config, 'piHeartbeat', identity(ctx, config), position(ctx)).catch(() => {});
  });
  pi.on?.('agent_settled', (e, ctx) =>
    enqueue(async (s) => {
      s.settle(ctx, !!e.aborted);
      if (ready) await s.flush(ctx);
    }),
  );
}
// pi rebinds the cached extension factory when a managed session forks in the same process.
// Retain the credential privately for that same MCP URL; never re-export it to child environments.
let managed: { url: string; token: string } | undefined;
export default function sakkan(pi: Pi, config?: BridgeConfig) {
  if (config) return terminal(pi, config);
  const url = process.env[mcpEnv.url],
    token = process.env[mcpEnv.token];
  delete process.env[mcpEnv.token];
  if (token && url) managed = { url, token };
  register(pi, url, token ?? (managed?.url === url ? managed?.token : undefined));
}
