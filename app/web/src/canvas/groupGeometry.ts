import { bounds, intersection } from '@sakkan/shared';
import type { Rect } from '../comments/model';
import { isShown, type Point, type Tile } from './geometry';

type TreeRow = Pick<Tile, 'id' | 'parent_id' | 'kind'>;
export function itemTree<T extends TreeRow>(items: readonly T[]) {
  const index = new Map(items.map((t) => [t.id, t]));
  const children = new Map<string, T[]>();
  for (const t of items) {
    if (!t.parent_id) continue;
    const rows = children.get(t.parent_id) ?? [];
    rows.push(t);
    children.set(t.parent_id, rows);
  }
  function* ancestors(t: T) {
    const seen = new Set([t.id]);
    let parent = t.parent_id;
    while (parent && !seen.has(parent)) {
      const row = index.get(parent);
      if (!row) break;
      seen.add(parent);
      yield row;
      parent = row.parent_id;
    }
  }
  function descendants(t: T, follow = (_: T) => true) {
    const seen = new Set([t.id]);
    const result: T[] = [];
    const visit = (id: string) => {
      for (const child of children.get(id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        result.push(child);
        if (follow(child)) visit(child.id);
      }
    };
    visit(t.id);
    return result;
  }
  return { index, children, ancestors, descendants };
}
export function selectionRoots(items: Tile[], ids: readonly string[]) {
  const tree = itemTree(items),
    selected = new Set(ids);
  return ids.flatMap((id) => {
    const t = tree.index.get(id);
    return t && !Array.from(tree.ancestors(t)).some((p) => selected.has(p.id)) ? [t] : [];
  });
}
export function enclosedItems(area: Rect, tiles: Tile[], items: Tile[]) {
  return selectionRoots(
    items,
    tiles.filter((t) => intersection(t, area)?.whole).map((t) => t.id),
  ).map((t) => t.id);
}
export function outerFrame<T extends Parameters<typeof bounds>[0]>(items: readonly T[], padding = 0): Rect | null {
  if (!items.length) return null;
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const t of items) {
    const r = bounds(t);
    x = Math.min(x, r.x);
    y = Math.min(y, r.y);
    right = Math.max(right, r.x + r.w);
    bottom = Math.max(bottom, r.y + r.h);
  }
  return { x: x - padding, y: y - padding, w: right - x + 2 * padding, h: bottom - y + 2 * padding };
}
export const byUpperLeft = (a: { box: Rect }, b: { box: Rect }) => a.box.y - b.box.y || a.box.x - b.box.x;

export function dropTarget(t: Tile, at: Point, items: Tile[], tree = itemTree(items)) {
  const { x, y, w, h } = bounds({ ...t, ...at });
  const cx = x + w / 2,
    cy = y + h / 2;
  const eligible = items.filter(
    (g) =>
      g.kind === 'group' &&
      g.id !== t.id &&
      cx >= g.x &&
      cx <= g.x + g.w &&
      cy >= g.y &&
      cy <= g.y + g.h &&
      isShown(g, tree.index) &&
      !Array.from(tree.ancestors(g)).some((p) => p.id === t.id),
  );
  // While inside the current group, its enclosing frames do not count as a new target.
  const current = eligible.find((g) => g.id === t.parent_id);
  const enclosing = new Set(current ? Array.from(tree.ancestors(current), (p) => p.id) : []);
  return eligible.filter((g) => !enclosing.has(g.id)).sort((a, b) => a.w * a.h - b.w * b.h)[0]?.id ?? null;
}
