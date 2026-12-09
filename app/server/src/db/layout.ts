import { between, bounds, type Actor, type Item, type RequestOf } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { change, create, liveItem } from './item-writes.js';
import { editCanvas } from './history.js';
import { checkRevisions, updateFields } from './canvas.js';
import { copy, emptyRight } from './copies.js';
import { groupIsProtected, protectedReason, requireAvailable } from './protection.js';
import { authorize } from './permissions.js';
import { archiveStamp, getItem } from './records.js';
import { frame, groupGap, liveChildren } from './group-frames.js';

function liveGroup(h: WorkHandle, id: string) {
  const item = liveItem(h, id);
  if (item.kind !== 'group') fail(400, '需要一個群組');
  return item;
}
function selection(h: WorkHandle, ids: string[], revisions?: BatchMove) {
  const selected = new Set(ids);
  if (!ids.length || selected.size !== ids.length) fail(400, '請指定不同的物件');
  const items = ids.map((id) => getItem(h.db, h.id, id));
  if (revisions) checkRevisions(items, revisions, 'moveItems');
  for (const item of items) {
    if (item.archived_at) fail(409, '請先還原物件');
    let parent = item.parent_id;
    while (parent) {
      if (selected.has(parent)) fail(400, '請勿重複選擇群組與成員');
      parent = liveItem(h, parent).parent_id;
    }
  }
  return items;
}
type Move = { item_id: string; x: number; y: number; w?: number; h?: number };
type BatchMove = RequestOf<'moveItems'>['body']['items'];
function move(h: WorkHandle, actor: Actor, moves: Move[], revisions?: BatchMove) {
  editCanvas(h, actor, 'arrange', (s) => {
    const items = selection(
      h,
      moves.map((m) => m.item_id),
      revisions,
    );
    const result = items.map((item, index) => {
      const { x, y, w, h: height } = moves[index]!;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        [w, height].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))
      )
        fail(400, '位置或大小無效');
      return updateFields(s, item, {
        x,
        y,
        ...(w === undefined ? {} : { w }),
        ...(height === undefined ? {} : { h: height }),
      });
    });
    s.description = { kind: revisions ? 'move' : 'arrange', count: result.length, item: result[0]! };
  });
  return moves.map(({ item_id }) => getItem(h.db, h.id, item_id));
}
export function arrange(h: WorkHandle, actor: Actor, moves: Move[]) {
  return move(h, actor, moves);
}
export function moveItems(h: WorkHandle, actor: Actor, moves: BatchMove) {
  return move(h, actor, moves, moves);
}
export function arrangeGroup(h: WorkHandle, actor: Actor, id: string) {
  const group = liveGroup(h, id);
  const blocked = actor === 'user' ? !!protectedReason(h, actor, group, true) : groupIsProtected(h, group);
  if (blocked) fail(409, '組裡有鎖定的東西，不能排整齊');
  const items = liveChildren(h, id);
  if (!items.length) return [];
  const members = items.map((item) => ({ item, box: bounds(item) }));
  const origin = frame(items);
  // Rotation can leave members on the same row a few floating-point bits apart.
  const epsilon = 1e-9;
  members.sort((a, b) => {
    const dy = a.box.y - b.box.y;
    return Math.abs(dy) > epsilon ? dy : a.box.x - b.box.x;
  });
  const columns = Math.ceil(Math.sqrt(members.length));
  let { x, y } = origin;
  let rowHeight = 0;
  return arrange(
    h,
    actor,
    members.map(({ item, box }, index) => {
      if (index && index % columns === 0) {
        x = origin.x;
        y += rowHeight + groupGap;
        rowHeight = 0;
      }
      const target = {
        item_id: item.id,
        x: Math.abs(x - box.x) <= epsilon ? item.x : x + (item.x - box.x),
        y: Math.abs(y - box.y) <= epsilon ? item.y : y + (item.y - box.y),
      };
      x += box.w + groupGap;
      rowHeight = Math.max(rowHeight, box.h);
      return target;
    }),
  );
}
export function groupItems(h: WorkHandle, actor: Actor, ids: string[], title = '群組') {
  const id = editCanvas(h, actor, 'group', (s) => {
    const items = selection(h, ids);
    if (items.some((i) => i.kind === 'stroke')) fail(400, '標註必須保留在原圖上');
    const parent = items.every((i) => i.parent_id === items[0]!.parent_id) ? items[0]!.parent_id : null;
    const group = create(s, {
      kind: 'group',
      ...frame(items, groupGap),
      parent_id: parent,
      data_json: { name: title },
    });
    s.notify({ type: 'item.created', payload: group });
    for (const item of items) change(s, item, { parent_id: group.id });
    s.description = { kind: 'group', count: items.length, item: group };
    return group.id;
  });
  return getItem(h.db, h.id, id);
}
export function ungroup(h: WorkHandle, actor: Actor, id: string) {
  const members = editCanvas(h, actor, 'group', (s) => {
    const group = liveGroup(h, id);
    requireAvailable(h, actor, group, true);
    const result = liveChildren(h, group.id).map((item) => change(s, item, { parent_id: group.parent_id }));
    change(s, group, { archived_at: archiveStamp(h.db) });
    s.description = { kind: 'ungroup', item: group };
    return result;
  });
  return members.map((item) => getItem(h.db, h.id, item.id));
}
function insertionKey(rows: { z: string }[], position: number) {
  const low = rows[position - 1]?.z,
    high = rows[position]?.z;
  if (low && high && low >= high) return;
  const key = between(low, high);
  if ((!low || low < key) && (!high || key < high)) return key;
}
export function setLayer(
  h: WorkHandle,
  actor: Actor,
  id: string,
  options: { order?: 'front' | 'back' | 'up' | 'down'; hidden?: boolean },
) {
  return editCanvas(h, actor, 'order', (s) => {
    const item = liveItem(h, id);
    const { order, hidden } = options;
    if (!order && hidden === undefined) fail(400, '需要指定順序或顯示狀態');
    const rows = h.db
      .prepare('SELECT id,z FROM items WHERE parent_id IS ? AND archived_at IS NULL ORDER BY z,id')
      .all(item.parent_id) as { id: string; z: string }[];
    const index = rows.findIndex((r) => r.id === id);
    rows.splice(index, 1);
    const position =
      order === 'front'
        ? rows.length
        : order === 'back'
          ? 0
          : order === 'up'
            ? Math.min(index + 1, rows.length)
            : Math.max(index - 1, 0);
    let z = item.z;
    if (order && position !== index) {
      let key = insertionKey(rows, position);
      if (key === undefined) {
        // Only the selected item moves. Rekey its live siblings in their existing (z,id) order.
        for (const [i, row] of rows.entries()) {
          const fresh = `a${i.toString(36).padStart(10, '0')}`;
          if (row.z === fresh) continue;
          s.write(liveItem(h, row.id), { z: fresh });
          row.z = fresh;
        }
        key = insertionKey(rows, position) ?? fail(409, '物件順序衝突');
      }
      z = key;
    }
    const changes = { ...(order ? { z } : {}), ...(hidden !== undefined ? { hidden } : {}) };
    s.description = { kind: 'change', item, changes };
    return change(s, item, changes);
  });
}
function groupTree(h: WorkHandle, root: Item) {
  const result = [root];
  for (let i = 0; i < result.length; i++) {
    const parent = result[i]!;
    result.push(...liveChildren(h, parent.id).filter((item) => item.kind !== 'stroke' || item.owner !== 'user'));
  }
  return result;
}
export function duplicateItem(h: WorkHandle, actor: Actor, id: string, x?: number, y?: number) {
  const duplicateId = editCanvas(h, actor, 'duplicate', (s) => {
    const original = liveItem(h, id);
    if (original.kind === 'stroke' && original.owner === 'user') authorize(h, actor, 'copyUserStroke');
    const tree = original.kind === 'group' ? groupTree(h, original) : [original];
    const tiles = tree.filter((i) => i.kind !== 'stroke');
    const box = frame(tiles.length ? tiles : tree);
    const dy = (y ?? original.y) - original.y;
    const dx = x === undefined ? emptyRight(h, { ...box, y: box.y + dy }, box) - box.x : x - original.x;
    const copies = new Map<string, Item>();
    for (const item of tree) {
      const parent = item.parent_id && (copies.get(item.parent_id)?.id ?? item.parent_id);
      const duplicate = copy(s, item, item.x + dx, item.y + dy, parent, item.id === original.id);
      copies.set(item.id, duplicate);
    }
    if (original.kind === 'group') {
      // A note can point to a sibling or descendant that was copied after it.
      for (const note of copies.values()) {
        const target = note.data_json.target_item_id;
        if (note.kind !== 'note' || typeof target !== 'string') continue;
        const replacement = copies.get(target);
        if (replacement) change(s, note, { data_json: { ...note.data_json, target_item_id: replacement.id } });
      }
    }
    s.description = { kind: 'duplicate', item: original };
    return copies.get(id)!.id;
  });
  return getItem(h.db, h.id, duplicateId);
}
