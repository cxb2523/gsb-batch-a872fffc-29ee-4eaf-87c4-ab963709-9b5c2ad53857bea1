import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  ClientApp,
  PROTOCOL_VERSION,
  RequestError,
  ndJsonStream,
  type AgentCapabilities,
  type AnyMessage,
  type ClientConnection,
  type ClientContext,
  type ForkSessionResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptRequest,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type StopReason,
} from '@agentclientprotocol/sdk/unstable';
import {
  AGENT_INFO,
  MCP_SERVER_NAME,
  type AskRequest,
  type ModelCatalog,
  type ModelChoice,
  type SlashCommand,
} from '@sakkan/shared';
import { redactPermissionText } from '../db/permissions-ask.js';
import { currentDebugLog, debugError, debugLog } from '../debug-log.js';
import { agentCommand } from '../platform/agent-command.js';
import { closeChild, startChild } from '../platform/agent-process.js';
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
import { AcpModels, type ModelState } from './acp-models.js';
import { modelRequest } from './model-control.js';
import { displayToolValue, permissionDisplayText } from './permission-display.js';

export type AcpConfig = { kind: AgentAdapter['kind']; command: string; args: readonly string[] };
type Command = ReturnType<typeof agentCommand>;
type Context = Pick<AgentContext, 'cwd' | 'debugLabel' | 'ask' | 'onExit' | 'onProgress'>;
type Capabilities = AgentCapabilities & { sessionCapabilities?: { load?: object } };
const stopText: Record<Exclude<StopReason, 'end_turn'>, string> = {
  cancelled: '已中斷這一輪',
  refusal: '拒絕了這一輪',
  max_tokens: '達到 token 上限，未完成這一輪',
  max_turn_requests: '達到這一輪的請求上限',
};
const permissionRoles: Record<
  RequestPermissionRequest['options'][number]['kind'],
  AskRequest['options'][number]['role']
> = {
  allow_once: 'allow',
  allow_always: 'always',
  reject_once: 'deny',
  reject_always: 'deny',
};
type ToolSummary = { title?: string; detail?: string };
type ToolUpdate = RequestPermissionRequest['toolCall'];
function rememberTool(tools: Map<string, ToolSummary>, call: ToolUpdate, fresh = false): ToolSummary {
  const prior = fresh ? undefined : tools.get(call.toolCallId);
  const description = (call.rawInput as { description?: unknown } | null)?.description;
  const detail =
    (typeof description === 'string' && description) ||
    call.content
      ?.flatMap((entry) => (entry.type === 'content' && entry.content.type === 'text' ? [entry.content.text] : []))
      .join('\n') ||
    call.locations?.map(({ path }) => path).join('\n') ||
    (call.rawInput != null && displayToolValue(call.rawInput));
  const summary = {
    title: call.title?.trim() ? redactPermissionText(call.title.trim()) : prior?.title,
    detail: detail ? permissionDisplayText(detail).slice(0, 300) : prior?.detail,
  };
  if (call.status === 'completed' || call.status === 'failed') tools.delete(call.toolCallId);
  else tools.set(call.toolCallId, summary);
  return summary;
}

export function acpMcpBridgeArgs() {
  const built = fileURLToPath(new URL('./acp-mcp-stdio.js', import.meta.url));
  return existsSync(built)
    ? [built]
    : ['--experimental-strip-types', fileURLToPath(new URL('./acp-mcp-stdio.ts', import.meta.url))];
}
function mcpServers(http: boolean | undefined, { url, token }: AgentContext['mcp']): McpServer[] {
  const name = MCP_SERVER_NAME;
  return http
    ? [{ name, type: 'http', url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }]
    : [
        {
          name,
          command: process.execPath,
          args: acpMcpBridgeArgs(),
          env: [
            { name: 'SAKKAN_MCP_URL', value: url },
            { name: 'SAKKAN_MCP_TOKEN', value: token },
          ],
        },
      ];
}

