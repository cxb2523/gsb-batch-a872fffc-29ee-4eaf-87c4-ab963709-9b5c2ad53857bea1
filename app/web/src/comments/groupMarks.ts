import { bounds } from '@sakkan/shared';
import { isShown, titleOf, type Tile } from '../canvas/geometry';
import { byUpperLeft, itemTree } from '../canvas/groupGeometry';
import type { Mark } from './model';

export function groupMarks(g: Tile, items: Tile[]): Mark[] {
  const tree = itemTree(items);
  if (!isShown(g, tree.index)) return [];
  const group = { id: g.id, name: titleOf(g) };
  return tree
    .descendants(g, (t) => t.kind === 'group' && !t.hidden)
    .filter((t) => t.kind !== 'group' && t.kind !== 'stroke' && !t.hidden)
    .map((t) => ({ t, box: bounds(t) }))
    .sort((a, b) => byUpperLeft(a, b) || a.t.id.localeCompare(b.t.id))
    .map(({ t, box }) => ({ kind: 'element', item_id: t.id, world_rect_json: box, group }));
}
export function markTags(marks: Mark[]) {
  const tags: { mark: Mark; from: number; to: number; label?: string }[] = [];
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i],
      group = mark.group;
    const from = i + 1;
    if (group) {
      while (marks[i + 1]?.group?.id === group.id) i++;
      const to = i + 1;
      tags.push({ mark, from, to, label: `#${from}${to > from ? `–#${to}` : ''} ${group.name}` });
    } else tags.push({ mark, from, to: from });
  }
  return tags;
}
