import type { Actor, Session } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { authorize } from './permissions.js';
import { getSession } from './agents.js';
import { mutation, type Notify } from './events.js';
import { threadSummaries } from './discussion.js';
import { now, update } from './records.js';
function changeMessages(
  h: WorkHandle,
  notify: Notify,
  actor: Actor,
  ids: string[],
  status: 'claimed' | 'resolved',
  restoreClaim = false,
) {
  const agent = authorize(h, actor, 'discussion') ?? fail(400, '請提供 agent');
  const threads = new Set<string>(),
    updated: string[] = [];
  for (const id of new Set(ids)) {
    const row =
      h.db
        .prepare(
          `SELECT m.status,m.role,m.thread_id,m.claimed_at,s.agent_id FROM messages m JOIN threads t ON t.id=m.thread_id JOIN sessions s ON s.id=t.session_id WHERE m.id=?`,
        )
        .get(id) ?? fail(404, '找不到留言');
    if (row.agent_id !== agent.id) fail(403, '這則留言屬於其他 agent');
    if (row.role !== 'user') fail(400, '只能更新使用者的留言');
    if (
      row.status === 'skipped' ||
      row.status === status ||
      (status === 'claimed' && !restoreClaim && row.status !== 'queued')
    )
      continue;
    const firstClaim = !restoreClaim && status === 'claimed' && row.claimed_at === null;
    update(h.db, 'messages', id, { status, ...(firstClaim ? { claimed_at: now() } : {}) });
    updated.push(id);
    notify({ type: 'message.status', payload: { id, status } });
    threads.add(String(row.thread_id));
  }
  for (const id of threads) notify({ type: 'thread.updated', payload: threadSummaries(h, id)[0] });
  return updated;
}
function setMessages(h: WorkHandle, actor: Actor, ids: string[], status: 'claimed' | 'resolved', restoreClaim = false) {
  return mutation(h, (notify) => changeMessages(h, notify, actor, ids, status, restoreClaim));
}
export const claimMessages = (h: WorkHandle, actor: Actor, ids: string[]) => setMessages(h, actor, ids, 'claimed');
export function releaseClaimedMessages(h: WorkHandle, actor: Actor, ids: string[]) {
  if (!ids.length) return [];
  const agent = authorize(h, actor, 'discussion') ?? fail(400, '請提供 agent');
  return mutation(h, (notify) => {
    const threads = new Set<string>(),
      released: string[] = [];
    for (const id of new Set(ids)) {
      const row = h.db
        .prepare(
          `SELECT m.status,m.role,m.thread_id,s.agent_id FROM messages m JOIN threads t ON t.id=m.thread_id JOIN sessions s ON s.id=t.session_id WHERE m.id=?`,
        )
        .get(id);
      if (!row || row.agent_id !== agent.id || row.role !== 'user' || row.status !== 'claimed') continue;
      update(h.db, 'messages', id, { status: 'queued' });
      released.push(id);
      notify({ type: 'message.status', payload: { id, status: 'queued' } });
      threads.add(String(row.thread_id));
    }
    for (const id of threads) notify({ type: 'thread.updated', payload: threadSummaries(h, id)[0] });
    return released;
  });
}
// A tool may have resolved this message before the managed turn subsequently failed.
export const retainClaim = (h: WorkHandle, actor: Actor, id: string) => setMessages(h, actor, [id], 'claimed', true);
export const resolveMessages = (h: WorkHandle, actor: Actor, ids: string[]) => setMessages(h, actor, ids, 'resolved');

// A managed turn has exactly one input. Its lease survives an early MCP resolve or a server restart.
function managedLease(
  h: WorkHandle,
  notify: Notify,
  session: Session,
  mode: Session['writer_mode'],
  id: string | null,
) {
  update(h.db, 'sessions', session.id, {
    writer_mode: mode,
    lease_id: id,
    updated_at: now(),
  });
  notify({ type: 'session.updated', payload: getSession(h, session.id) });
}
export function claimManagedMessage(h: WorkHandle, actor: Actor, session: string, id: string) {
  return mutation(h, (notify) => {
    const owner = getSession(h, session);
    if (owner.writer_mode !== 'idle' || owner.lease_id || !changeMessages(h, notify, actor, [id], 'claimed').length)
      return false;
    managedLease(h, notify, owner, 'managed', id);
    return true;
  });
}
// Commit completion and lease release together: a resolved input with a live lease may only have been
// resolved early by a tool. Never take ownership back from a terminal that attached during the turn.
export function finishManagedTurn(
  h: WorkHandle,
  actor: Actor,
  session: string,
  id: string | null,
  outcome: 'resolved' | 'failed' | 'unrecorded',
) {
  return mutation(h, (notify) => {
    const owner = getSession(h, session);
    if (owner.lease_id !== id) return;
    if (outcome === 'resolved' && id) changeMessages(h, notify, actor, [id], 'resolved');
    // If even the failure notice could not be saved, release the writer but keep the ID for recovery.
    managedLease(
      h,
      notify,
      owner,
      owner.writer_mode === 'managed' ? 'idle' : owner.writer_mode,
      outcome === 'unrecorded' ? id : null,
    );
  });
}
