import { itemToWorld, worldToItem, type Item, type Thread } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { update } from './records.js';

type WorldAnchor = Pick<Thread, 'anchor_x' | 'anchor_y'>;
export function itemAnchor(h: WorkHandle, point: WorldAnchor, id: string | null | undefined) {
  if (!id) return null;
  const row = h.db.prepare('SELECT x,y,w,h,rotation FROM items WHERE id=?').get(id);
  if (!row) return null;
  const { x, y, w, h: height, rotation } = row;
  const relative = worldToItem(
    { x: Number(x), y: Number(y), w: Number(w), h: Number(height), rotation: Number(rotation) },
    { x: point.anchor_x, y: point.anchor_y },
  );
  return relative ? { anchor_item_id: id, anchor_u: relative.u, anchor_v: relative.v } : null;
}

export function moveThreadAnchors(h: WorkHandle, before: Item, after: Item, moved: (id: string) => void) {
  if (
    after.archived_at ||
    (before.x === after.x &&
      before.y === after.y &&
      before.w === after.w &&
      before.h === after.h &&
      before.rotation === after.rotation)
  )
    return;
  const anchors = h.db.prepare('SELECT id,anchor_u,anchor_v FROM threads WHERE anchor_item_id=?').all(after.id);
  for (const { id, anchor_u, anchor_v } of anchors) {
    const { x, y } = itemToWorld(after, { u: Number(anchor_u), v: Number(anchor_v) });
    update(h.db, 'threads', String(id), { anchor_x: x, anchor_y: y });
    moved(String(id));
  }
}
