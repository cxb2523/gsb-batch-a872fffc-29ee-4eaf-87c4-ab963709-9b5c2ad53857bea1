import {
  rest,
  titleOf,
  type Actor,
  type CanvasEvent,
  type Endpoint,
  type HistoryStep,
  type Item,
} from '@sakkan/shared';
import { ApiError } from './apiError';
import { uid } from './fixtures';
type Extra = { item: string; apply: (redo: boolean) => void };
type Entry = { row: HistoryStep; before: Item[]; after: Item[]; extra?: Extra };
export class MockHistory {
  private entries = new Map<string, Entry[]>();
  constructor(
    private items: Map<string, Item>,
    private emit: (id: string, e: CanvasEvent) => void,
    private name: (actor: Actor) => string,
  ) {}
  record(id: string, actor: Actor, summary: string, before: Item[], after: Item[], extra?: Extra) {
    const changed = new Set([...before, ...after].map((t) => t.id));
    const previous = new Map(before.map((t) => [t.id, JSON.stringify(t)]));
    for (const t of after) if (JSON.stringify(t) === previous.get(t.id)) changed.delete(t.id);
    if (!changed.size && !extra) return;
    const row = {
      id: uid(),
      actor,
      summary,
      item_ids: [...new Set([...changed, ...(extra ? [extra.item] : [])])],
      created_at: new Date().toISOString(),
      applied: true,
    };
    const entry = {
      row,
      extra,
      before: structuredClone(before.filter((t) => changed.has(t.id))),
      after: structuredClone(after.filter((t) => changed.has(t.id))),
    };
    const entries = (this.entries.get(id) ?? []).filter(
      (e) => actor !== 'user' || e.row.actor !== 'user' || e.row.applied,
    );
    this.entries.set(id, [entry, ...entries]);
    this.emit(id, { type: 'history.updated', seq: 0, payload: row });
  }
  dispatch(key: Endpoint, input: unknown, id: string, seq: () => number) {
    const entries = this.entries.get(id) ?? [];
    if (key === 'listHistory') {
      const q = rest.listHistory.request.parse(input).query;
      return entries
        .filter((e) => !q?.before || e.row.id < q.before)
        .slice(0, q?.limit ?? 50)
        .map((e) => e.row);
    }
    if (key !== 'revert' && key !== 'reapply' && key !== 'undo' && key !== 'redo') return;
    const apply = key === 'reapply' || key === 'redo';
    const entry =
      key === 'undo' || key === 'redo'
        ? (apply ? [...entries].reverse() : entries).find((e) => e.row.actor === 'user' && e.row.applied !== apply)
        : entries.find((e) => e.row.id === rest[key].request.parse(input).params.history_id);
    if (!entry || entry.row.applied === apply) return { applied: false, seq: seq() };
    const conflict = entries.find(
      (e) => e.row.id > entry.row.id && e.row.applied && e.row.item_ids.some((i) => entry.row.item_ids.includes(i)),
    );
    if (conflict) {
      const t = this.items.get(conflict.row.item_ids.find((i) => entry.row.item_ids.includes(i))!);
      throw new ApiError(
        `這一步之後 ${this.name(conflict.row.actor)} 改過「${t ? titleOf(t) : '物件'}」，請先復原那一步`,
        409,
        conflict.row.id,
      );
    }
    entry.extra?.apply(apply);
    for (const t of [...entry.before, ...entry.after]) this.items.delete(t.id);
    for (const t of apply ? entry.after : entry.before) this.items.set(t.id, structuredClone(t));
    entry.row.applied = apply;
    this.emit(id, { type: 'history.updated', seq: 0, payload: entry.row });
    this.emit(id, { type: 'snapshot.reset', seq: 0, payload: {} });
    return { applied: true, seq: seq() };
  }
}