class AcpProcess {
  private readonly child: ReturnType<typeof startChild>;
  private readonly connection: ClientConnection;
  private readonly model: AcpModels;
  private readonly lifecycle = new AbortController();
  private commands?: SlashCommand[];
  private readonly commandUpdates = new EventTarget();
  // session/new and session/fork may deliver notifications before the response names the new session.
  private earlyCommands = new Map<string, SlashCommand[]>();
  private earlyCursors = new Map<string, Map<string, boolean>>();
  private capabilities?: Capabilities;
  private turn?: { chunks: string[]; signal: AbortController; interrupted: boolean; tools: Map<string, ToolSummary> };
  private closing?: Promise<void>;
  private position: string | null = null;
  private cursors = new Map<string, boolean>();
  private replayUntil?: string;
  private provisional = false;
  nativeSessionId: string | null = null;
  modelWarning?: AgentFailure;
  constructor(
    private name: string,
    command: Command,
    private ctx: Context,
    private managed?: AgentContext,
    private probe?: () => Promise<ModelCatalog>,
  ) {
    const log = currentDebugLog();
    if (managed) log?.protect(managed.mcp.token);
    this.child = startChild(command.command, command.args, ctx.cwd, undefined, ctx.debugLabel ?? name);
    const app = new ClientApp()
      .onNotification('session/update', ({ params }) => this.update(params))
      .onRequest('session/request_permission', ({ params, signal }) => this.permission(params, signal));
    const input = Readable.toWeb(this.child.stdout) as unknown as ReadableStream<Uint8Array>;
    const stream = ndJsonStream(Writable.toWeb(this.child.stdin), input);
    const trace = (direction: string) =>
      new TransformStream<AnyMessage, AnyMessage>({
        transform: (message, controller) => {
          if ('method' in message && typeof message.method === 'string')
            log?.emit('agent', `ACP ${ctx.debugLabel ?? name} ${direction} ${message.method}`);
          controller.enqueue(message);
        },
      });
    const outgoing = trace('→');
    // The SDK closes its streams when the connection ends; also propagate pipe
    // errors back to the connection so pending requests never hang on EPIPE.
    const sent = outgoing.readable.pipeTo(stream.writable);
    this.connection = app.connect({ readable: stream.readable.pipeThrough(trace('←')), writable: outgoing.writable });
    void sent.catch(() => this.connection.close(new AgentFailure(`${name} 程序已結束`)));
    const end = (reason = `${name} 程序已結束`) => {
      if (this.lifecycle.signal.aborted) return;
      this.lifecycle.abort();
      this.connection.close(new AgentFailure(reason));
      ctx.onExit();
    };
    this.child.once('exit', () => end()); // Descendants can keep stdout open after the agent exits.
    this.child.once('error', () => end(`${name} 程序無法啟動`));
    this.child.stdin.on('error', () => end());
    void this.connection.closed.then(() => end());
    this.model = new AcpModels(
      (configId, value) =>
        this.setup('session/set_config_option', (rpc) =>
          rpc.request('session/set_config_option', { sessionId: this.nativeSessionId!, configId, value }),
        ),
      async (modelId) => {
        await this.setup('session/set_model', (rpc) =>
          rpc.request('session/set_model', { sessionId: this.nativeSessionId!, modelId }),
        );
      },
    );
  }
  private log(message: string) {
    debugLog('agent', `ACP ${this.ctx.debugLabel ?? this.name} ${message}`);
  }
  private failure(error: unknown, method: string) {
    const code = error instanceof RequestError ? error.code : undefined;
    this.log(`${method} 出錯${code === undefined ? '' : ` code=${code}`}`);
    const detail = error instanceof Error ? error.message : '';
    if (
      code === -32000 ||
      /not (?:logged|signed) in|unauthenticated|authentication required|\blog[ -]?in\b|\bsign[ -]?in\b|\b401\b/i.test(
        detail,
      )
    )
      return new AgentFailure(`${this.name} 還沒登入，請在終端執行 ${this.name} 登入`);
    if (code === -32800 || this.turn?.interrupted) return new AgentFailure(`${this.name} ${stopText.cancelled}`);
    if (error instanceof AgentFailure) return error;
    return new AgentFailure(`${publicError(error)}（ACP ${method}）`);
  }
  private async setup<T>(method: string, action: (rpc: ClientContext) => Promise<T>, timeoutMs?: number) {
    try {
      return await modelRequest(action(this.connection.agent), undefined, timeoutMs);
    } catch (error) {
      throw this.failure(error, method);
    }
  }
  async initialize() {
    const response = await this.setup('initialize', (rpc) =>
      rpc.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { session: { cursors: {} } },
      }),
    );
    if (response.protocolVersion !== PROTOCOL_VERSION) throw new AgentFailure(`${this.name} 的 ACP 版本不受支援`);
    this.capabilities = response.agentCapabilities;
  }
  async openSession() {
    const session = this.managed;
    const caps = this.capabilities;
    const native = session?.nativeSessionId;
    const params = {
      cwd: this.ctx.cwd,
      mcpServers: session ? mcpServers(caps?.mcpCapabilities?.http, session.mcp) : [],
    };
    const sessionCaps = caps?.sessionCapabilities;
    const canLoad = caps?.loadSession || sessionCaps?.load;
    const create = () => this.setup('session/new', (rpc) => rpc.request<NewSessionResponse>('session/new', params));
    if (!native || (session.forkPending ? !sessionCaps?.fork : !(sessionCaps?.resume || canLoad))) {
      if (native)
        this.log(
          session.forkPending
            ? '不支援 session/fork，副本從新的對話開始'
            : '不支援 session/resume 或 session/load，改開新對話',
        );
      const response = await create();
      this.acceptSession(response.sessionId, response, true);
    } else if (session.forkPending) {
      // Only cursor IDs explicitly advertised as forkable are persisted as
      // nativePosition. There is no separate agent-wide ACP cursor flag.
      const cursor = session.nativePosition;
      const response = await this.setup('session/fork', (rpc) =>
        rpc.request<ForkSessionResponse>('session/fork', {
          ...params,
          sessionId: native,
          ...(cursor && { cursorId: cursor }),
        }),
      );
      this.acceptSession(response.sessionId, response, false);
    } else {
      // Replay can arrive before the load response; without an active turn it
      // cannot be mistaken for the answer to a canvas comment.
      this.nativeSessionId = native;
      this.position = session.nativePosition ?? null;
      const method = caps?.sessionCapabilities?.resume ? 'session/resume' : 'session/load';
      this.replayUntil = this.position ?? undefined;
      const response = await this.setup(
        method,
        (rpc) => rpc.request(method, { ...params, sessionId: native }),
        method === 'session/load' ? 60_000 : undefined,
      );
      if (this.replayUntil) {
        this.cursors.set(this.replayUntil, true);
        this.replayUntil = undefined;
      }
      this.model.update(response);
    }
  }
  private acceptSession(id: string, state: ModelState, fresh: boolean) {
    if (typeof id !== 'string' || !id) throw new AgentFailure(`${this.name} 沒有回傳 ACP 對話 ID`);
    if (this.managed?.forkPending && id === this.managed.nativeSessionId)
      throw new AgentFailure(`${this.name} 沒有建立獨立的分岔對話`);
    this.nativeSessionId = id;
    this.commands = this.earlyCommands.get(id);
    this.earlyCommands.clear();
    const cursors = this.earlyCursors.get(id);
    if (cursors) {
      this.cursors = cursors;
      for (const [cursorId, forkable] of cursors) if (forkable) this.position = cursorId;
    }
    this.earlyCursors.clear();
    this.provisional = true;
    this.model.update(state, fresh);
  }
  get hasPosition() {
    return this.position !== null;
  }
  publishSession() {
    if (this.connection.signal.aborted) throw new AgentFailure(`${this.name} 程序已結束`);
    if (!this.provisional || !this.nativeSessionId) return;
    this.managed?.onSessionId(this.nativeSessionId);
    this.provisional = false;
    if (this.position) this.managed?.onNativePosition?.(this.nativeSessionId, this.position);
  }
  private update({ sessionId, update }: SessionNotification) {
    if (update.sessionUpdate === 'available_commands_update') {
      if (this.nativeSessionId && sessionId !== this.nativeSessionId) return;
      const catalog = new Map<string, SlashCommand>();
      for (const row of update.availableCommands) {
        const name = typeof row?.name === 'string' ? row.name.trim().replace(/^\//, '') : '';
        if (name && !/[\s/]/.test(name))
          catalog.set(name, {
            name,
            description: typeof row.description === 'string' ? row.description : '',
            kind: 'custom',
            ...(typeof row.input?.hint === 'string' && row.input.hint && { hint: row.input.hint }),
          });
      }
      const commands = [...catalog.values()];
      if (this.nativeSessionId) {
        this.commands = commands;
        this.commandUpdates.dispatchEvent(new Event('update'));
      } else this.earlyCommands.set(sessionId, commands);
      return;
    }
    if (sessionId !== this.nativeSessionId) {
      if (!this.nativeSessionId && update.sessionUpdate === 'cursor_update') {
        const cursors = this.earlyCursors.get(sessionId) ?? new Map<string, boolean>();
        this.earlyCursors.set(sessionId, cursors);
        const { cursorId, capabilities } = update;
        cursors.set(cursorId, capabilities === undefined ? !!cursors.get(cursorId) : !!capabilities?.fork);
      }
      return;
    }
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      this.turn?.chunks.push(update.content.text);
      if (this.turn && !this.turn.interrupted) this.ctx.onProgress?.({ type: 'text', delta: update.content.text });
    } else if (this.turn && !this.turn.interrupted) {
      if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
        this.ctx.onProgress?.({ type: 'thinking', delta: update.content.text });
      } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const summary = rememberTool(this.turn.tools, update, update.sessionUpdate === 'tool_call');
        this.ctx.onProgress?.({
          type: 'step',
          id: update.toolCallId,
          title: summary.title || '執行工具',
          detail: summary.detail,
          status: update.status === 'completed' ? 'done' : update.status === 'failed' ? 'error' : 'running',
        });
      }
    }
    if (update.sessionUpdate === 'config_option_update') this.model.update(update);
    if (update.sessionUpdate === 'cursor_update') {
      const { cursorId, capabilities } = update;
      const previous = this.cursors.get(cursorId);
      const forkable = capabilities === undefined ? (previous ?? this.position === cursorId) : !!capabilities?.fork;
      this.cursors.set(cursorId, forkable);
      // The prefix of a load replay predates the persisted checkpoint.
      if (this.replayUntil && cursorId !== this.replayUntil) return;
      this.replayUntil = undefined;
      if (previous === forkable) return;
      let next = this.position;
      if (previous === undefined && forkable) next = cursorId;
      else if (forkable || cursorId === this.position) {
        next = null;
        for (const [id, available] of this.cursors) if (available) next = id;
      }
      if (next === this.position) return;
      this.position = next;
      if (!this.provisional) this.managed?.onNativePosition?.(sessionId, next);
    }
  }
  private async permission(
    { sessionId, toolCall, options }: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    const cancelled = { outcome: { outcome: 'cancelled' as const } };
    if (!this.turn || this.turn.interrupted || sessionId !== this.nativeSessionId || !options.length) return cancelled;
    this.log('權限詢問');
    const scope = AbortSignal.any([signal, this.lifecycle.signal, this.turn.signal.signal]);
    const summary = rememberTool(this.turn.tools, toolCall);
    const localIds = options.some(({ optionId }) => redactPermissionText(optionId) !== optionId);
    const choices = options.map(({ optionId, name, kind }, index) => ({
      id: localIds ? String(index) : optionId,
      label: redactPermissionText(name),
      role: permissionRoles[kind],
    }));
    const selected = await this.ctx.ask({
      kind: 'tool',
      title: summary.title ?? '工具需要權限',
      detail: summary.detail ?? '',
      options: choices,
      signal: scope,
    });
    const choice = options[choices.findIndex(({ id }) => id === selected)];
    return !scope.aborted && choice ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancelled;
  }
  get canCloseSession() {
    return !!this.capabilities?.sessionCapabilities?.close;
  }
  get canDeleteSession() {
    return !!this.capabilities?.sessionCapabilities?.delete;
  }
  async listCommands() {
    if (!this.commands) {
      const signal = AbortSignal.any([this.lifecycle.signal, AbortSignal.timeout(2000)]);
      try {
        await once(this.commandUpdates, 'update', { signal });
      } catch {
        throw new AgentFailure(
          this.lifecycle.signal.aborted ? `${this.name} 程序已結束` : `${this.name} 沒有回傳指令清單，請再試一次`,
        );
      }
    }
    return { commands: [...this.commands!] };
  }
  async listModels() {
    if (!this.managed) return this.model.probeCatalog();
    if (this.model.needsProbe && this.probe) return this.probe();
    return this.model.catalog();
  }
  async applyModel(choice: ModelChoice) {
    return this.model.apply(choice, this.managed?.defaultModel);
  }
  async run({ text, images }: AgentInput): Promise<AgentResult> {
    if (this.turn || !this.nativeSessionId) throw new AgentFailure(`${this.name} 無法開始這一輪`);
    const prompt: PromptRequest['prompt'] = [{ type: 'text', text }];
    if (this.capabilities?.promptCapabilities?.image)
      for (const image of images) prompt.push({ type: 'image', mimeType: image.mime, data: image.base64 });
    const turn = {
      chunks: [] as string[],
      signal: new AbortController(),
      interrupted: false,
      tools: new Map<string, ToolSummary>(),
    };
    this.turn = turn;
    try {
      const { stopReason } = await this.connection.agent.request('session/prompt', {
        sessionId: this.nativeSessionId,
        prompt,
      });
      const reply = turn.chunks.join('');
      if (!turn.interrupted && stopReason === 'end_turn') return { ok: true, text: reply };
      const reason = turn.interrupted ? 'cancelled' : stopReason;
      const detail = Object.hasOwn(stopText, reason)
        ? stopText[reason as keyof typeof stopText]
        : '回傳了未知的 ACP 結束原因';
      this.log(`session/prompt 未完成：${detail}`);
      return { ok: false, text: reply, error: `${this.name} ${detail}` };
    } catch (error) {
      return { ok: false, text: '', error: this.failure(error, 'session/prompt').message };
    } finally {
      turn.signal.abort();
      turn.tools.clear();
      this.turn = undefined;
    }
  }
  async interrupt() {
    if (!this.turn || this.turn.interrupted) return;
    this.turn.interrupted = true;
    this.turn.signal.abort();
    await this.connection.agent.notify('session/cancel', { sessionId: this.nativeSessionId! });
  }
  close() {
    return (this.closing ??= this.shutdown());
  }
  private async shutdown() {
    // An active turn may be blocked writing session/cancel. Idle/temporary sessions
    // still require the normal session/close acknowledgement (with its RPC deadline).
    let timer: NodeJS.Timeout | undefined;
    const deadline =
      this.turn &&
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5000).unref();
      });
    try {
      const close = this.closeSession();
      await (deadline ? Promise.race([deadline, close]) : close);
    } finally {
      clearTimeout(timer);
      // Close the child first: it gets EOF on stdin and can exit normally.
      try {
        await closeChild(this.child);
      } finally {
        this.connection.close();
      }
    }
  }
  private async closeSession() {
    await this.interrupt();
    const sessionId = this.nativeSessionId;
    if (!sessionId || this.connection.signal.aborted) return;
    if (!this.managed && this.canDeleteSession)
      await this.setup('session/delete', (rpc) => rpc.request('session/delete', { sessionId }));
    else if (this.canCloseSession)
      await this.setup('session/close', (rpc) => rpc.request('session/close', { sessionId }));
  }
}

