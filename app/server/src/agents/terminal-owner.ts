import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AGENT_INFO, agentSchema, type BuiltinAgentKind, type Agent } from '@sakkan/shared';
import { getSession, saveNativePosition, saveNativeSession, sessionWriter } from '../db/agents.js';
import { mutation } from '../db/events.js';
import { now, update } from '../db/records.js';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import type { AgentAdapter, TerminalRef } from './adapter.js';
import { interruptTerminalBatch } from './terminal-feedback.js';
import { terminalFiles, mcpUrl } from './terminal-files.js';
import { currentDebugLog, debugError, debugLog } from '../debug-log.js';
import { debugSubject } from '../debug-subject.js';
import { mcpAgentToken } from '../http/security.js';

export class TerminalOwner {
  private watching = new Map<string, { h: WorkHandle; id: string }>();
  private preparing = new Map<string, { seen: boolean }>();
  private timer?: NodeJS.Timeout;
  private scan?: Promise<void>;
  private stopped = false;
  constructor(
    private registry: Record<BuiltinAgentKind, AgentAdapter>,
    private platform: string,
    private token: string,
    private active: (h: WorkHandle, id: string) => boolean,
    private yieldRunner: (h: WorkHandle, id: string) => Promise<void>,
    private resume: (h: WorkHandle, id: string) => void,
  ) {}
  watch(h: WorkHandle, id: string) {
    if (this.stopped) return;
    const { archived, agent } = this.info(h, id);
    if (archived || !AGENT_INFO[agent.kind].canHandoff) return;
    this.watching.set(`${h.id}:${id}`, { h, id });
    this.timer ??= setInterval(() => {
      this.scan ??= this.poll().finally(() => {
        this.scan = undefined;
      });
    }, 2000).unref();
  }
  // The runner calls this on restoration, including for works already archived at startup.
  watchRestored(h: WorkHandle) {
    if (this.stopped) return;
    const rows = h.readPassive((db) =>
      db
        .prepare('SELECT s.id FROM sessions s, works w WHERE w.archived_at IS NULL AND s.native_session_id IS NOT NULL')
        .all(),
    );
    for (const row of rows) this.watch(h, String(row.id));
  }
  private async poll() {
    for (const [key, { h, id }] of this.watching) {
      if (this.stopped) return;
      if (this.preparing.has(key)) continue;
      try {
        const before = this.info(h, id);
        if (before.archived || !before.ref.nativeSessionId) {
          this.watching.delete(key);
          continue;
        }
        const occupied = await this.probe(h, id, before);
        if (this.stopped || this.watching.get(key)?.h !== h) continue;
        if (occupied) await this.yieldRunner(h, id);
        else if (before.mode === 'attached') this.resume(h, id);
      } catch (error) {
        if ((error as { statusCode?: number })?.statusCode === 404) {
          if (this.watching.get(key)?.h === h) this.watching.delete(key);
          continue;
        }
        // A moved work or failed adapter probe must not prevent reclaiming the next session.
        debugError(error, `未能檢查終端狀態 ${key}`);
        console.error('無法檢查終端狀態');
      }
    }
  }
  private info(h: WorkHandle, id: string) {
    return h.readPassive((db) => {
      const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(id) ?? fail(404, '找不到 session');
      const row = db.prepare('SELECT * FROM agents WHERE id=?').get(session.agent_id) ?? fail(404, '找不到 agent');
      const agent = agentSchema.parse({ ...row, work_id: h.id });
      const state = db.prepare('SELECT * FROM terminal_state WHERE session_id=?').get(id);
      return {
        archived: !!db.prepare('SELECT archived_at FROM works').get()?.archived_at,
        agent,
        adapter: agent.kind === 'external' ? undefined : this.registry[agent.kind],
        mode: session.writer_mode,
        state,
        ref: {
          cwd: typeof session.agent_dir === 'string' ? session.agent_dir : h.agentDir,
          nativeSessionId: typeof session.native_session_id === 'string' ? session.native_session_id : null,
          model: typeof session.model === 'string' ? session.model : null,
          effort: typeof session.effort === 'string' ? session.effort : null,
          directory: join(this.platform, 'agents', agent.id, h.id),
          fresh: !!state?.provisional,
          heartbeat: Number(state?.heartbeat ?? 0),
          forkPending: !!session.fork_pending,
          nativePosition: typeof session.native_position === 'string' ? session.native_position : null,
        },
      };
    });
  }
  async occupied(h: WorkHandle, id: string) {
    if (this.preparing.has(`${h.id}:${id}`)) return true;
    return this.probe(h, id, this.info(h, id));
  }
  private async probe(h: WorkHandle, id: string, before: ReturnType<TerminalOwner['info']>) {
    const { agent, ref, adapter } = before;
    if (before.archived) return true;
    if (!adapter || !AGENT_INFO[agent.kind].canHandoff) return false;
    // While a fork is pending the native ID belongs to the original, not this copy.
    const found = !ref.forkPending && (await adapter.terminalOccupied(ref));
    if (this.stopped || this.preparing.has(`${h.id}:${id}`)) return true;
    const current = this.info(h, id);
    const { state } = current;
    if (current.archived) {
      const key = `${h.id}:${id}`;
      if (this.watching.get(key)?.h === h) this.watching.delete(key);
      return true;
    }
    if (found && ref.nativeSessionId === current.ref.nativeSessionId) {
      if (current.mode !== 'attached' || !state || state.deadline || state.provisional) this.seen(h, id);
      return true;
    }
    if (current.ref.nativeSessionId !== ref.nativeSessionId && current.mode === 'attached') return true;
    if (Number(state?.deadline) > Date.now() || Number(state?.heartbeat) > ref.heartbeat) return true;
    if (current.mode === 'attached') {
      if (state?.message_ids_json) {
        // retainClaim emits message.status for a changed status. Notify the clients of interruptions
        // also for rows that were already claimed: their status stays claimed and must not be retried.
        const unchanged = h.db
          .prepare("SELECT id FROM messages WHERE status='claimed' AND id IN (SELECT value FROM json_each(?))")
          .all(state.message_ids_json);
        interruptTerminalBatch(h, id, 'Sakkan 和終端失去了連線。');
        if (unchanged.length)
          mutation(h, (notify) => {
            for (const row of unchanged)
              notify({ type: 'message.status', payload: { id: String(row.id), status: 'claimed' } });
          });
      }
      sessionWriter(h, id, 'idle', state?.provisional ? null : current.ref.nativeSessionId);
      h.db.prepare('DELETE FROM terminal_state WHERE session_id=?').run(id);
      debugLog('agent', `終端交回 ${debugSubject(h, agent, id)}`);
    }
    return false;
  }
  private seen(h: WorkHandle, id: string, pi = false) {
    const preparing = this.preparing.get(`${h.id}:${id}`);
    if (preparing) preparing.seen = true;
    const session = getSession(h, id);
    h.db
      .prepare(
        `INSERT INTO terminal_state(session_id,heartbeat) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET deadline=0, provisional=0,heartbeat=MAX(heartbeat,excluded.heartbeat) WHERE deadline<>0 OR provisional<>0 OR heartbeat<excluded.heartbeat`,
      )
      .run(id, pi ? Date.now() : 0);
    sessionWriter(h, id, 'attached');
    if (session.writer_mode !== 'attached') debugLog('agent', `終端接手 ${debugSubject(h, undefined, session)}`);
    this.watch(h, id);
  }
  async attach(h: WorkHandle, id: string, pi = false) {
    this.seen(h, id, pi);
    await this.yieldRunner(h, id);
  }
  private async waitForRunner(stopped: Promise<void>) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const ready = await Promise.race([
        stopped.then(() => true),
        new Promise<false>((r) => {
          timer = setTimeout(() => r(false), 10000);
        }),
      ]);
      if (!ready) fail(503, 'agent 程序還在收尾，請稍後再交給終端');
    } finally {
      clearTimeout(timer);
    }
  }
  private checkHandoff(h: WorkHandle, id: string) {
    const info = this.info(h, id);
    if (info.archived) fail(409, '作品已封存');
    const { canHandoff, name } = AGENT_INFO[info.agent.kind];
    if (!info.adapter || !canHandoff) fail(409, `${name} 還不能交給終端`);
    if (this.active(h, id) || info.state?.message_ids_json) fail(409, `${info.agent.name} 正在做事，做完再交`);
    return { ...info, adapter: info.adapter };
  }
  async handoff(h: WorkHandle, id: string) {
    this.checkHandoff(h, id);
    const key = `${h.id}:${id}`;
    if (this.preparing.has(key)) fail(409, '對話正在準備交給終端');
    const attempt = { seen: false };
    this.preparing.set(key, attempt);
    let stopped: Promise<void> | undefined;
    try {
      stopped = this.yieldRunner(h, id);
      await this.waitForRunner(stopped);
      let { agent, adapter, ref } = this.checkHandoff(h, id);
      if (ref.forkPending) {
        if (!adapter.prepareTerminalFork) fail(503, '未能分岔終端對話');
        const mcpToken = mcpAgentToken(this.token, h.id, agent.id);
        currentDebugLog()?.protect(mcpToken);
        await adapter.prepareTerminalFork({
          ...ref,
          mcp: { url: mcpUrl(h.id, agent.id, id), token: mcpToken },
          onSessionId: (native) => saveNativeSession(h, id, native),
          onSessionReset: () => {
            mutation(h, (notify) => {
              update(h.db, 'sessions', id, {
                native_session_id: null,
                fork_pending: 0,
                native_position: null,
                updated_at: now(),
              });
              notify({ type: 'session.updated', payload: getSession(h, id) });
            });
          },
          onNativePosition: (native, position) => saveNativePosition(h, id, native, position),
          ask: async () => null,
          onExit() {},
        });
        ref = this.checkHandoff(h, id).ref;
        if (ref.forkPending) fail(503, '未能分岔終端對話');
      }
      // A reservation can still be copied until pasted. Only a live PID, heartbeat or
      // hook observed during this attempt proves that a terminal has taken ownership.
      if (ref.nativeSessionId && (await adapter.terminalOccupied(ref))) this.seen(h, id);
      if (attempt.seen) fail(409, '已有終端正在使用這個對話');
      ref = this.checkHandoff(h, id).ref;
      const prepared = {
        ...ref,
        fresh: ref.fresh || !ref.nativeSessionId,
        nativeSessionId: ref.nativeSessionId ?? randomUUID(),
      };
      prepared.directory = terminalFiles(this.platform, h.id, agent, this.token);
      const command = adapter.prepareTerminalCommand
        ? await adapter.prepareTerminalCommand(prepared)
        : adapter.terminalCommand(prepared);
      const latest = this.checkHandoff(h, id).ref;
      if (
        attempt.seen ||
        this.stopped ||
        latest.nativeSessionId !== ref.nativeSessionId ||
        latest.model !== ref.model ||
        latest.effort !== ref.effort
      )
        fail(409, '對話狀態已改變，請重新交接');
      return this.reserve(h, id, agent, prepared, command);
    } catch (error) {
      // Work queued during stop could have woken the old runner. Wake its replacement
      // once close settles, even if the caller already received a timeout or command error.
      const wake = () => {
        if (!this.stopped && !attempt.seen) {
          const { archived, mode } = this.info(h, id);
          if (!archived && mode !== 'attached') this.resume(h, id);
        }
      };
      void Promise.resolve(stopped)
        .then(wake, wake)
        .catch(() => console.error('未能繼續處理排隊的留言'));
      throw error;
    } finally {
      this.preparing.delete(key);
    }
  }
  private reserve(h: WorkHandle, id: string, agent: Agent, ref: TerminalRef, command: string) {
    h.db
      .prepare(
        `INSERT INTO terminal_state(session_id,deadline,provisional) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET deadline=excluded.deadline,provisional=excluded.provisional`,
      )
      .run(id, Date.now() + 600000, Number(ref.fresh));
    sessionWriter(h, id, 'attached', ref.nativeSessionId);
    this.watch(h, id);
    debugLog('agent', `交給終端 ${debugSubject(h, agent, id)}`);
    return { command };
  }
  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.scan;
    this.watching.clear();
  }
}
