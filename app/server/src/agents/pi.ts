import { open as openFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defaultModelChoice, type ModelCatalog, type ModelChoice, type SlashCommand } from '@sakkan/shared';
import { debugError } from '../debug-log.js';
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
  type TerminalRef,
} from './adapter.js';
import { mcpEnv } from './pi-extension.js';
import { piPermission } from './pi-permission.js';
import { displayToolValue, permissionDisplayText } from './permission-display.js';

import { terminalCommand, terminalOption } from '../platform/terminal.js';
import { changeModel, modelRequest, ModelDefaultUnavailable, ModelRollbackFailure } from './model-control.js';
import { piChoice, piModels, piModelTarget } from './pi-models.js';
import { readJsonLines } from './json-lines.js';
import {
  forkCommandEnv,
  missingPosition,
  piForkEntry,
  piPosition,
  positionStatus,
  type PiForkPlan,
} from './pi-fork.js';
const unavailable = () => new ModelDefaultUnavailable('無法確認 pi 的預設模型或思考強度，請重新查詢或明確指定兩項設定');
const missingSession = '無法讀取原本的 pi 對話檔，請先從備份恢復後再試';
type Defaults = (model?: string) => Promise<ModelCatalog['current']>;

// Paths passed to --session may otherwise be recreated as empty files by pi.
// A bare ID uses strict --session lookup; only a *fresh* reservation uses --session-id.
async function requireSession(cwd: string, native: string | null) {
  if (!native || !(/[\\/]/.test(native) || native.endsWith('.jsonl'))) return;
  try {
    const file = await openFile(resolve(cwd, native), 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) throw Error();
    } finally {
      await file.close();
    }
  } catch {
    throw new AgentFailure(missingSession);
  }
}
async function effectiveChoice(choice: ModelChoice, defaults: Defaults): Promise<{ model: string; effort: string }> {
  if (choice.model && choice.effort) return { model: choice.model, effort: choice.effort };
  const confirmed = await defaults(choice.model ?? undefined).catch(() => undefined);
  if (!confirmed?.model || (choice.model && confirmed.model !== choice.model) || (!choice.effort && !confirmed.effort))
    throw unavailable();
  return { model: choice.model ?? confirmed.model, effort: choice.effort ?? confirmed.effort! };
}
type Wire = {
  type: string;
  id?: string;
  success?: boolean;
  error?: string;
  data?: Record<string, unknown>;
  aborted?: boolean;
  method?: string;
  assistantMessageEvent?: { type?: string; delta?: string };
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  isError?: boolean;
  statusKey?: string;
  statusText?: string;
  message?:
    string | { role?: string; stopReason?: string; errorMessage?: string; content?: { type: string; text?: string }[] };
  title?: string;
  options?: string[];
  timeout?: number;
};
class PiRpcFailure extends AgentFailure {
  constructor(readonly detail?: string) {
    super(publicError(detail));
  }
}
class PiStateFailure extends AgentFailure {
  constructor(error: unknown) {
    super(publicError(error), { cause: error });
  }
}
class PiProcess {
  private pending = new Map<string, { resolve(data: Record<string, unknown>): void; reject(e: Error): void }>();
  private turn?: {
    finish(r: AgentResult): void;
    result: AgentResult;
    tools: Map<string, { title: string; detail?: string }>;
  };
  private stopped?: Error;
  private dialogs = new AbortController();
  private dialogCount = 0;
  private updateForkTimer?: () => void;
  private position?: ReturnType<typeof piPosition>;
  private defaultChoice?: ModelCatalog['current'];
  private pristine: boolean;
  nativeSessionId: string | null;
  modelWarning?: AgentFailure;
  constructor(
    private child: ReturnType<typeof startChild>,
    private ctx: Pick<
      AgentContext,
      'nativeSessionId' | 'ask' | 'onExit' | 'onSessionId' | 'onNativePosition' | 'onProgress'
    >,
    private defaults?: Defaults,
    private forkCommand?: string,
  ) {
    this.nativeSessionId = ctx.nativeSessionId;
    this.pristine = !ctx.nativeSessionId;
    child.on('error', () => this.fail(new AgentFailure('pi 程序無法啟動')));
    child.stdin.on('error', () => this.fail(new AgentFailure('無法寫入 pi 程序')));
    const drained = this.read();
    child.once('close', () => void drained.then(() => this.fail(new AgentFailure('pi 程序已結束'))));
  }
  private fail(error: Error) {
    if (this.stopped) return;
    this.stopped = error;
    this.ctx.onExit();
    this.dialogs.abort();
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    this.turn?.finish({ ok: false, text: '', error: publicError(error) });
  }
  private async read() {
    try {
      await readJsonLines<Wire>(this.child.stdout, (message) => this.record(message));
    } catch {
      this.fail(new AgentFailure('pi 回傳了無效的 RPC 資料'));
    }
  }
  private record(e: Wire) {
    if (e.type === 'extension_ui_request' && e.method === 'setStatus' && e.statusKey === positionStatus) {
      this.position = piPosition(e.statusText);
      return;
    }
    if (e.type === 'response' && e.id) {
      const waiter = this.pending.get(e.id);
      this.pending.delete(e.id);
      if (e.success) waiter?.resolve(e.data ?? {});
      else waiter?.reject(new PiRpcFailure(e.error));
    }
    if (
      e.type === 'extension_ui_request' &&
      e.id &&
      ['confirm', 'input', 'editor', 'select'].includes(e.method ?? '')
    ) {
      void this.dialog(e);
    }
    if (!this.turn) return;
    if (this.ctx.onProgress && !this.dialogs.signal.aborted) this.progress(e, this.ctx.onProgress);
    const msg = typeof e.message === 'string' ? undefined : e.message;
    if (e.type === 'message_end' && msg?.role === 'assistant') {
      this.turn.result =
        msg.stopReason === 'error' || msg.stopReason === 'aborted'
          ? { ok: false, text: '', error: publicError(msg.errorMessage) }
          : {
              ok: true,
              text:
                msg.content
                  ?.filter((b) => b.type === 'text')
                  .map((b) => b.text)
                  .join('\n') ?? '',
            };
    }
    if (e.type === 'agent_settled')
      this.turn.finish(e.aborted ? { ok: false, text: '', error: 'pi 已中止這一輪' } : this.turn.result);
  }
  private progress(e: Wire, emit: NonNullable<AgentContext['onProgress']>) {
    if (e.type === 'message_update') {
      const { type, delta } = e.assistantMessageEvent ?? {};
      if (typeof delta === 'string' && delta && (type === 'thinking_delta' || type === 'text_delta'))
        emit({ type: type === 'thinking_delta' ? 'thinking' : 'text', delta });
    } else if (e.toolCallId && (e.type === 'tool_execution_start' || e.type === 'tool_execution_end')) {
      const tools = this.turn!.tools;
      const id = e.toolCallId;
      const summary = tools.get(id) ?? { title: permissionDisplayText(e.toolName || '執行工具') };
      if (e.type === 'tool_execution_start') {
        if (e.args != null) summary.detail = permissionDisplayText(displayToolValue(e.args)).slice(0, 300);
        tools.set(id, summary);
        emit({ type: 'step', id, ...summary, status: 'running' });
      } else {
        tools.delete(id);
        emit({ type: 'step', id, ...summary, status: e.isError ? 'error' : 'done' });
      }
    }
  }
  private async dialog(e: Wire) {
    const request = { ...e, message: typeof e.message === 'string' ? e.message : undefined };
    this.dialogCount++;
    this.updateForkTimer?.();
    try {
      const response = await piPermission(request, this.ctx.ask, this.dialogs.signal).catch(() => ({
        cancelled: true,
      }));
      if (!this.stopped && !this.child.stdin.destroyed && !this.child.stdin.writableEnded)
        this.child.stdin.write(JSON.stringify({ type: 'extension_ui_response', id: e.id, ...response }) + '\n');
    } finally {
      this.dialogCount--;
      this.updateForkTimer?.();
    }
  }
  private request(type: string, body = {}): Promise<Record<string, unknown>> {
    if (this.stopped) return Promise.reject(this.stopped);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ type, id, ...body }) + '\n', (e) => {
        if (e) this.fail(new AgentFailure('無法寫入 pi 程序'));
      });
    });
  }
  private async modelRpc(type: string, body?: object) {
    return modelRequest(this.request(type, body));
  }
  async currentChoice() {
    return piChoice(await this.modelRpc('get_state'));
  }
  async listCommands() {
    const { commands } = await this.modelRpc('get_commands');
    const catalog = new Map<string, SlashCommand>();
    for (const row of Array.isArray(commands) ? commands : []) {
      const name = typeof row?.name === 'string' ? row.name.trim().replace(/^\//, '') : '';
      if (!name || /[\s/]/.test(name) || name.startsWith('sakkan-fork-')) continue;
      catalog.set(name, {
        name,
        description: typeof row.description === 'string' ? row.description : '',
        kind: row.source === 'skill' ? 'skill' : row.source === 'extension' ? 'custom' : 'builtin',
      });
    }
    // get_commands only lists extension commands, templates and skills. Compaction has a native RPC.
    if (!catalog.has('compact'))
      catalog.set('compact', { name: 'compact', description: '壓縮目前對話的上下文', kind: 'builtin' });
    return { commands: [...catalog.values()] };
  }
  async listModels(): Promise<ModelCatalog> {
    const models = piModels(await this.modelRpc('get_available_models'));
    const current = this.defaultChoice ?? (this.pristine ? piChoice(await this.modelRpc('get_state')) : undefined);
    return { models, ...(current ? { current } : {}) };
  }
  async applyModel(choice: ModelChoice) {
    const previous = await this.currentChoice().catch((error: unknown) => {
      if (this.stopped) throw this.stopped;
      if (error instanceof PiRpcFailure) throw new PiStateFailure(error);
      if (!choice.model || !choice.effort) throw unavailable();
      throw error;
    });
    if (this.pristine) this.defaultChoice ??= previous;
    if (!previous && (!choice.model || !choice.effort)) throw unavailable();
    const { model, effort } = await effectiveChoice(choice, async (target) => {
      if (this.defaultChoice && (!target || target === this.defaultChoice.model)) return this.defaultChoice;
      return this.defaults?.(target);
    });
    const target = model !== previous?.model ? piModelTarget(model) : undefined;
    if (!target && effort === previous?.effort) return;
    const setEffort = async (level: string) => {
      if (piChoice(await this.modelRpc('get_state'))?.effort === level) return;
      await this.modelRpc('set_thinking_level', { level });
      if (piChoice(await this.modelRpc('get_state'))?.effort !== level)
        throw new AgentFailure('pi 未套用指定的思考強度');
    };
    await changeModel(
      async () => {
        if (target) {
          this.pristine = false;
          await this.modelRpc('set_model', target);
          if ((await this.currentChoice())?.model !== model) throw new AgentFailure('pi 未套用指定的模型');
        }
        await setEffort(effort);
      },
      async () => {
        const actual = piChoice(await this.modelRpc('get_state'));
        if (actual?.model !== previous?.model) {
          if (!previous) throw new AgentFailure('pi 沒有可還原的模型');
          await this.modelRpc('set_model', piModelTarget(previous.model));
        }
        if (previous?.effort) await setEffort(previous.effort);
      },
    );
  }
  async prepare(choice = defaultModelChoice) {
    // A resumed pi transcript can contain the previous Sakkan overrides.
    if (!choice.model && !choice.effort && !this.nativeSessionId) return;
    try {
      await this.applyModel(choice);
    } catch (error) {
      if (
        this.stopped ||
        error instanceof PiStateFailure ||
        error instanceof ModelRollbackFailure ||
        error instanceof ModelDefaultUnavailable
      )
        throw error;
      if (!choice.model || !choice.effort) throw unavailable();
      this.modelWarning = new AgentFailure(publicError(error));
    }
  }
  private async forkRpc(plan: PiForkPlan) {
    let type: string = plan.type;
    let body: object = plan.type === 'clone' ? {} : { entryId: plan.entryId };
    if (plan.type === 'at') {
      // An unrecognised slash command is treated as a user message. Verify the
      // one-shot command exists before using it, or leave the source untouched.
      const { commands } = await this.modelRpc('get_commands');
      if (
        !this.forkCommand ||
        !Array.isArray(commands) ||
        !commands.some((c) => c.name === this.forkCommand && c.source === 'extension')
      )
        throw new AgentFailure('pi 未提供精確分岔指令，請檢查擴充後再試');
      type = 'prompt';
      body = { message: `/${this.forkCommand} ${plan.entryId}` };
    }
    let timer: NodeJS.Timeout | undefined;
    // Only time spent waiting for pi counts. Each visible question has its own
    // cancellation/deadline; when the last answer is sent, bound the RPC again.
    const timeout = new Promise<never>((_, reject) => {
      this.updateForkTimer = () => {
        clearTimeout(timer);
        if (!this.dialogCount)
          timer = setTimeout(() => reject(new AgentFailure('等待 pi 分岔回應逾時')), 10_000).unref();
      };
      this.updateForkTimer();
    });
    try {
      return await Promise.race([this.request(type, body), timeout]);
    } finally {
      clearTimeout(timer);
      this.updateForkTimer = undefined;
    }
  }
  async fork(position?: string | null) {
    const source = await this.sessionId();
    let plan: PiForkPlan = { type: 'clone' };
    if (position) {
      const after = await this.modelRpc('get_entries', { since: position }).catch((error: unknown) => {
        if (error instanceof PiRpcFailure && error.detail === `Entry not found: ${position}`)
          throw new AgentFailure(missingPosition);
        throw error;
      });
      const exact = piForkEntry(after, position);
      if (!exact) throw new AgentFailure(missingPosition);
      plan = exact;
    }
    this.position = undefined;
    const result = await this.forkRpc(plan);
    const native = await this.sessionId();
    if (
      result.cancelled ||
      (plan.type === 'at' && result.disposition !== 'handled') ||
      native === source ||
      native === this.nativeSessionId
    )
      throw new AgentFailure('pi 未能分岔對話');
    this.nativeSessionId = native;
    this.ctx.onSessionId(native);
    // saveNativeSession clears the old leaf when adopting the new id. If the
    // extension could not read the fork's leaf, keep the proven source cutoff.
    this.savePosition(native, position ?? undefined);
  }
  private async sessionId() {
    const state = await this.modelRpc('get_state');
    const id = state.sessionFile ?? state.sessionId;
    if (typeof id !== 'string' || !id) throw new AgentFailure('pi 沒有回傳 session');
    return id;
  }
  private savePosition(id: string, fallback?: string) {
    const leaf = this.position?.session === id ? this.position.leafId : fallback;
    if (leaf !== undefined) this.ctx.onNativePosition?.(id, leaf);
  }
  async publishFallbackSession() {
    const id = await this.sessionId();
    this.nativeSessionId = id;
    this.ctx.onSessionId(id);
    this.ctx.onNativePosition?.(id, null);
  }
  async run(input: AgentInput): Promise<AgentResult> {
    if (this.dialogs.signal.aborted) this.dialogs = new AbortController();
    const id = await this.sessionId();
    this.nativeSessionId = id;
    this.ctx.onSessionId(id);
    this.position = undefined; // Require a fresh observation from this turn.
    const settled = new Promise<AgentResult>((finish) => {
      this.turn = { finish, result: { ok: true, text: '' }, tools: new Map() };
    });
    try {
      if (input.isSlashCommand && input.text.trim() === '/compact') {
        await this.request('compact');
        return { ok: true, text: '已完成對話壓縮。' };
      }
      const response = await this.request('prompt', {
        message: input.text,
        images: input.images.map((i) => ({ type: 'image', data: i.base64, mimeType: i.mime })),
      });
      if (response.disposition === 'handled') return { ok: true, text: '' };
      return await settled;
    } finally {
      this.turn = undefined;
      this.savePosition(id);
    }
  }
  async interrupt() {
    const pending = this.request('abort');
    this.dialogs.abort();
    await pending;
  }
  close() {
    this.ctx.onExit();
    this.dialogs.abort();
    return closeChild(this.child);
  }
}
export function piAdapter(
  executable = () => agentCommand('pi'),
): AgentAdapter & { prepareTerminalCommand(ref: TerminalRef, os?: NodeJS.Platform): Promise<string> } {
  async function probe<T>(cwd: string, model: string | undefined, read: (p: PiProcess) => Promise<T>) {
    const { command, args } = executable();
    const proc = new PiProcess(
      startChild(
        command,
        [...args, '--mode', 'rpc', '--no-session', ...(model ? ['--model', model] : [])],
        cwd,
        undefined,
        'pi models',
      ),
      { nativeSessionId: null, onExit() {}, onSessionId() {}, ask: async () => null },
    );
    try {
      return await read(proc);
    } finally {
      await proc.close();
    }
  }
  async function start(ctx: AgentContext) {
    const { command, args } = executable();
    await requireSession(ctx.cwd, ctx.nativeSessionId);
    const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const forkCommand = ctx.forkPending ? `sakkan-fork-${randomUUID()}` : undefined;
    const bridge = fileURLToPath(new URL(`./pi-fork.${ext}`, import.meta.url));
    return new PiProcess(
      startChild(
        command,
        [...args, '--mode', 'rpc', ...(ctx.nativeSessionId ? ['--session', ctx.nativeSessionId] : []), '-e', bridge],
        ctx.cwd,
        { ...process.env, [mcpEnv.url]: ctx.mcp.url, [mcpEnv.token]: ctx.mcp.token, [forkCommandEnv]: forkCommand },
        ctx.debugLabel ?? 'pi',
      ),
      ctx,
      (target) => (!target && ctx.defaultModel ? ctx.defaultModel() : probe(ctx.cwd, target, (p) => p.currentChoice())),
      forkCommand,
    );
  }
  function command(ref: TerminalRef, os?: NodeJS.Platform) {
    // Both nulls are explicit in a stored session. Never emit a resume command
    // which tells pi to restore these fields from the transcript instead.
    if (!ref.fresh && (ref.model === null || ref.effort === null)) throw unavailable();
    return terminalCommand(
      ref,
      (id, file, q) =>
        `pi ${ref.fresh ? '--session-id' : '--session'} ${id} -e ${file('pi-bridge.mjs')}` +
        terminalOption('--model', ref.model, q) +
        terminalOption('--thinking', ref.effort, q),
      os,
    );
  }
  return {
    terminalCommand: command,
    async prepareTerminalCommand(ref, os) {
      if (ref.fresh) return command(ref, os);
      await requireSession(ref.cwd, ref.nativeSessionId);
      const effective = await effectiveChoice({ model: ref.model ?? null, effort: ref.effort ?? null }, (target) =>
        probe(ref.cwd, target, (p) => p.currentChoice()),
      );
      return command({ ...ref, ...effective }, os);
    },
    listModels: ({ cwd }) => probe(cwd, undefined, (p) => p.listModels()),
    listCommands: ({ cwd }) => probe(cwd, undefined, (p) => p.listCommands()),
    terminalOccupied: async (ref) => ref.heartbeat > Date.now() - 30000,
    kind: 'pi',
    idleMs: 0,
    async prepareTerminalFork(ctx) {
      let proc: PiProcess | undefined;
      try {
        proc = await start(ctx);
        await proc.fork(ctx.nativePosition);
      } catch (error) {
        if (!isRecoverableSessionError(error, false)) throw error;
        debugError(error, 'pi 終端交接分岔失敗，改開新對話');
        ctx.onSessionReset?.();
        ctx.onSessionWarning?.(SESSION_FORK_WARNING);
      } finally {
        await proc?.close().catch(() => undefined);
      }
    },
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
      let proc: PiProcess | undefined;
      try {
        try {
          proc = await start(attemptCtx);
          if (attemptCtx.forkPending && attemptCtx.nativeSessionId) await proc.fork(attemptCtx.nativePosition);
          await proc.prepare(attemptCtx.modelChoice);
          suppressExit = false;
          if (attemptExited) ctx.onExit();
          return proc;
        } catch (error) {
          if (!ctx.nativeSessionId || !isRecoverableSessionError(error, false)) {
            suppressExit = false;
            if (attemptExited) ctx.onExit();
            throw error;
          }
          debugError(error, `pi ${ctx.forkPending ? '分岔' : '接續'}對話失敗，改開新對話`);
          await proc?.close().catch(() => undefined);
          proc = undefined;
          const freshCtx: AgentContext = { ...ctx, nativeSessionId: null, forkPending: false, nativePosition: null };
          proc = await start(freshCtx);
          await proc.prepare(freshCtx.modelChoice);
          await proc.publishFallbackSession();
          freshCtx.onSessionWarning?.(ctx.forkPending ? SESSION_FORK_WARNING : SESSION_RESUME_WARNING);
          return proc;
        }
      } catch (error) {
        suppressExit = false;
        await proc?.close().catch(() => undefined);
        throw error;
      }
    },
  };
}
