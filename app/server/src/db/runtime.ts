import {
  agentCursorSchema,
  agentStatusSchema,
  threadProgressSchema,
  bounds,
  type AgentCursorPayload,
  type ThreadProgress,
  type RequestOf,
  type Actor,
  type Item,
  type ResponseOf,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { mutation, latest } from './events.js';
import { getItem, update } from './records.js';
import { fail } from '../works/paths.js';
import { authorize } from './permissions.js';

const grace = 5000;
type Viewport = RequestOf<'putPresence'>['body']['viewport'];
class Presence {
  view?: { ids: string[]; viewport: Viewport; until: number };
  expires = new Map<string, number>();
  offlineSince?: number;
  prune(time: number) {
    for (const [id, expiry] of this.expires)
      if (expiry <= time || (this.offlineSince !== undefined && time >= this.offlineSince + grace))
        this.expires.delete(id);
  }
}
const presence = new WeakMap<WorkHandle, Presence>();
function current(h: WorkHandle) {
  let state = presence.get(h);
  if (!state) presence.set(h, (state = new Presence()));
  state.prune(Date.now());
  return state;
}
export function presenceConnection(h: WorkHandle) {
  const state = current(h);
  if (!h.listeners.size) state.view = undefined;
  state.offlineSince = h.listeners.size ? undefined : Date.now();
}
export function putPresence(h: WorkHandle, ids: string[], visible?: string[], viewport?: Viewport) {
  const state = current(h),
    time = Date.now();
  if (!h.listeners.size) state.offlineSince ??= time;
  for (const id of ids) getItem(h.db, h.id, id);
  for (const id of ids) state.expires.set(id, time + grace);
  if (visible) state.view = { ids: visible, viewport, until: time + grace };
  return { ok: true };
}
export function visibleNotePosition(h: WorkHandle, size: { w: number; h: number }) {
  const view = current(h).view;
  if (!view || view.until <= Date.now() || !h.listeners.size) return;
  const box = h.db
    .prepare(
      'SELECT x,y,w,h,rotation FROM items WHERE archived_at IS NULL AND hidden=0 AND id IN (SELECT value FROM json_each(?))',
    )
    .all(JSON.stringify(view.ids))
    .map((row) => bounds(row as Pick<Item, 'x' | 'y' | 'w' | 'h' | 'rotation'>))
    .reduce<ReturnType<typeof bounds> | undefined>(
      (right, b) => (!right || b.x + b.w > right.x + right.w ? b : right),
      undefined,
    );
  const v = view.viewport;
  if (!box && !v) return;
  const x = box ? box.x + box.w + 24 : v!.x + (v!.w - size.w) / 2;
  const y = box?.y ?? v!.y + (v!.h - size.h) / 2;
  return v
    ? { x: Math.max(v.x, Math.min(x, v.x + v.w - size.w)), y: Math.max(v.y, Math.min(y, v.y + v.h - size.h)) }
    : { x, y };
}
export function operating(h: WorkHandle, id: string) {
  const state = presence.get(h),
    time = Date.now();
  if (!state || (state.offlineSince !== undefined && time >= state.offlineSince + grace)) return false;
  return (state.expires.get(id) ?? 0) > time;
}
export function markSeen(h: WorkHandle, ids: string[]) {
  return mutation(h, (notify) => {
    for (const id of new Set(ids)) {
      const item = getItem(h.db, h.id, id);
      if (item.new_by === null) continue;
      const cleared: Pick<Item, 'new_at' | 'new_by'> = { new_at: null, new_by: null };
      update(h.db, 'items', id, cleared);
      notify({ type: 'item.updated', payload: { ...item, ...cleared } });
    }
    return { ok: true };
  });
}
type Status = Extract<ResponseOf<'events'>, { type: 'agent.status' }>['payload'];
const statuses = new WeakMap<WorkHandle, Map<string, Map<Actor, Status>>>();
function lastStatus(active: Map<Actor, Status> | undefined): Status | undefined {
  let last: Status | undefined;
  if (active) for (const status of active.values()) last = status;
  return last;
}
function sameStatus(a: Status | undefined, b: Status) {
  return a?.agent_id === b.agent_id && a.state === b.state && a.text === b.text;
}
export function setStatus(h: WorkHandle, actor: Actor, state: Status['state'], text?: string) {
  const agent = authorize(h, actor, 'discussion');
  if (!agent) fail(400, '請提供 agent');
  const validated = agentStatusSchema.safeParse({ agent_id: agent.id, state, text });
  if (!validated.success) fail(400, 'agent 狀態無效');
  const status = validated.data;
  const byAgent = statuses.get(h) ?? new Map<string, Map<Actor, Status>>();
  statuses.set(h, byAgent);
  let active = byAgent.get(agent.id);
  const previous = lastStatus(active);
  if (state !== 'idle') {
    if (!active) byAgent.set(agent.id, (active = new Map()));
    active.delete(actor);
    active.set(actor, status);
    h.emit({ type: 'agent.status', seq: latest(h), payload: status });
    return status;
  }
  active?.delete(actor);
  const fallback = lastStatus(active);
  if (fallback) {
    if (!sameStatus(previous, fallback)) h.emit({ type: 'agent.status', seq: latest(h), payload: fallback });
    return fallback;
  }
  byAgent.delete(agent.id);
  h.emit({ type: 'agent.status', seq: latest(h), payload: status });
  return status;
}
export function clearAgentStatus(h: WorkHandle, agentId: string) {
  const byAgent = statuses.get(h);
  if (!byAgent?.get(agentId)?.size) return;
  byAgent.delete(agentId);
  const payload = agentStatusSchema.parse({ agent_id: agentId, state: 'idle' });
  h.emit({ type: 'agent.status', seq: latest(h), payload });
}
export const currentStatuses = (h: WorkHandle) =>
  h.agents().map(({ id }) => lastStatus(statuses.get(h)?.get(id)) ?? { agent_id: id, state: 'idle' as const });
export function agentBusy(h: WorkHandle) {
  for (const active of statuses.get(h)?.values() ?? []) if (active.size) return true;
  return false;
}

const progresses = new WeakMap<WorkHandle, Map<string, ThreadProgress>>();
export function setProgress(h: WorkHandle, progress: ThreadProgress) {
  const snapshot = threadProgressSchema.parse(progress);
  let map = progresses.get(h);
  if (!map) progresses.set(h, (map = new Map()));
  map.set(snapshot.thread_id, snapshot);
  h.emit({ type: 'thread.progress', seq: latest(h), payload: snapshot });
}
export function currentProgresses(h: WorkHandle): ThreadProgress[] {
  return [...(progresses.get(h)?.values() ?? [])];
}
export function emitAgentCursor(h: WorkHandle, payload: AgentCursorPayload) {
  const parsed = agentCursorSchema.safeParse(payload);
  if (!parsed.success) return;
  h.emit({ type: 'agent.cursor', seq: latest(h), payload: parsed.data });
}
