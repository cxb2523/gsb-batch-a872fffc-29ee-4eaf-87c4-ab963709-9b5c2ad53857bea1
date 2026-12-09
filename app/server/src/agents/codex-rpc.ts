import { AgentFailure, publicError } from './adapter.js';
import { currentDebugLog } from '../debug-log.js';
import { closeChild, startChild } from '../platform/agent-process.js';
import { readJsonLines } from './json-lines.js';
import { modelRequest } from './model-control.js';

// Only the fields used by this client, from app-server generate-ts (0.144.5).
export type RpcId = number | string;
export type Params = Record<string, unknown>;
export function isObject(value: unknown): value is Params {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const timeouts = new Map([
  ['initialize', 60_000],
  ['thread/start', 60_000],
  ['thread/resume', 60_000],
  ['thread/fork', 60_000],
  ['model/list', 30_000],
  ['config/read', 30_000],
]);
export type TurnError = { message?: string; codexErrorInfo?: unknown };
export function codexError(error: TurnError): AgentFailure {
  // Provider payloads can contain secrets: classify them, never display them.
  const detail = `${error.message ?? ''} ${JSON.stringify(error.codexErrorInfo ?? '')}`;
  if (
    /\b(?:unauthorized|unauthenticated|401)\b|auth(?:entication)? (?:failed|required)|invalid[ _]api[ _]key|not (?:logged|signed) in|(?:log[ -]?in|sign[ -]?in) (?:required|to continue)|(?:must|please|needs? to) (?:log[ -]?in|sign[ -]?in)/i.test(
      detail,
    )
  )
    return new AgentFailure('Codex 還沒登入或認證失敗，請在終端執行 codex 確認');
  if (/usageLimitExceeded|sessionBudgetExceeded|rate.limit|quota|\b429\b/i.test(detail))
    return new AgentFailure('agent 的使用額度已達上限');
  return new AgentFailure(publicError(undefined));
}
export class UnsupportedRequest extends Error {}
type Packet = {
  id?: RpcId;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { message?: string; code?: number; data?: TurnError };
};
type Hooks = {
  notify(method: string, params: Params): void;
  request(id: RpcId, method: string, params: Params): Promise<unknown>;
  end(error: AgentFailure): void;
};
export class CodexRpc {
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve(result: unknown): void; reject(error: AgentFailure): void; method: string }
  >();
  private stopped?: AgentFailure;
  private closing?: Promise<void>;
  private readonly log = currentDebugLog();
  constructor(
    private child: ReturnType<typeof startChild>,
    private label: string,
    private hooks: Hooks,
  ) {
    const end = () => this.end(new AgentFailure('Codex 程序已結束'));
    child.once('error', () => this.end(new AgentFailure('Codex 程序無法啟動')));
    child.stdin.on('error', () => this.end(new AgentFailure('無法寫入 Codex 程序')));
    // Drain stdout to EOF before signalling exit: the last chunk may finish a turn.
    void readJsonLines<Packet>(child.stdout, (packet) => this.record(packet)).then(end, () =>
      this.end(new AgentFailure('Codex 回傳了無效的 RPC 資料')),
    );
  }
  trace(message: string) {
    this.log?.emit('agent', `${this.label} ${message}`);
  }
  private end(error: AgentFailure) {
    if (this.stopped) return;
    this.stopped = error;
    if (!this.closing) this.trace(error.message);
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    this.hooks.end(error);
  }
  private write(packet: Packet) {
    if (this.stopped) throw this.stopped;
    this.child.stdin.write(JSON.stringify(packet) + '\n');
  }
  private record(packet: Packet) {
    const { method, id, params } = packet;
    if (method) {
      let metadata = '';
      if (this.log && method === 'mcpServer/elicitation/request') {
        const keys = isObject(params?._meta) ? Object.keys(params._meta).sort() : [];
        metadata = ` _meta keys=${keys.join(',') || '(none)'}`;
      }
      this.trace(`← ${method}${metadata}`);
      if (id === undefined) this.hooks.notify(method, params ?? {});
      else void this.answer(id, method, params ?? {});
      return;
    }
    if (typeof id !== 'number') return;
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    if (!packet.error) waiter.resolve(packet.result);
    else {
      const failure = codexError({ message: packet.error.message, codexErrorInfo: packet.error.data?.codexErrorInfo });
      this.trace(`${waiter.method} 出錯 code=${packet.error.code}：${failure.message}`);
      waiter.reject(packet.error.code === -32601 ? new UnsupportedRequest() : failure);
    }
  }
  private async answer(id: RpcId, method: string, params: Params) {
    let response: Packet;
    try {
      response = { id, result: await this.hooks.request(id, method, params) };
    } catch (error) {
      const code = error instanceof UnsupportedRequest ? -32601 : -32603;
      this.trace(`${method} 無法回答 code=${code}`);
      response = { id, error: { code, message: 'Sakkan cannot handle this request' } };
    }
    if (!this.stopped && !this.child.stdin.writableEnded) this.write(response);
  }
  async request<T>(method: string, params: object): Promise<T> {
    if (this.stopped) throw this.stopped;
    const id = ++this.nextId;
    this.trace(`→ ${method}`);
    try {
      // Only RPC acknowledgements time out. The active turn and human questions do not.
      return await modelRequest(
        new Promise<T>((resolve, reject) => {
          this.pending.set(id, { resolve: (result) => resolve(result as T), reject, method });
          this.write({ id, method, params: params as Params });
        }),
        `Codex ${method} 沒有回應，請在終端檢查`,
        timeouts.get(method),
      );
    } finally {
      this.pending.delete(id);
    }
  }
  async initialize() {
    await this.request('initialize', {
      clientInfo: { name: 'sakkan', version: '1.0.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    this.trace('→ initialized');
    this.write({ method: 'initialized' });
  }
  close() {
    return (this.closing ??= closeChild(this.child));
  }
}
