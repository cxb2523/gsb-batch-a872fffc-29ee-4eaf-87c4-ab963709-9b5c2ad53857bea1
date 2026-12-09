import { defaultModelChoice, MCP_SERVER_NAME, type ModelChoice, type SlashCommand } from '@sakkan/shared';
import { debugError } from '../debug-log.js';
import { agentCommand } from '../platform/agent-command.js';
import { startChild } from '../platform/agent-process.js';
import {
  AgentFailure,
  isRecoverableSessionError,
  publicError,
  SESSION_FORK_WARNING,
  SESSION_RESUME_WARNING,
  type AgentAdapter,
  type AgentContext,
  type AgentInput,
  type AgentResult,
} from './adapter.js';
import { codexModels } from './codex-models.js';
import { codexPermission } from './codex-permission.js';
import { CodexRpc, codexError, UnsupportedRequest, type Params, type RpcId, type TurnError } from './codex-rpc.js';
import { modelRequest } from './model-control.js';
import { displayToolValue, permissionDisplayText } from './permission-display.js';

type Item = {
  id: string;
  type: string;
  status?: string;
  text?: string;
  command?: string;
  changes?: { path: string }[];
  tool?: string;
  arguments?: unknown;
  query?: string;
  review?: string;
};
type WireTurn = { id: string; status: string; items?: Item[]; error?: TurnError | null };
type ThreadResponse = { thread: { id: string; turns?: WireTurn[] }; model: string; reasoningEffort: string | null };
type ActiveTurn = {
  started: Promise<string | undefined>;
  compactStarted?: (id: string) => void;
  command?: string;
  review?: string;
  finish(result: AgentResult): void;
  signal: AbortController;
  messages: Map<string, string>;
  tools: Map<string, ToolSummary>;
  error?: AgentFailure;
};
type Command = ReturnType<typeof agentCommand>;
const tokenEnv = 'SAKKAN_MCP_TOKEN';
const builtins: SlashCommand[] = [
  { name: 'compact', description: '壓縮目前對話的上下文', kind: 'builtin' },
  { name: 'review', description: '審查目前工作區改動', kind: 'builtin' },
  { name: 'rollback', description: '回退上一輪對話', kind: 'builtin' },
];
const toolTitles = new Map(
  Object.entries({
    commandExecution: '執行指令',
    fileChange: '修改檔案',
    mcpToolCall: '呼叫工具',
    dynamicToolCall: '呼叫工具',
    webSearch: '搜尋網路',
    imageView: '查看圖片',
    imageGeneration: '產生圖片',
    contextCompaction: '壓縮對話',
    enteredReviewMode: '開始審查',
    exitedReviewMode: '完成審查',
    plan: '規劃步驟',
  }),
);
type ToolSummary = { title: string; detail?: string };
function toolSummary(item: Item, prior?: ToolSummary): ToolSummary {
  const title = item.tool ? `呼叫工具 ${item.tool}` : (prior?.title ?? toolTitles.get(item.type) ?? '執行工具');
  const detail =
    item.command ||
    item.changes?.map((c) => c.path).join('\n') ||
    item.query ||
    (item.arguments != null && displayToolValue(item.arguments)) ||
    prior?.detail;
  return { title, detail };
}
function turnId(turn: WireTurn | undefined) {
  if (!turn?.id) throw new AgentFailure('Codex 沒有回傳這一輪的 ID');
  return turn.id;
}

