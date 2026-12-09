import { TerminalOwner } from './terminal-owner.js';
import { mcpUrl } from './terminal-files.js';
import {
  SAKKAN_AUTHOR,
  defaultModelChoice,
  type Actor,
  type BuiltinAgentKind,
  type CommandCatalog,
  type ModelCatalog,
  type ModelChoice,
  type Session,
} from '@sakkan/shared';
import { type Catalog, type WorkHandle } from '../works/catalog.js';
import {
  getAgent,
  getSession,
  nativeSessionOptions,
  sessionDirectory,
  saveNativePosition,
  saveNativeSession,
} from '../db/agents.js';
import { claimManagedMessage, finishManagedTurn, retainClaim } from '../db/feedback.js';
import { agentReply, getThread, hasMessageAnswer, messageAnchor } from '../db/discussion.js';
import { clearAgentStatus, emitAgentCursor, setStatus } from '../db/runtime.js';
import { PermissionWait } from './permission-wait.js';
import { AgentFailure, publicError, type AgentAdapter, type AgentContext, type AgentProcess } from './adapter.js';
import { fail } from '../works/paths.js';
import { ModelCache } from './model-cache.js';
import { CommandCache } from './command-cache.js';
import { ProgressTracker } from './progress.js';
import { ModelDefaultUnavailable, ModelRollbackFailure } from './model-control.js';
import { commentPosition, turnInput } from './input.js';
import { hasRecoveryNotice, unfinishedPrefix, unfinishedTurnPrefix } from './interrupted-notice.js';
import { currentDebugLog, debugError, debugLog } from '../debug-log.js';
import { debugSubject } from '../debug-subject.js';
import { mcpAgentToken } from '../http/security.js';

const queued = `FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.role='user' AND m.status='queued'`;
function recoverTurn(
  h: WorkHandle,
  session: Session,
  reason = 'Sakkan 重開時中斷了，已經做的部分可能已經生效，沒有自動重做。',
) {
  const actor = `agent:${session.agent_id}` as const;
  const author = `subagent:${session.agent_id}:${SAKKAN_AUTHOR}` as const;
  // An older runner did not store the input ID. Its claim event immediately preceded the transition to
  // managed; later tool calls can change the status or claim other messages while that turn is running.
  const legacyId =
    !session.lease_id &&
    h.db
      .prepare(
        `WITH modes AS (
    SELECT seq,json_extract(payload_json,'$.writer_mode') mode FROM events
      WHERE type='session.updated' AND json_extract(payload_json,'$.id')=?
    ), start AS (
      SELECT MIN(seq) seq FROM modes WHERE mode='managed' AND seq>(SELECT COALESCE(MAX(seq),0) FROM modes WHERE mode<>'managed')
    ) SELECT m.id FROM events e JOIN messages m ON m.id=json_extract(e.payload_json,'$.id') JOIN threads t ON t.id=m.thread_id
      WHERE t.session_id=? AND m.role='user' AND e.type='message.status' AND json_extract(e.payload_json,'$.status')='claimed'
        AND e.seq<(SELECT seq FROM start) ORDER BY e.seq DESC LIMIT 1`,
      )
      .get(session.id, session.id)?.id;
  const messageId = session.lease_id || (legacyId && String(legacyId));
  const where = messageId ? 'm.id=?' : "m.status='claimed'";
  const rows = h.db
    .prepare(
      `SELECT m.id,m.thread_id FROM messages m JOIN threads t ON t.id=m.thread_id
    WHERE t.session_id=? AND m.role='user' AND ${where} LIMIT 2`,
    )
    .all(session.id, ...(messageId ? [messageId] : []));
  const input = rows[0];
  if (input) {
    const thread = String(input.thread_id);
    const id = rows.length === 1 ? String(input.id) : undefined;
    if (id) retainClaim(h, actor, id);
    if (!hasRecoveryNotice(h, thread, id))
      agentReply(h, author, thread, (id ? unfinishedPrefix : unfinishedTurnPrefix) + reason, { interrupted: id });
  }
  finishManagedTurn(h, actor, session.id, session.lease_id, 'failed');
}

