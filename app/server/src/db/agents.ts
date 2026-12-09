import type { DatabaseSync } from 'node:sqlite';
import { ulid } from 'ulid';
import {
  AGENT_INFO,
  type Agent,
  DEFAULT_SESSION_TITLE,
  agentSchema,
  defaultModelChoice,
  sessionSchema,
  type ModelChoice,
  type RequestOf,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { mutation, type Notify } from './events.js';
import { insert, now, update } from './records.js';

export function getAgent(h: WorkHandle, id: string) {
  const row = h.db.prepare('SELECT * FROM agents WHERE id=?').get(id) ?? fail(404, '找不到 agent');
  return agentSchema.parse({ ...row, work_id: h.id });
}
const publicSessions = `SELECT id,agent_id,native_session_id,title,writer_mode,lease_id,created_at,updated_at,model,effort FROM sessions`;
export function listSessions(h: WorkHandle) {
  return h.db
    .prepare(publicSessions)
    .all()
    .map((row) => sessionSchema.parse(row));
}
export function getSession(h: WorkHandle, id: string) {
  return sessionSchema.parse(h.db.prepare(`${publicSessions} WHERE id=?`).get(id) ?? fail(404, '找不到 session'));
}
export function sessionDirectory(h: WorkHandle, id: string) {
  const row = h.db.prepare('SELECT agent_dir FROM sessions WHERE id=?').get(id) ?? fail(404, '找不到 session');
  return typeof row.agent_dir === 'string' ? row.agent_dir : h.agentDir;
}
export function nativeSessionOptions(h: WorkHandle, id: string) {
  const row = h.db.prepare('SELECT fork_pending,native_position FROM sessions WHERE id=?').get(id);
  return {
    forkPending: !!row?.fork_pending,
    nativePosition: typeof row?.native_position === 'string' ? row.native_position : null,
  };
}
export function saveNativePosition(h: WorkHandle, id: string, native: string, position: string | null) {
  h.db
    .prepare('UPDATE sessions SET native_position=? WHERE id=? AND native_session_id=? AND fork_pending=0')
    .run(position, id, native);
}
export function saveNativeSession(h: WorkHandle, id: string, native: string) {
  if (getSession(h, id).native_session_id === native) return;
  mutation(h, (notify) => {
    update(h.db, 'sessions', id, {
      native_session_id: native,
      fork_pending: 0,
      native_position: null,
      updated_at: now(),
    });
    notify({ type: 'session.updated', payload: getSession(h, id) });
  });
}
// Called inside the catalog's transaction that assigns the copy its new work ID.
export function resetCopiedSessions(db: DatabaseSync, time: string) {
  db.exec(`UPDATE sessions SET native_session_id=NULL,native_position=NULL
      WHERE id IN (SELECT session_id FROM terminal_state WHERE provisional<>0);
    UPDATE sessions SET fork_pending=(native_session_id IS NOT NULL),writer_mode='idle',lease_id=NULL;
    DELETE FROM terminal_state;
    UPDATE messages SET status='skipped' WHERE role='user' AND status IN ('queued','claimed');`);
  db.prepare("UPDATE permission_requests SET status='cancelled',choice=NULL,answered_at=? WHERE status='pending'").run(
    time,
  );
  db.prepare("INSERT INTO events(type,payload_json,created_at) VALUES ('snapshot.reset','{}',?)").run(time);
}
function insertAgent(
  h: WorkHandle,
  fields: Pick<Agent, 'kind' | 'name'> & { external_connected_at?: string | null },
  notify: Notify,
) {
  const agent = agentSchema.parse({
    ...fields,
    id: ulid(),
    work_id: h.id,
    permission: 'edit',
    model: null,
    avatar_blob: null,
    external_connected_at: fields.external_connected_at ?? null,
    created_at: now(),
  });
  insert(h.db, 'agents', agent);
  notify({ type: 'agent.updated', payload: agent });
  return agent;
}
export function getOrCreateAgent(h: WorkHandle, fields: RequestOf<'createAgent'>['body'], notify: Notify) {
  const row = h.db.prepare('SELECT id FROM agents WHERE kind=?').get(fields.kind);
  return row ? getAgent(h, String(row.id)) : insertAgent(h, fields, notify);
}
export function createAgent(h: WorkHandle, fields: RequestOf<'createAgent'>['body']) {
  return mutation(h, (notify) => getOrCreateAgent(h, fields, notify));
}
export function pendingExternal(h: WorkHandle) {
  return mutation(h, (notify) => {
    const row = h.db.prepare("SELECT id FROM agents WHERE kind='external' AND external_connected_at IS NULL").get();
    return row
      ? getAgent(h, String(row.id))
      : insertAgent(h, { kind: 'external', name: AGENT_INFO.external.name }, notify);
  });
}
export function connectExternal(h: WorkHandle, id: string, name: string) {
  mutation(h, (notify) => {
    const result = h.db
      .prepare(
        "UPDATE agents SET name=?,external_connected_at=? WHERE id=? AND kind='external' AND external_connected_at IS NULL",
      )
      .run(name, now(), id);
    if (result.changes) notify({ type: 'agent.updated', payload: getAgent(h, id) });
  });
}
export function activeExternalAgent(h: WorkHandle, clientName?: string): Agent {
  const name = clientName?.trim() || undefined;
  return mutation(h, (notify) => {
    if (name) {
      const existing = h.db
        .prepare(
          "SELECT id FROM agents WHERE kind='external' AND external_connected_at IS NOT NULL AND name=? ORDER BY external_connected_at DESC, created_at DESC, id DESC LIMIT 1",
        )
        .get(name);
      if (existing) return getAgent(h, String(existing.id));
    }
    const connected = h.db
      .prepare(
        "SELECT id FROM agents WHERE kind='external' AND external_connected_at IS NOT NULL ORDER BY external_connected_at DESC, created_at DESC, id DESC LIMIT 1",
      )
      .get();
    if (connected) {
      if (!name) return getAgent(h, String(connected.id));
      return insertAgent(h, { kind: 'external', name, external_connected_at: now() }, notify);
    }
    const pending = h.db.prepare("SELECT id FROM agents WHERE kind='external' AND external_connected_at IS NULL").get();
    if (pending) {
      const id = String(pending.id);
      if (!name) return getAgent(h, id);
      h.db
        .prepare(
          "UPDATE agents SET name=?,external_connected_at=? WHERE id=? AND kind='external' AND external_connected_at IS NULL",
        )
        .run(name, now(), id);
      const updated = getAgent(h, id);
      notify({ type: 'agent.updated', payload: updated });
      return updated;
    }
    return insertAgent(
      h,
      name
        ? { kind: 'external', name, external_connected_at: now() }
        : { kind: 'external', name: AGENT_INFO.external.name },
      notify,
    );
  });
}
export function patchAgent(h: WorkHandle, id: string, changes: RequestOf<'patchAgent'>['body']) {
  return mutation(h, (notify) => {
    const agent = { ...getAgent(h, id), ...changes };
    update(h.db, 'agents', id, changes);
    notify({ type: 'agent.updated', payload: agent });
    return agent;
  });
}
export function sessionWriter(
  h: WorkHandle,
  id: string,
  mode: 'attached' | 'idle' | 'managed',
  native = getSession(h, id).native_session_id,
) {
  const session = getSession(h, id);
  if (session.writer_mode === mode && session.native_session_id === native) return;
  mutation(h, (notify) => {
    update(h.db, 'sessions', id, { writer_mode: mode, native_session_id: native, updated_at: now() });
    notify({ type: 'session.updated', payload: getSession(h, id) });
  });
}
export function patchSessionModel(h: WorkHandle, id: string, choice: ModelChoice) {
  const session = getSession(h, id);
  if (getAgent(h, session.agent_id).kind === 'external' && (choice.model || choice.effort))
    fail(409, '模型由 agent 自己決定');
  if (session.model === choice.model && session.effort === choice.effort) return session;
  return mutation(h, (notify) => {
    update(h.db, 'sessions', id, choice);
    const changed = getSession(h, id);
    notify({ type: 'session.updated', payload: changed });
    return changed;
  });
}
// The owning mutation publishes session.updated once the initial state is complete.
export function insertSession(h: WorkHandle, agent: Agent, title: string, choice?: Partial<ModelChoice>) {
  if (agent.kind === 'external' && (choice?.model || choice?.effort)) fail(409, '模型由 agent 自己決定');
  const time = now();
  const session = sessionSchema.parse({
    ...defaultModelChoice,
    ...choice,
    id: ulid(),
    agent_id: agent.id,
    native_session_id: null,
    title,
    writer_mode: 'idle',
    lease_id: null,
    created_at: time,
    updated_at: time,
  });
  insert(h.db, 'sessions', { ...session, agent_dir: h.agentDir });
  return session;
}
export function createSession(h: WorkHandle, agentId: string, choice?: Partial<ModelChoice>) {
  return mutation(h, (notify) => {
    const session = insertSession(h, getAgent(h, agentId), DEFAULT_SESSION_TITLE, choice);
    notify({ type: 'session.updated', payload: session });
    return session;
  });
}