class CodexProcess {
  private rpc: CodexRpc;
  private choice: ModelChoice;
  private previous = defaultModelChoice;
  private resumed = false;
  private active?: ActiveTurn;
  private skillNames?: Set<string>;
  private questions = new Map<RpcId, AbortController>();
  private closing?: Promise<void>;
  nativeSessionId: string | null = null;
  constructor(
    command: Command,
    private cwd: string,
    private ctx?: AgentContext,
  ) {
    this.choice = ctx?.modelChoice ?? defaultModelChoice;
    const label = ctx?.debugLabel ?? (ctx ? 'Codex' : 'Codex models');
    const child = startChild(
      command.command,
      [...command.args, 'app-server'],
      cwd,
      ctx && { ...process.env, [tokenEnv]: ctx.mcp.token },
      label,
    );
    this.rpc = new CodexRpc(child, label, {
      notify: (method, params) => this.notify(method, params),
      request: (id, method, params) => this.question(id, method, params),
      end: (error) => {
        this.active?.signal.abort();
        this.active?.finish({ ok: false, text: '', error: error.message });
        this.ctx?.onExit();
      },
    });
  }
  async initialize() {
    await this.rpc.initialize();
  }
  async openThread(ctx: AgentContext) {
    const { nativeSessionId: source, nativePosition, forkPending, mcp } = ctx;
    const method = !source ? 'thread/start' : forkPending ? 'thread/fork' : 'thread/resume';
    const r = await this.rpc.request<ThreadResponse>(method, {
      cwd: this.cwd,
      config: { [`mcp_servers.${MCP_SERVER_NAME}`]: { url: mcp.url, bearer_token_env_var: tokenEnv } },
      ...(source && { threadId: source }),
      ...(source && forkPending && nativePosition && { lastTurnId: nativePosition }),
    });
    const id = r.thread.id;
    if (
      !id ||
      typeof id !== 'string' ||
      (forkPending && id === source) ||
      (method === 'thread/resume' && id !== source)
    )
      throw new AgentFailure('Codex 沒有回傳正確的對話 ID');
    this.nativeSessionId = id;
    this.resumed = !!source;
    this.previous = { model: r.model, effort: r.reasoningEffort };
    if (id !== source) {
      ctx.onSessionId(id); // saveNativeSession clears fork_pending only after a new ID exists.
      const position = r.thread.turns?.at(-1)?.id ?? nativePosition;
      if (source && position) ctx.onNativePosition?.(id, position);
    }
  }
  async listCommands() {
    const catalog = new Map(builtins.map((command) => [command.name, command]));
    try {
      const { data } = await this.rpc.request<Params>('skills/list', { cwds: [this.cwd] });
      if (!Array.isArray(data)) throw new AgentFailure('Codex 回傳了無效的技能清單');
      for (const group of data) {
        if (!Array.isArray(group?.skills) || group.errors?.length) throw new AgentFailure('Codex 無法完整讀取技能清單');
        for (const skill of group.skills) {
          const name = typeof skill?.name === 'string' ? skill.name.trim().replace(/^\//, '') : '';
          if (!name || /[\s/]/.test(name) || catalog.has(name) || skill.enabled === false) continue;
          catalog.set(name, {
            name,
            description: typeof skill.description === 'string' ? skill.description : '',
            kind: 'skill',
          });
        }
      }
    } catch (error) {
      // Only an explicit JSON-RPC method-not-found means the native commands are the whole catalog.
      if (!(error instanceof UnsupportedRequest)) throw error;
    }
    const commands = [...catalog.values()];
    this.skillNames = new Set(commands.filter((c) => c.kind === 'skill').map((c) => c.name));
    return { commands };
  }
  async listModels() {
    return (await codexModels(this.rpc, this.cwd)).catalog;
  }
  async applyModel(choice: ModelChoice) {
    this.choice = choice;
  }
  private async turnSettings() {
    let { model, effort } = this.choice;
    // turn/start overrides persist on a native thread. When an override is cleared,
    // omitting it would silently reuse the prior choice, including after resume.
    if ((this.resumed || this.previousChoice || (model && model !== this.previous.model)) && (!model || !effort)) {
      const defaults = await codexModels(this.rpc, this.cwd);
      model ??= defaults.catalog.current?.model ?? null;
      effort ??= model ? defaults.defaultEffort(model) : null;
      if (!this.choice.effort && effort === this.previous.effort && model === this.previous.model) effort = null;
      if (!this.choice.model && model === this.previous.model) model = null;
    }
    return { ...(model && { model }), ...(effort && { effort }) };
  }
  private previousChoice = false;
  private notify(method: string, params: Params) {
    if (params.threadId !== this.nativeSessionId) return;
    if (method === 'serverRequest/resolved') {
      this.questions.get(params.requestId as RpcId)?.abort();
      return;
    }
    const turn = this.active;
    if (!turn) return;
    const wire = params.turn as WireTurn | undefined;
    // thread/compact/start may acknowledge with {}. Its turn id is announced separately.
    if (turn.compactStarted && method === 'turn/started' && wire?.id) turn.compactStarted(wire.id);
    if (
      ![
        'turn/completed',
        'error',
        'item/started',
        'item/completed',
        'item/agentMessage/delta',
        'item/reasoning/summaryTextDelta',
        'item/reasoning/textDelta',
      ].includes(method)
    )
      return;
    // The child can emit notifications in the same stdout chunk as the start reply
    // (or even before it). Match the acknowledged id, never a previous turn's replay.
    void turn.started
      .then((id) => {
        if (!id || this.active !== turn || id !== (wire?.id ?? params.turnId)) return;
        if (method === 'turn/completed' && wire) return this.complete(turn, wire);
        if (method === 'error' && !params.willRetry) turn.error = codexError(params.error as TurnError);
        const emit = turn.signal.signal.aborted ? undefined : this.ctx?.onProgress;
        if (typeof params.delta === 'string') {
          if (method === 'item/agentMessage/delta' && typeof params.itemId === 'string') {
            turn.messages.set(params.itemId, (turn.messages.get(params.itemId) ?? '') + params.delta);
            emit?.({ type: 'text', delta: params.delta });
          } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
            emit?.({ type: 'thinking', delta: params.delta });
          }
        }
        const item = params.item as Item | undefined;
        if ((method === 'item/started' || method === 'item/completed') && item?.id)
          this.item(turn, item, method === 'item/completed', emit);
      })
      .catch(() => turn.finish({ ok: false, text: '', error: 'Codex 回傳了無效的一輪資料' }));
  }
  private item(turn: ActiveTurn, item: Item, completed: boolean, emit: AgentContext['onProgress']) {
    if (item.type === 'agentMessage') {
      if (completed) turn.messages.set(item.id, item.text ?? '');
      return;
    }
    if (item.type === 'userMessage' || item.type === 'reasoning') return;
    if (completed && item.type === 'exitedReviewMode' && item.review) turn.review = item.review;
    const summary = toolSummary(item, turn.tools.get(item.id));
    if (completed) turn.tools.delete(item.id);
    else turn.tools.set(item.id, summary);
    emit?.({
      type: 'step',
      id: item.id,
      title: permissionDisplayText(summary.title),
      ...(summary.detail && { detail: permissionDisplayText(summary.detail).slice(0, 300) }),
      status: !completed ? 'running' : item.status === 'failed' ? 'error' : 'done',
    });
  }
  private complete(turn: ActiveTurn, wire: WireTurn) {
    for (const item of wire.items ?? []) {
      if (item.type === 'agentMessage') turn.messages.set(item.id, item.text ?? '');
      if (item.type === 'exitedReviewMode' && item.review) turn.review = item.review;
    }
    const text = (turn.command === 'review' && turn.review) || [...turn.messages.values()].join('\n');
    const interrupted = turn.signal.signal.aborted || wire.status === 'interrupted';
    this.ctx?.onNativePosition?.(this.nativeSessionId!, wire.id);
    if (!interrupted && wire.status === 'completed')
      turn.finish({ ok: true, text: turn.command === 'compact' ? '已完成對話壓縮。' : text });
    else {
      const error = interrupted
        ? 'Codex 已中斷這一輪'
        : (wire.error ? codexError(wire.error) : (turn.error ?? codexError({}))).message;
      this.rpc.trace(`turn/completed ${wire.status}：${error}`);
      turn.finish({ ok: false, text, error });
    }
    turn.signal.abort();
  }
  private async question(id: RpcId, method: string, params: Params) {
    const scope = new AbortController();
    const turn = this.active;
    this.questions.set(id, scope);
    try {
      const turnId = await turn?.started.catch(() => undefined);
      const signal = turn ? AbortSignal.any([scope.signal, turn.signal.signal]) : AbortSignal.abort();
      return await codexPermission(method, params, turn?.tools.get(String(params.itemId))?.detail, async (request) => {
        if (
          !turnId ||
          params.threadId !== this.nativeSessionId ||
          (params.turnId !== turnId && !(method === 'mcpServer/elicitation/request' && params.turnId === null)) ||
          signal.aborted
        )
          return null;
        this.rpc.trace(`權限詢問 ${method} ${request.kind}`);
        const answer = await this.ctx?.ask({ ...request, signal });
        return !signal.aborted && answer != null ? answer : null;
      });
    } finally {
      this.questions.delete(id);
    }
  }
  private async startPrompt(threadId: string, input: AgentInput, cmd: string | undefined, signal: AbortSignal) {
    if (cmd && !this.skillNames) await this.listCommands();
    const text = cmd && this.skillNames?.has(cmd) ? '$' + input.text.slice(1) : input.text;
    const settings = await this.turnSettings();
    if (signal.aborted) throw new AgentFailure('Codex 已中斷這一輪');
    const r = await this.rpc.request<{ turn: WireTurn }>('turn/start', {
      threadId,
      input: [
        { type: 'text', text, text_elements: [] },
        ...input.images.map((i) => ({ type: 'image', url: `data:${i.mime};base64,${i.base64}` })),
      ],
      ...settings,
    });
    const id = turnId(r.turn);
    this.previous = { model: settings.model ?? this.previous.model, effort: settings.effort ?? this.previous.effort };
    this.previousChoice = !!(this.choice.model || this.choice.effort);
    this.resumed = false;
    return id;
  }
  async run(input: AgentInput): Promise<AgentResult> {
    if (!this.nativeSessionId || this.active) throw new AgentFailure('Codex 無法開始這一輪');
    const threadId = this.nativeSessionId;
    const raw = input.rawText ?? input.text;
    const cmd = input.isSlashCommand ? /^\/([^/\s]+)(?=\s|$)/.exec(raw)?.[1] : undefined;
    const signal = new AbortController();
    let finish!: (r: AgentResult) => void;
    const done = new Promise<AgentResult>((resolve) => {
      finish = resolve;
    });
    let compactStarted: ((id: string) => void) | undefined;
    const started = (async () => {
      if (cmd === 'compact') {
        const announced = new Promise<string>((resolve) => {
          compactStarted = resolve;
        });
        const r = await this.rpc.request<{ turnId?: string; turn?: WireTurn }>('thread/compact/start', { threadId });
        if (r.turn && ['completed', 'failed', 'interrupted'].includes(r.turn.status)) {
          this.complete(this.active!, r.turn);
          return undefined;
        }
        return r.turnId ?? r.turn?.id ?? (await modelRequest(announced, 'Codex 沒有回傳對話壓縮的輪次'));
      }
      if (cmd === 'rollback') {
        const r = await this.rpc.request<ThreadResponse>('thread/rollback', { threadId, numTurns: 1 });
        if (Array.isArray(r.thread?.turns)) this.ctx?.onNativePosition?.(threadId, r.thread.turns.at(-1)?.id ?? null);
        finish({ ok: true, text: '已回退上一輪對話。' });
        return undefined;
      }
      if (cmd === 'review') {
        const rest = raw.slice('/review'.length).trim();
        const target = rest ? { type: 'custom', instructions: rest } : { type: 'uncommittedChanges' };
        const r = await this.rpc.request<{ turn: WireTurn }>('review/start', { threadId, target });
        return turnId(r.turn);
      }
      return this.startPrompt(threadId, input, cmd, signal.signal);
    })();
    this.active = { started, finish, signal, command: cmd, compactStarted, tools: new Map(), messages: new Map() };
    try {
      await started;
      return await done;
    } catch (error) {
      return {
        ok: false,
        text: '',
        error: cmd === 'review' ? `Codex 無法開始審查：${publicError(error)}` : publicError(error),
      };
    } finally {
      signal.abort();
      this.active = undefined;
    }
  }
  async interrupt() {
    const turn = this.active;
    if (!turn || turn.signal.signal.aborted) return;
    turn.signal.abort();
    const turnId = await turn.started.catch(() => undefined);
    if (turnId && this.active === turn)
      await this.rpc.request('turn/interrupt', { threadId: this.nativeSessionId, turnId });
  }
  close() {
    return (this.closing ??= this.interrupt().finally(() => this.rpc.close()));
  }
}

