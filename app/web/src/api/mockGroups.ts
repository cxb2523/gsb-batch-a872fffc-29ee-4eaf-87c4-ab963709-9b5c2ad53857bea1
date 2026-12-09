import { between, bounds, rest, titleOf, type Endpoint, type Item } from '@sakkan/shared';
import { byZ } from '../canvas/geometry';
import { byUpperLeft, itemTree, outerFrame } from '../canvas/groupGeometry';
import { ApiError } from './apiError';
import { item } from './fixtures';

const gap = 24;
const stamp = () => new Date().toISOString();
const frame = (rows: Item[]) => ({ ...outerFrame(rows, gap)!, rotation: 0 });
const change = (t: Item, update: Partial<Item>) => Object.assign(t, update, { rev: t.rev + 1, updated_at: stamp() });
export const liveItems = (rows: Item[]) => rows.filter((t) => !t.archived_at);

export function moveMockItem(
  t: Item,
  position: Partial<Pick<Item, 'x' | 'y'>>,
  tree: ReturnType<typeof itemTree<Item>>,
) {
  const dx = (position.x ?? t.x) - t.x,
    dy = (position.y ?? t.y) - t.y;
  const moves =
    t.kind === 'group' && (dx || dy)
      ? tree.descendants(t, (r) => r.kind !== 'stroke').filter((r) => r.kind !== 'stroke')
      : [];
  if ([t, ...moves].some((r) => r.locked)) throw new ApiError('物件已鎖定，請先解鎖', 423);
  change(t, position);
  for (const row of moves) change(row, { x: row.x + dx, y: row.y + dy });
}
export function refreshMockFrames(before: Item[], rows: Item[]) {
  const old = itemTree(liveItems(before));
  const tree = itemTree(liveItems(rows));
  const geometry = ['x', 'y', 'w', 'h', 'rotation'] as const;
  const dirty = new Set<string>();
  for (const row of rows) {
    if (row.kind === 'stroke') continue;
    const prev = old.index.get(row.id);
    const was = prev?.parent_id,
      now = row.archived_at ? null : row.parent_id;
    if (was && was !== now) dirty.add(was);
    if (now && (now !== was || !prev || geometry.some((k) => row[k] !== prev[k]))) dirty.add(now);
  }
  for (const id of dirty) {
    const t = tree.index.get(id);
    if (t) for (const a of tree.ancestors(t)) dirty.add(a.id);
  }
  const depth = (t: Item) => Array.from(tree.ancestors(t)).length;
  const groups = [...dirty]
    .flatMap((id) => {
      const t = tree.index.get(id);
      return t?.kind === 'group' ? [t] : [];
    })
    .sort((a, b) => depth(b) - depth(a));
  for (const g of groups) {
    const members = liveItems(tree.children.get(g.id) ?? []);
    if (members.length) {
      const next = frame(members);
      if (geometry.some((k) => next[k] !== g[k])) change(g, next);
    } else change(g, { archived_at: stamp() });
  }
}
export function patchMockGroupFields(
  t: Item,
  body: ReturnType<typeof rest.patchItem.request.parse>['body'],
  rows: Item[],
) {
  const { rev, title, x, y, ...fields } = body;
  if (t.rev !== rev) throw new ApiError('資料已變更，請重新操作', 409);
  if (t.kind === 'group' && (body.w !== undefined || body.h !== undefined || body.rotation !== undefined))
    throw new ApiError('群組的大小和角度由組員決定', 400);
  if (t.locked && Object.keys(body).some((key) => key !== 'rev' && !(key === 'locked' && body.locked === false)))
    throw new ApiError('物件已鎖定，請先解鎖', 423);
  const tree = itemTree(liveItems(rows));
  if (fields.parent_id) {
    const g = tree.index.get(fields.parent_id);
    if (g?.kind !== 'group' || g.id === t.id || Array.from(tree.ancestors(g)).some((p) => p.id === t.id))
      throw new ApiError('無法加入此群組', 400);
    if (g.locked) throw new ApiError('物件已鎖定，請先解鎖', 423);
  }
  if (x !== undefined || y !== undefined)
    moveMockItem(t, { ...(x !== undefined && { x }), ...(y !== undefined && { y }) }, tree);
  const update = { ...fields, ...(title && { data_json: { ...t.data_json, ...fields.data_json, name: title } }) };
  if (Object.keys(update).length) {
    if (x !== undefined || y !== undefined) Object.assign(t, update);
    else change(t, update);
  }
  return t;
}
export function mockGroupMutation(key: Endpoint, input: unknown, id: string, all: Map<string, Item>) {
  if (
    key !== 'createGroup' &&
    key !== 'ungroup' &&
    key !== 'arrangeGroup' &&
    key !== 'moveItems' &&
    key !== 'archiveItems'
  )
    return;
  const rows = [...all.values()].filter((t) => t.work_id === id);
  const tree = itemTree(liveItems(rows));
  const read = (id: string) => {
    const t = tree.index.get(id);
    if (!t) throw new ApiError('物件已刪除', 409);
    return t;
  };
  function available(wanted: Item[]) {
    if (wanted.some((t) => t.locked)) throw new ApiError('物件已鎖定，請先解鎖', 423);
  }
  if (key === 'createGroup') {
    const { body } = rest.createGroup.request.parse(input);
    const members = body.item_ids.map(read),
      ids = new Set(body.item_ids);
    if (members.some((t) => t.kind === 'stroke' || Array.from(tree.ancestors(t)).some((p) => ids.has(p.id))))
      throw new ApiError('請選擇不同的物件', 400);
    const parent = members[0].parent_id;
    const top = rows.reduce((z, t) => (!t.archived_at && t.z > z ? t.z : z), '');
    const g = Object.assign(item(id, between(top)), frame(members), {
      kind: 'group' as const,
      parent_id: members.every((t) => t.parent_id === parent) ? parent : null,
      data_json: { name: body.title ?? '群組' },
    });
    all.set(g.id, g);
    for (const t of members) change(t, { parent_id: g.id });
    return { value: g, text: `把 ${members.length} 個物件組成「${titleOf(g)}」` };
  }
  if (key === 'moveItems' || key === 'archiveItems') {
    const batch =
      key === 'moveItems'
        ? rest.moveItems.request.parse(input).body.items
        : rest.archiveItems.request.parse(input).body.items;
    const selected = batch.map(({ item_id }) => rows.find((t) => t.id === item_id)!);
    if (selected.some((t) => !t)) throw new ApiError('找不到物件', 404);
    const latest = selected.filter((t, i) => t.rev !== batch[i].rev);
    if (latest.length) throw new ApiError('資料已變更，請重新操作', 409, undefined, latest);
    selected.forEach((t) => read(t.id));
    const ids = new Set(selected.map((t) => t.id));
    const roots = selected.filter((t) => !Array.from(tree.ancestors(t)).some((p) => ids.has(p.id)));
    available(roots.flatMap((t) => [t, ...tree.descendants(t)]));
    if (key === 'archiveItems') {
      const archived_at = stamp();
      roots.flatMap((t) => [t, ...tree.descendants(t)]).forEach((t) => change(t, { archived_at }));
    } else {
      if (roots.length !== selected.length) throw new ApiError('請勿重複選擇群組與成員', 400);
      const moves = rest.moveItems.request.parse(input).body.items;
      for (const { item_id, x, y } of moves) moveMockItem(read(item_id), { x, y }, tree);
    }
    return { value: selected, text: `${key === 'moveItems' ? '移動' : '刪除'}了 ${selected.length} 個物件` };
  }
  const g = read(rest[key].request.parse(input).params.group_id);
  if (g.kind !== 'group') throw new ApiError('需要一個群組', 400);
  const members = tree.children.get(g.id) ?? [];
  const family = [g, ...tree.descendants(g)];
  if (key === 'ungroup') {
    available(family);
    members.forEach((t) => change(t, { parent_id: g.parent_id }));
    change(g, { archived_at: stamp() });
    return { value: members, text: `解散了「${titleOf(g)}」` };
  }
  if (family.some((t) => t.locked)) throw new ApiError('組裡有鎖定的東西，不能排整齊', 409);
  const origin = outerFrame(members);
  if (!origin) return { value: members, text: `排整齊了「${titleOf(g)}」` };
  const epsilon = 1e-9;
  const ordered = [...members]
    .sort(byZ)
    .map((t) => ({ t, box: bounds(t) }))
    .sort((a, b) => (Math.abs(a.box.y - b.box.y) <= epsilon ? a.box.x - b.box.x : byUpperLeft(a, b)));
  const columns = Math.ceil(Math.sqrt(members.length));
  let { x, y } = origin;
  let height = 0;
  ordered.forEach(({ t, box }, index) => {
    if (index && index % columns === 0) {
      x = origin.x;
      y += height + gap;
      height = 0;
    }
    moveMockItem(
      t,
      {
        x: Math.abs(x - box.x) <= epsilon ? t.x : x + (t.x - box.x),
        y: Math.abs(y - box.y) <= epsilon ? t.y : y + (t.y - box.y),
      },
      tree,
    );
    x += box.w + gap;
    height = Math.max(height, box.h);
  });
  return { value: members, text: `排整齊了「${titleOf(g)}」` };
}
