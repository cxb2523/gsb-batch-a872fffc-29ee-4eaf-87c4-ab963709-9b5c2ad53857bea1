import { bounds, type Item } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { archiveStamp, getItem } from './records.js';

export const groupGap = 24;
const geometry = ['x', 'y', 'w', 'h', 'rotation'] as const;
type Frame = Pick<Item, (typeof geometry)[number]>;

export function liveChildren(h: WorkHandle, id: string) {
  return h.db
    .prepare('SELECT id FROM items WHERE parent_id=? AND archived_at IS NULL ORDER BY z,id')
    .all(id)
    .map((row) => getItem(h.db, h.id, String(row.id)));
}

export function frame(items: Item[], padding = 0): Frame {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const item of items) {
    const { x, y, w, h } = bounds(item);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + w);
    bottom = Math.max(bottom, y + h);
  }
  return {
    x: left - padding,
    y: top - padding,
    w: right - left + 2 * padding,
    h: bottom - top + 2 * padding,
    rotation: 0,
  };
}

export class GroupFrames {
  private readonly pending = new Map<string, boolean>();
  constructor(private readonly h: WorkHandle) {}

  private touch(id: string, lost = false) {
    this.pending.set(id, lost || !!this.pending.get(id));
  }

  note(before: Item | undefined, after: Item) {
    // Strokes are relative to their media rather than independent canvas tiles.
    if (after.kind === 'stroke') return;
    const was = before && !before.archived_at ? before.parent_id : null;
    const is = after.archived_at ? null : after.parent_id;
    const reshaped = !!before && geometry.some((key) => before[key] !== after[key]);
    if (was && was !== is) this.touch(was, true);
    if (is && (was !== is || reshaped)) this.touch(is);
    if (after.kind === 'group' && !after.archived_at && (reshaped || was !== is || before?.archived_at))
      this.touch(after.id);
  }

  refresh(writeFrame: (item: Item, changes: Frame) => void, archiveEmpty?: (item: Item, stamp: string) => void) {
    const ancestors = new Map<string, Item>();
    const depth = (id: string): number => {
      const seen = new Set<string>();
      let next: string | null = id;
      while (next && !seen.has(next)) {
        seen.add(next);
        let item = ancestors.get(next);
        if (!item) {
          item = getItem(this.h.db, this.h.id, next);
          ancestors.set(next, item);
        }
        if (item.kind !== 'group') break;
        if (!this.pending.has(next)) this.touch(next);
        next = item.parent_id;
      }
      return seen.size;
    };
    // A child's final frame (or its removal) must be reflected before measuring its parent.
    const ordered = new Map<string, number>();
    for (const id of this.pending.keys()) ordered.set(id, depth(id));
    for (const [id] of [...ordered].sort((a, b) => b[1] - a[1])) {
      const group = ancestors.get(id)!;
      if (group.kind !== 'group' || group.archived_at) continue;
      const items = liveChildren(this.h, id);
      if (!items.length) {
        if (archiveEmpty && this.pending.get(id)) {
          // Still inside the edit transaction: reject the last removal, including a nested cascade.
          if (group.locked) fail(423, '群組已鎖定，請先解鎖');
          archiveEmpty(group, archiveStamp(this.h.db));
          if (group.parent_id) this.touch(group.parent_id, true);
        }
      } else {
        const box = frame(items, groupGap);
        if (geometry.some((key) => group[key] !== box[key])) writeFrame(group, box);
      }
    }
    this.pending.clear();
  }
}