class SessionRunner {
  private process?: AgentProcess;
  private generation = 0;
  private applied?: ModelChoice;
  private discovering?: Promise<ModelCatalog | undefined>;
  private discoveringCommands?: Promise<CommandCatalog | undefined>;
  private progress?: ProgressTracker;
  private timer?: NodeJS.Timeout;
  private closing?: Promise<void>;
  private stopped = false;
  private drain?: Promise<void>;
  private again = false;
  private permissions?: PermissionWait;
  constructor(
    private h: WorkHandle,
    private sessionId: string,
    private adapter: AgentAdapter,
    private mcpToken: string,
    private owner: TerminalOwner,
    private busy: (working: boolean) => void,
    private release: () => void,
    private defaultModel: NonNullable<AgentContext['defaultModel']>,
  ) {}
  wake() {
    this.again = true;
    this.drain ??= this.pump()
      .catch((error: unknown) => {
        debugError(error, `agent 背景處理失敗 ${debugSubject(this.h, undefined, this.sessionId)}`);
        // A database or cleanup error must not crash unrelated sessions or leak provider output.
        console.error('無法處理畫布留言，請檢查作品資料庫及 agent 程序');
      })
      .finally(() => {
        this.drain = undefined;
        if (this.again && !this.stopped) this.wake();
        else if (!this.process && !this.closing) this.release();
      });
  }
  private async pump() {
    do {
      this.again = false;
      while (!this.stopped && !this.h.work.archived_at) {
        const row = this.h.db
          .prepare(`SELECT m.id,m.thread_id ${queued} AND t.session_id=? ORDER BY m.rowid LIMIT 1`)
          .get(this.sessionId);
        if (!row) break;
        if ((await this.owner.occupied(this.h, this.sessionId)) || this.stopped) return;
        const session = getSession(this.h, this.sessionId);
        if (session.writer_mode === 'attached' || this.h.work.archived_at) return;
        // A previous turn may have closed its process but failed to persist the final notice/release.
        if (session.writer_mode === 'managed' || session.lease_id)
          recoverTurn(this.h, session, 'Sakkan 沒能記下這一輪的結果，沒有自動重做。');
        const actor = `agent:${session.agent_id}` as const;
        await this.turn(actor, session, String(row.thread_id), String(row.id));
      }
    } while (this.again && !this.stopped);
  }
  discovery() {
    if (this.running || this.discoveringCommands || !this.process?.listModels) return;
    this.discovering ??= this.process.listModels().finally(() => {
      this.discovering = undefined;
    });
    return this.discovering;
  }
  commandDiscovery() {
    if (this.running || this.discovering || !this.process?.listCommands) return;
    this.discoveringCommands ??= this.process.listCommands().finally(() => {
      this.discoveringCommands = undefined;
    });
    return this.discoveringCommands;
  }
  private async prepareProcess(
    ctx: Omit<AgentContext, 'nativeSessionId' | 'onExit'>,
    choice: ModelChoice,
    warn: (error: unknown) => void,
    subject: string,
  ) {
    const same = this.applied?.model === choice.model && this.applied.effort === choice.effort;
    if (this.process && same) return this.process;
    const previous = this.applied ?? defaultModelChoice;
    const open = async (settings: ModelChoice) => {
      await this.closing;
      if (this.stopped) throw new AgentFailure('伺服器已停止處理這一輪');
      const generation = ++this.generation;
      let exited = false;
      this.permissions ??= new PermissionWait(this.h, this.sessionId, subject);
      const proc = await this.adapter.open({
        ...ctx,
        nativeSessionId: getSession(this.h, this.sessionId).native_session_id,
        ...nativeSessionOptions(this.h, this.sessionId),
        modelChoice: settings,
        // A reused process reports to the current turn; a retired one must never report to its replacement.
        onProgress: (update) => {
          if (!exited && this.generation === generation) this.progress?.apply(update);
        },
        onExit: () => {
          if (this.generation !== generation) return;
          exited = true;
          this.permissions?.close();
          if (this.process) this.retire();
        },
      });
      if (exited) {
        await proc.close();
        throw new AgentFailure('agent 程序已結束');
      }
      this.process = proc;
      this.applied = proc.modelWarning ? undefined : settings;
      if (proc.modelWarning) warn(proc.modelWarning);
      return proc;
    };
    try {
      if (!this.process) return await open(choice);
      const warning = await this.process.applyModel(choice);
      if (!this.process) throw new AgentFailure('agent 程序已結束');
      this.applied = choice;
      if (warning) warn(warning);
      return this.process;
    } catch (error) {
      if (error instanceof ModelDefaultUnavailable) throw error;
      if (this.stopped || (!this.process && !choice.model && !choice.effort && !previous.model && !previous.effort))
        throw error;
      warn(error);
      if (error instanceof ModelRollbackFailure) await this.drop();
      if (this.process) return this.process;
      this.permissions?.close();
      this.permissions = undefined;
      return open(previous);
    }
  }
  private async turn(actor: Actor, session: Session, thread: string, id: string) {
    const agentId = session.agent_id;
    const subject = debugSubject(this.h, undefined, session);
    const info = `${subject} thread=${thread}`;
    debugLog('agent', `一輪開始 ${info}`);
    let claimed: boolean | undefined;
    let succeeded = false;
    this.running = true;
    this.h.pending++;
    try {
      claimed = claimManagedMessage(this.h, actor, this.sessionId, id);
      if (!claimed) return; // A competing claimant won; keep the idle timer.
      clearTimeout(this.timer);
      this.busy(true);
      await this.runClaim(actor, session, thread, id, subject);
      succeeded = true;
    } catch (error) {
      if (!claimed) throw error;
      debugLog('agent', `一輪出錯 ${info}：${error instanceof Error ? error.message : String(error)}`);
      let recorded = false;
      try {
        retainClaim(this.h, actor, id);
        agentReply(this.h, `subagent:${agentId}:${SAKKAN_AUTHOR}`, thread, publicError(error), { interrupted: id });
        recorded = true;
      } finally {
        finishManagedTurn(this.h, actor, this.sessionId, id, recorded ? 'failed' : 'unrecorded');
      }
    } finally {
      this.h.pending--;
      this.running = false;
      try {
        const progress = this.progress;
        this.progress = undefined;
        progress?.finish(succeeded);
        this.permissions?.close();
        this.permissions = undefined;
        if (claimed) {
          emitAgentCursor(this.h, { agent_id: agentId, thread_id: thread, phase: 'hide' });
          this.busy(false);
        }
        debugLog('agent', `一輪結束 ${info} 結果=${succeeded ? '成功' : '失敗'}`);
      } finally {
        if (succeeded) await this.afterTurn();
        else if (claimed !== false) await this.drop();
      }
    }
  }
  private async runClaim(actor: Actor, session: Session, thread: string, id: string, subject: string) {
    const agentId = session.agent_id;
    this.progress = new ProgressTracker(this.h, { thread_id: thread, session_id: session.id, agent_id: agentId });
    const startPos = commentPosition(this.h, messageAnchor(this.h, getThread(this.h, thread), id));
    emitAgentCursor(this.h, {
      agent_id: agentId,
      thread_id: thread,
      phase: 'move',
      x: startPos.x,
      y: startPos.y,
      label: '思考中…',
    });
    let modelWarning: string | undefined;
    const seenSessionWarnings = new Set<string>();
    const sessionWarnings: string[] = [];
    const note = () => {
      if (modelWarning) {
        const text = modelWarning;
        modelWarning = undefined;
        agentReply(this.h, `subagent:${agentId}:${SAKKAN_AUTHOR}`, thread, text);
      }
      for (const text of sessionWarnings.splice(0)) {
        agentReply(this.h, `subagent:${agentId}:${SAKKAN_AUTHOR}`, thread, text);
      }
    };
    try {
      const input = await turnInput(this.h, thread, id);
      await this.closing;
      await this.discovering?.catch(() => undefined);
      await this.discoveringCommands?.catch(() => undefined);
      if (this.stopped) throw new AgentFailure('伺服器已停止處理這一輪');
      if (this.process) this.permissions = new PermissionWait(this.h, this.sessionId, subject);
      currentDebugLog()?.protect(this.mcpToken);
      const proc = await this.prepareProcess(
        {
          cwd: sessionDirectory(this.h, this.sessionId),
          defaultModel: this.defaultModel,
          ...(subject && { debugLabel: `${this.adapter.kind} ${subject}` }),
          mcp: { url: mcpUrl(this.h.id, agentId, this.sessionId), token: this.mcpToken },
          onSessionId: (native) => {
            saveNativeSession(this.h, this.sessionId, native);
            this.owner.watch(this.h, this.sessionId);
          },
          onNativePosition: (native, position) => saveNativePosition(this.h, this.sessionId, native, position),
          onSessionWarning: (text) => {
            if (text && !seenSessionWarnings.has(text)) {
              seenSessionWarnings.add(text);
              sessionWarnings.push(text);
            }
          },
          ask: (input) => this.permissions?.ask(input) ?? Promise.resolve(null),
        },
        { model: session.model, effort: session.effort },
        (error) => {
          modelWarning = `未能套用指定的模型或思考強度：${publicError(error)}`;
        },
        subject,
      );
      if (this.stopped) throw new AgentFailure('伺服器已停止處理這一輪');
      if (this.process !== proc) throw new AgentFailure('agent 程序已結束');
      const result = await proc.run(input);
      if (!result.ok) throw new AgentFailure(result.error || 'agent 未完成這一輪');
      const autoReply = !hasMessageAnswer(this.h, id);
      note();
      if (autoReply) {
        const text = input.isSlashCommand && !result.text.trim() ? '已完成指令。' : result.text;
        if (!text.trim()) throw new AgentFailure('agent 沒有回傳文字');
        agentReply(this.h, actor, thread, text, { answers: [id] });
      }
      finishManagedTurn(this.h, actor, this.sessionId, id, 'resolved');
    } finally {
      note();
    }
  }
  private retire() {
    void this.drop()
      .catch((error: unknown) => {
        debugError(error, `未能關閉 agent 程序 ${debugSubject(this.h, undefined, this.sessionId)}`);
        console.error('未能關閉 agent 程序');
      })
      .finally(() => {
        if (!this.drain && !this.process && !this.closing) this.release();
      });
  }
  private async afterTurn() {
    if (!this.process || !this.adapter.idleMs || this.stopped) return this.drop();
    this.timer = setTimeout(() => this.retire(), this.adapter.idleMs).unref();
  }
  private async drop() {
    clearTimeout(this.timer);
    if (!this.process) return this.closing;
    const proc = this.process;
    this.process = undefined;
    this.generation++;
    this.closing = proc.close().finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }
  running = false;
  async stop() {
    this.stopped = true;
    this.permissions?.close();
    await this.drop();
    await this.drain;
  }
}
export class AgentRunner {
  private modelCache = new ModelCache();
  private commandCache = new CommandCache();
  private sessions = new Map<string, SessionRunner>();
  private working = new Map<string, number>();
  private stopped = false;
  private unsubscribe: () => void;
  readonly terminal: TerminalOwner;
  constructor(
    private works: Catalog,
    private registry: Record<BuiltinAgentKind, AgentAdapter>,
    private token: string,
  ) {
    this.terminal = new TerminalOwner(
      registry,
      works.env.platform,
      token,
      (h, id) => !!this.sessions.get(`${h.id}:${id}`)?.running,
      async (h, id) => {
        const key = `${h.id}:${id}`,
          runner = this.sessions.get(key);
        if (runner) {
          await runner.stop();
          if (this.sessions.get(key) === runner) this.sessions.delete(key);
        }
      },
      (h, id) => this.wake(h, id),
    );
    this.unsubscribe = works.subscribe((h, event) => {
      if (event.type !== 'work.updated' || event.payload.archived_at) return;
      // Renames and restores carry the same payload shape. Read this work's preceding committed update,
      // including an archive recorded before this instance started; do not wake queues on ordinary edits.
      const previous = h.db
        .prepare(
          `SELECT json_extract(payload_json,'$.archived_at') archived_at FROM events
        WHERE type='work.updated' AND seq<? ORDER BY seq DESC LIMIT 1`,
        )
        .get(event.seq);
      if (previous?.archived_at)
        queueMicrotask(() => {
          // Finish publishing work.updated before recovery emits later sequence numbers.
          try {
            if (!this.stopped && !h.work.archived_at) this.resumeWork(h);
          } catch (error) {
            debugError(error, `未能接續還原作品的留言 ${h.id}`);
            console.error('未能接續還原作品的留言，請檢查作品資料庫');
          }
        });
    });
  }
  models(h: WorkHandle, agentId: string) {
    const agent = getAgent(h, agentId);
    if (agent.kind === 'external') fail(409, '模型由 agent 自己決定');
    return this.modelCache.get(h, agentId, this.registry[agent.kind], () =>
      this.idleCatalog(h, agentId, h.agentDir, (r) => r.discovery()?.catch(() => undefined)),
    );
  }
  commands(h: WorkHandle, agentId: string, refresh = false, sessionId?: string) {
    const agent = getAgent(h, agentId);
    if (sessionId && getSession(h, sessionId).agent_id !== agentId) fail(404, '找不到 session');
    if (agent.kind === 'external') fail(409, '這個 agent 不提供指令清單');
    const cwd = sessionId ? sessionDirectory(h, sessionId) : h.agentDir;
    return this.commandCache.get(h, agentId, this.registry[agent.kind], {
      cwd,
      refresh,
      live: () => this.idleCatalog(h, agentId, cwd, (r) => r.commandDiscovery()),
    });
  }
  private async idleCatalog<T>(
    h: WorkHandle,
    agentId: string,
    cwd: string,
    discover: (runner: SessionRunner) => Promise<T | undefined> | undefined,
  ) {
    for (const row of h.db
      .prepare('SELECT id FROM sessions WHERE agent_id=? AND COALESCE(agent_dir,?)=?')
      .all(agentId, h.agentDir, cwd)) {
      const runner = this.sessions.get(`${h.id}:${String(row.id)}`);
      if (!runner) continue;
      const catalog = await discover(runner);
      if (catalog) return catalog;
    }
  }
  private status(h: WorkHandle, agent: string, working: boolean) {
    const key = `${h.id}:${agent}`;
    const next = Math.max(0, (this.working.get(key) ?? 0) + (working ? 1 : -1));
    if (next > 0) this.working.set(key, next);
    else this.working.delete(key);
    if (next === 0) clearAgentStatus(h, agent);
    else if (working && next === 1) setStatus(h, `agent:${agent}`, 'working');
  }
  wake(h: WorkHandle, id: string) {
    if (this.stopped || h.work.archived_at) return;
    const key = `${h.id}:${id}`;
    let runner = this.sessions.get(key);
    if (!runner) {
      const agent = getAgent(h, getSession(h, id).agent_id);
      if (agent.kind === 'external') return;
      runner = new SessionRunner(
        h,
        id,
        this.registry[agent.kind],
        mcpAgentToken(this.token, h.id, agent.id),
        this.terminal,
        (w) => this.status(h, agent.id, w),
        () => {
          if (this.sessions.get(key) === runner) this.sessions.delete(key);
        },
        async () => (await this.models(h, agent.id)).current,
      );
      this.sessions.set(key, runner);
    }
    runner.wake();
  }
  private resumeWork(h: WorkHandle) {
    for (const row of h.db
      .prepare("SELECT id FROM sessions WHERE writer_mode='managed' OR (writer_mode='idle' AND lease_id IS NOT NULL)")
      .all()) {
      const id = String(row.id);
      if (!this.sessions.get(`${h.id}:${id}`)?.running) recoverTurn(h, getSession(h, id));
    }
    this.terminal.watchRestored(h);
    for (const row of h.db.prepare(`SELECT DISTINCT t.session_id ${queued}`).all())
      this.wake(h, String(row.session_id));
  }
  recover() {
    for (const work of this.works.list()) this.resumeWork(this.works.get(work.id));
  }
  async close() {
    this.stopped = true;
    this.unsubscribe();
    await this.terminal.close();
    await Promise.all([...this.sessions.values()].map((r) => r.stop()));
    this.sessions.clear();
  }
}