export function acpAdapter(config: AcpConfig, locate: (command: string) => Command = agentCommand): AgentAdapter {
  const name = AGENT_INFO[config.kind].name;
  function start(ctx: Context, managed?: AgentContext) {
    const { command, args } = locate(config.command);
    return new AcpProcess(
      name,
      { command, args: [...args, ...config.args] },
      ctx,
      managed,
      managed && (() => probeModels(ctx)),
    );
  }
  async function probeModels({ cwd }: Pick<AgentContext, 'cwd'>): Promise<ModelCatalog> {
    const proc = start({ cwd, ask: async () => null, onExit() {} });
    try {
      await proc.initialize();
      // agy discards an unprompted session on close; never probe in a user's conversation.
      if (!proc.canCloseSession && !proc.canDeleteSession)
        throw new AgentFailure(`${name} 不支援關閉暫時對話，無法在獨立對話中確認模型選項`);
      await proc.openSession();
      return await proc.listModels();
    } finally {
      await proc.close();
    }
  }
  return {
    kind: config.kind,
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
      let proc = start(attemptCtx, attemptCtx);
      let warning: string | undefined;
      try {
        await proc.initialize();
        try {
          await proc.openSession();
        } catch (error) {
          if (!ctx.nativeSessionId || !isRecoverableSessionError(error, false)) throw error;
          debugError(error, `ACP ${name} ${ctx.forkPending ? '分岔' : '接續'}對話失敗，改開新對話`);
          warning = ctx.forkPending ? SESSION_FORK_WARNING : SESSION_RESUME_WARNING;
          await proc.close().catch(() => undefined);
          const freshCtx: AgentContext = { ...ctx, nativeSessionId: null, forkPending: false, nativePosition: null };
          proc = start(freshCtx, freshCtx);
          await proc.initialize();
          await proc.openSession();
        }
        if (ctx.modelChoice) proc.modelWarning = await proc.applyModel(ctx.modelChoice);
        suppressExit = false;
        if (attemptExited && !warning) ctx.onExit();
        proc.publishSession();
        if (warning && proc.nativeSessionId) {
          if (!proc.hasPosition) ctx.onNativePosition?.(proc.nativeSessionId, null);
          ctx.onSessionWarning?.(warning);
        }
        return proc;
      } catch (error) {
        suppressExit = false;
        if (attemptExited && !warning) ctx.onExit();
        await proc.close().catch(() => undefined);
        throw error;
      }
    },
    listModels: probeModels,
    async listCommands({ cwd }) {
      const proc = start({ cwd, ask: async () => null, onExit() {} });
      try {
        await proc.initialize();
        if (!proc.canCloseSession && !proc.canDeleteSession) return { commands: [] };
        await proc.openSession();
        return await proc.listCommands();
      } finally {
        await proc.close();
      }
    },
    terminalCommand() {
      throw new AgentFailure(`${name} 還不能交給終端`);
    },
    async terminalOccupied() {
      return false;
    },
  };
}
