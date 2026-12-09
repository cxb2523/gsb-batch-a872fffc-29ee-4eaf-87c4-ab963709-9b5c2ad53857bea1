import { ulid } from 'ulid';
import {
  rest,
  itemSchema,
  historyStepSchema,
  titleOf,
  type Actor,
  type Item,
  type HistoryStep,
  type RequestOf,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { directPath, fail } from '../works/paths.js';
import { getSettings } from '../works/settings.js';
import { settingsName } from '../works/storage-migration.js';
import { mutation, latest, type Notify } from './events.js';
import { getItem, insert, now, update } from './records.js';
import { authorize, type Action } from './permissions.js';

import { applyLayer, type LayerChanges } from './layer-records.js';
import { itemMediaKind } from '../blobs/media.js';
import { threadSummaries } from './discussion.js';
import { moveThreadAnchors } from './thread-anchors.js';
import { GroupFrames } from './group-frames.js';
export type Changes = Omit<RequestOf<'patchItem'>['body'], 'rev' | 'title'> & Pick<Partial<Item>, 'archived_at'>;
type RecordedChanges = Changes & Pick<Partial<Item>, 'kind'>;
type ItemOperation = { id: string; changes: RecordedChanges; emptiedGroup?: true };
type Operation = ItemOperation | { id: string; layer: string; changes: LayerChanges };
type Description = {
  kind:
    | 'place'
    | 'duplicate'
    | 'archive'
    | 'restore'
    | 'group'
    | 'ungroup'
    | 'note'
    | 'mark'
    | 'arrange'
    | 'move'
    | 'change'
    | 'compose'
    | 'layerAdd'
    | 'layerEdit'
    | 'layerDelete'
    | 'version';
  item: Item;
  count?: number;
  version?: number;
  changes?: Changes;
};
function summarize({ kind, item, count, version, changes }: Description) {
  const name = `「${titleOf(item)}」`;
  switch (kind) {
    case 'compose':
      return `合成了${name} v${version}`;
    case 'layerAdd':
      return `給${name}加了圖層`;
    case 'layerEdit':
      return `修改了${name}的圖層`;
    case 'layerDelete':
      return `刪除了${name}的圖層`;
    case 'place':
      return `放了${name}`;
    case 'duplicate':
      return `複製了${name}`;
    case 'version':
      return `給${name}加了 v${version}`;
    case 'archive':
      return count === undefined ? `封存了${name}` : `封存了 ${count} 個物件`;
    case 'restore':
      return `還原了${name}`;
    case 'group':
      return `把 ${count} 個物件組成${name}`;
    case 'ungroup':
      return `解散了${name}`;
    case 'note':
      return `加入備註${name}`;
    case 'mark':
      return `在${name}加了標記`;
    case 'arrange':
      return `排列了 ${count} 個物件`;
    case 'move':
      return `移動了 ${count} 個物件`;
    case 'change': {
      if (changes?.locked !== undefined) return `${changes.locked ? '鎖定' : '解鎖'}了${name}`;
      if (changes?.hidden !== undefined) return `${changes.hidden ? '隱藏' : '顯示'}了${name}`;
      if (changes?.w !== undefined || changes?.h !== undefined) return `調整了${name}的大小`;
      if (changes?.x !== undefined || changes?.y !== undefined) return `移動了${name}`;
      if (changes?.z !== undefined) return `調整了${name}的順序`;
      if (changes?.current_version_id !== undefined) return `切換了${name}的版本`;
      return `修改了${name}`;
    }
  }
}
export function apply(
  h: WorkHandle,
  item: Item,
  changes: RecordedChanges & Pick<Partial<Item>, 'new_by' | 'new_at'>,
  notify: Notify,
  frames?: GroupFrames,
) {
  const selected = changes.current_version_id
    ? h.db.prepare('SELECT mime,media_json FROM versions WHERE id=?').get(changes.current_version_id)
    : undefined;
  const kind = selected ? itemMediaKind(String(selected.mime)) : undefined;
  update(h.db, 'items', item.id, { ...changes, ...(kind ? { kind } : {}), updated_at: now(), rev: item.rev + 1 });
  const result = getItem(h.db, h.id, item.id);
  notify({
    type: changes.archived_at === undefined ? 'item.updated' : changes.archived_at ? 'item.archived' : 'item.restored',
    payload: result,
  });
  moveThreadAnchors(h, item, result, (id) => notify({ type: 'thread.updated', payload: threadSummaries(h, id)[0] }));
  frames?.note(item, result);
  return result;
}
export class Step {
  readonly forward: Operation[] = [];
  readonly inverse: Operation[] = [];
  readonly ids = new Set<string>();
  readonly frames: GroupFrames;
  description?: Description;
  constructor(
    readonly h: WorkHandle,
    readonly actor: Actor,
    readonly notify: Notify,
    readonly action: Action,
  ) {
    this.frames = new GroupFrames(h);
  }
  write(item: Item, changes: Changes, unrecorded: Pick<Partial<Item>, 'new_by' | 'new_at'> = {}) {
    const result = apply(this.h, item, { ...changes, ...unrecorded }, this.notify, this.frames);
    const after = changes.current_version_id === undefined ? changes : { ...changes, kind: result.kind };
    this.record(item.id, after, this.inverseOf(item, after));
    return result;
  }
  private inverseOf(item: Item, changes: RecordedChanges): RecordedChanges {
    return Object.fromEntries(Object.keys(changes).map((key) => [key, item[key as keyof RecordedChanges]]));
  }
  record(id: string, after: RecordedChanges, before: RecordedChanges, emptiedGroup?: true) {
    this.ids.add(id);
    this.forward.push({ id, changes: after, emptiedGroup });
    this.inverse.unshift({ id, changes: before });
  }
  recordLayer(id: string, layer: string, after: LayerChanges, before: LayerChanges) {
    this.ids.add(id);
    this.forward.push({ id, layer, changes: after });
    this.inverse.unshift({ id, layer, changes: before });
  }
  finish() {
    this.frames.refresh(
      (item, changes) => {
        this.record(item.id, changes, this.inverseOf(item, changes));
        apply(this.h, item, changes, this.notify);
      },
      (item, stamp) => {
        const changes = { archived_at: stamp };
        this.record(item.id, changes, { archived_at: item.archived_at }, true);
        apply(this.h, item, changes, this.notify);
      },
    );
    if (!this.description || !this.forward.length) throw new Error('畫布操作缺少歷史');
    const { db } = this.h;
    if (this.actor === 'user') db.prepare("DELETE FROM history WHERE applied=0 AND actor='user'").run();
    const step: HistoryStep = {
      id: ulid(),
      actor: this.actor,
      summary: summarize(this.description),
      item_ids: [...this.ids],
      created_at: now(),
      applied: true,
    };
    const { item_ids, ...fields } = step;
    insert(db, 'history', {
      ...fields,
      item_ids_json: item_ids,
      forward_json: this.forward,
      inverse_json: this.inverse,
    });
    this.notify({ type: 'history.updated', payload: step });
  }
}
export function editCanvas<T>(h: WorkHandle, actor: Actor, action: Action, run: (s: Step) => T) {
  authorize(h, actor, action);
  return mutation(h, (notify) => {
    const step = new Step(h, actor, notify, action);
    const result = run(step);
    step.finish();
    return result;
  });
}
function toStep(row: Record<string, unknown>) {
  const { id, actor, created_at, summary, applied, item_ids_json } = row;
  return historyStepSchema.parse({
    id,
    actor,
    created_at,
    summary,
    applied: !!applied,
    item_ids: JSON.parse(String(item_ids_json)),
  });
}
export function listHistory(h: WorkHandle, before?: string, limit = 50) {
  return h.db
    .prepare(
      `SELECT id,actor,created_at,summary,applied,item_ids_json FROM history ${before ? 'WHERE rowid<(SELECT rowid FROM history WHERE id=?)' : ''} ORDER BY rowid DESC LIMIT ?`,
    )
    .all(...(before ? [before] : []), limit)
    .map(toStep);
}
function checkConflict(h: WorkHandle, step: HistoryStep) {
  const later = h.db
    .prepare(
      `SELECT h.id,actor,j.value item FROM history h,json_each(h.item_ids_json) j WHERE h.rowid>(SELECT rowid FROM history WHERE id=?) AND applied=1 AND j.value IN (SELECT value FROM json_each(?)) ORDER BY h.rowid DESC LIMIT 1`,
    )
    .get(step.id, JSON.stringify(step.item_ids));
  if (!later) return;
  const [prefix, id, ...name] = String(later.actor).split(':');
  const agent =
    prefix === 'user'
      ? getSettings(directPath(h.root, settingsName)).user_name
      : String(h.db.prepare('SELECT name FROM agents WHERE id=?').get(id!)?.name ?? 'agent');
  const who = name.length ? `${agent}（${name.join(':')}）` : agent;
  const reason = `這一步之後 ${who} 改過「${titleOf(getItem(h.db, h.id, String(later.item)))}」，請先復原那一步`;
  throw Object.assign(new Error(reason), {
    statusCode: 409,
    publicBody: rest.revert.errors[409].parse({ reason, conflict_id: later.id }),
  });
}
// Evaluate the whole step: restoring a parent and its child together is valid in either operation order.
function checkReapplyParents(h: WorkHandle, ops: Operation[]) {
  const projected = new Map<string, Item>();
  const owners = new Set<string>();
  const read = (id: string) => projected.get(id) ?? getItem(h.db, h.id, id);
  for (const op of ops) {
    if ('layer' in op) {
      if (!op.changes.archived_at) owners.add(op.id);
      continue;
    }
    if (op.changes.archived_at !== undefined || op.changes.parent_id !== undefined)
      projected.set(op.id, { ...read(op.id), ...op.changes });
  }
  const needParent = (parent: Item) => fail(409, `上層物件「${titleOf(parent)}」已封存，請先還原上層物件`);
  for (const id of owners) {
    const owner = read(id);
    if (owner.archived_at) needParent(owner);
  }
  for (const item of projected.values()) {
    if (!item.archived_at && item.parent_id) {
      const parent = read(item.parent_id);
      if (parent.archived_at) needParent(parent);
    } else if (item.archived_at) {
      const children = h.db.prepare('SELECT id FROM items WHERE parent_id=? AND archived_at IS NULL').all(item.id);
      if (
        children.some(({ id }) => {
          const child = projected.get(String(id));
          return !child || (!child.archived_at && child.parent_id === item.id);
        })
      )
        fail(409, `「${titleOf(item)}」還有未封存的子物件，請先處理子物件`);
    }
  }
}
function applyOperation(h: WorkHandle, op: Operation, notify: Notify, frames: GroupFrames) {
  if ('layer' in op) {
    applyLayer(h, op.layer, op.changes, notify);
    return;
  }
  const item = getItem(h.db, h.id, op.id);
  if ('archived_at' in op.changes) {
    apply(h, item, { archived_at: itemSchema.shape.archived_at.parse(op.changes.archived_at) }, notify, frames);
    return;
  }
  // kind belongs to internal version history, not the public PATCH contract.
  const { kind, ...patch } = op.changes;
  const { body } = rest.patchItem.request.parse({
    params: { id: h.id, item_id: item.id },
    body: { ...patch, rev: item.rev },
  });
  const { rev, title, ...changes } = body;
  apply(
    h,
    item,
    { ...changes, ...(kind !== undefined && { kind: itemSchema.shape.kind.parse(kind) }) },
    notify,
    frames,
  );
}
export function wasEmptied(h: WorkHandle, item: Item) {
  if (item.kind !== 'group' || !item.archived_at) return false;
  return !!h.db
    .prepare(
      `
    SELECT 1 FROM history h,json_each(CASE WHEN json_type(h.forward_json)='array' THEN h.forward_json ELSE '[]' END) op
    WHERE h.applied=1 AND op.value->>'id'=? AND op.value->>'emptiedGroup'=1 AND op.value->'changes'->>'archived_at'=?
    LIMIT 1
  `,
    )
    .get(item.id, item.archived_at);
}
export function undoRedo(h: WorkHandle, actor: Actor, undo: boolean, id?: string) {
  authorize(h, actor, 'history');
  return mutation(h, (notify) => {
    const row = id
      ? h.db.prepare('SELECT * FROM history WHERE id=?').get(id)
      : h.db
          .prepare(
            `SELECT * FROM history WHERE applied=? AND actor='user' ORDER BY rowid ${undo ? 'DESC' : 'ASC'} LIMIT 1`,
          )
          .get(Number(undo));
    if (!row) {
      if (id) fail(404, '找不到歷史步驟');
      return { applied: false, seq: latest(h) };
    }
    const step = toStep(row);
    if (step.applied !== undo) fail(409, undo ? '這一步已經復原' : '這一步已經套用');
    checkConflict(h, step);
    const stored: Operation | Operation[] = JSON.parse(String(row[undo ? 'inverse_json' : 'forward_json']));
    const ops = Array.isArray(stored) ? stored : [stored];
    if (!undo) checkReapplyParents(h, ops);
    const frames = new GroupFrames(h);
    for (const op of ops) applyOperation(h, op, notify, frames);
    // Current history already records empty-group archival. Never add an unrecorded archive during replay.
    frames.refresh((item, changes) => apply(h, item, changes, notify));
    update(h.db, 'history', step.id, { applied: !undo });
    notify({ type: 'history.updated', payload: { ...step, applied: !undo } });
    return { applied: true, seq: latest(h) };
  });
}