export function codexAdapter(executable = () => agentCommand('codex')): AgentAdapter {
  async function probe<T>(cwd: string, read: (proc: CodexProcess) => Promise<T>) {
    const proc = new CodexProcess(executable(), cwd);
    try {
      await proc.initialize();
      return await read(proc);
    } finally {
      await proc.close();
    }
  }
  return {
    kind: 'codex',
    idleMs: 60_000,
    async open(ctx) {
      let suppressExit = !!ctx.nativeSessionId;
      let attemptExited = false;
      const attemptCtx: AgentContext = ctx.nativeSessionId
        ? {
            ...ctx,
            onExit: () => {
              attemptExited = true;
              if (!suppressExit) ctx.onExit();
            },
          }
        : ctx;
      let proc = new CodexProcess(executable(), attemptCtx.cwd, attemptCtx);
      try {
        await proc.initialize();
        try {
          await proc.openThread(attemptCtx);
          suppressExit = false;
          if (attemptExited) ctx.onExit();
        } catch (error) {
          if (!ctx.nativeSessionId || !isRecoverableSessionError(error, false)) {
            suppressExit = false;
            if (attemptExited) ctx.onExit();
            throw error;
          }
          debugError(error, `Codex ${ctx.forkPending ? '分岔' : '接續'}對話失敗，改開新對話`);
          await proc.close().catch(() => undefined);
          const freshCtx: AgentContext = { ...ctx, nativeSessionId: null, forkPending: false, nativePosition: null };
          proc = new CodexProcess(executable(), freshCtx.cwd, freshCtx);
          await proc.initialize();
          await proc.openThread(freshCtx);
          if (proc.nativeSessionId) freshCtx.onNativePosition?.(proc.nativeSessionId, null);
          freshCtx.onSessionWarning?.(ctx.forkPending ? SESSION_FORK_WARNING : SESSION_RESUME_WARNING);
        }
        return proc;
      } catch (error) {
        suppressExit = false;
        await proc.close().catch(() => undefined);
        throw error;
      }
    },
    listModels: ({ cwd }) => probe(cwd, (proc) => proc.listModels()),
    listCommands: ({ cwd }) => probe(cwd, (proc) => proc.listCommands()),
    terminalCommand() {
      throw new AgentFailure('Codex 還不能交給終端');
    },
    async terminalOccupied() {
      return false;
    },
  };
}
