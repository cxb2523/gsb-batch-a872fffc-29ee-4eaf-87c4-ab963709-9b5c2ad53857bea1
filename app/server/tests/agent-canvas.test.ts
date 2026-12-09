import { expect, vi } from 'vitest';
import { AGENT_COLORS } from '@sakkan/shared';
import { test, type TestEnv } from './fixture.js';
import { scene, versionFields } from './agent-fixture.js';
import { uploadImage } from './discussion-fixture.js';
import { addVersion, archiveItem, patchItem, placeItem } from '../src/db/canvas.js';
import { groupItems, arrange, ungroup, duplicateItem, setLayer } from '../src/db/layout.js';
import { addMarks, addNote } from '../src/db/annotations.js';
import { getItem, versions } from '../src/db/records.js';
import { presenceConnection, operating } from '../src/db/runtime.js';
import { fileRecord } from '../src/blobs/store.js';
import { latest, replay } from '../src/db/events.js';

const mark = { tool: 'arrow', points: [0, 0, 1, 1] } as const;
const stroke = () => ({ ...mark, points: [...mark.points], width: 5, color: '#555' });
const protections = ['locked', 'operating'] as const;
async function protect(f: TestEnv, id: string, item: { id: string; rev: number }, how: (typeof protections)[number]) {
  if (how === 'locked') await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, locked: true });
  else await f.success('putPresence', { id }, { item_ids: [item.id] });
}
test('view annotates but cannot move; edit places images but cannot archive; full archives but cannot lock', async ({
  f,
}) => {
  const { id, h, sub, permission } = await scene(f);
  const { item, version } = await uploadImage(f, id, '原圖');
  await permission('view');
  const { note, strokes } = addNote(h, sub, { item_id: item.id, text: '這裡', marks: [stroke()] });
  expect(note).toMatchObject({ owner: sub, data_json: { text: '這裡', target_item_id: item.id } });
  expect(strokes?.[0]).toMatchObject({
    owner: sub,
    kind: 'stroke',
    parent_id: item.id,
    data_json: { color: AGENT_COLORS.pi, width: 2 },
  });
  expect(() => patchItem(h, sub, item.id, { x: 30 })).toThrow(
    expect.objectContaining({ statusCode: 403, message: '這個 agent 的權限是只能看' }),
  );
  await permission('edit');
  const placed = placeItem(h, sub, fileRecord(h, version.blob_sha));
  expect(placed.item).toMatchObject({ owner: sub, new_by: sub });
  expect(placed.version.created_by).toBe(sub);
  expect(() => archiveItem(h, sub, item.id)).toThrow(expect.objectContaining({ statusCode: 403 }));
  await permission('full');
  expect(archiveItem(h, sub, placed.item.id).archived_at).toBeTruthy();
  expect(() => patchItem(h, sub, item.id, { locked: true })).toThrow(expect.objectContaining({ statusCode: 403 }));
  expect(getItem(h.db, id, item.id).locked).toBe(false);
});
for (const protection of protections)
  test(`${protection} image copies its current file into a clear right-hand slot for v2; movement returns 423`, async ({
    f,
  }) => {
    const { id, h, actor } = await scene(f);
    const { item, version } = await uploadImage(f, id, '立繪');
    await f.success('createItem', { id }, { kind: 'image', x: 124, y: 0, w: 66, h: 80 });
    await f.success('createItem', { id }, { kind: 'stroke', parent_id: item.id, data_json: stroke() });
    await protect(f, id, item, protection);
    const original = getItem(h.db, id, item.id);
    expect(() => patchItem(h, actor, item.id, { x: 9 })).toThrow(expect.objectContaining({ statusCode: 423 }));
    const result = addVersion(h, actor, item.id, versionFields(version));
    expect(result).toMatchObject({
      copied_from: item.id,
      item: { x: 214, y: 0, data_json: { name: '立繪（副本）' }, owner: actor, new_by: actor },
      version: { num: 2, created_by: actor },
    });
    expect(result.reason).toBe(
      protection === 'locked' ? '使用者已鎖定「立繪」，已改在副本上' : '使用者正在操作「立繪」，已改在副本上',
    );
    expect(versions(h.db, result.item.id)[0]).toMatchObject({ num: 1, blob_sha: version.blob_sha, created_by: actor });
    expect(getItem(h.db, id, item.id)).toEqual(original);
    expect(h.db.prepare('SELECT COUNT(*) n FROM files').get()?.n).toBe(1);
    expect(h.db.prepare('SELECT COUNT(*) n FROM items WHERE parent_id=?').get(result.item.id)?.n).toBe(0);
    expect(
      h.db
        .prepare("SELECT 1 FROM lineage WHERE child_version_id=? AND source_version_id=? AND relation='edit_from'")
        .get(result.version.id, version.id),
    ).toBeTruthy();
    const [step] = await f.success('listHistory', { id });
    expect(step).toMatchObject({ actor, summary: '給「立繪（副本）」加了 v2', item_ids: [result.item.id] });
    await f.success('revert', { id, history_id: step.id });
    expect(getItem(h.db, id, result.item.id).archived_at).toBeTruthy();
    await f.success('reapply', { id, history_id: step.id });
    expect(getItem(h.db, id, result.item.id).current_version_id).toBe(result.version.id);
  });

for (const protection of protections)
  test(`${protection} image keeps marks and targeted notes on the original without a copy`, async ({ f }) => {
    const { id, h, actor } = await scene(f);
    const { item } = await uploadImage(f, id, '立繪');
    await protect(f, id, item, protection);
    const before = getItem(h.db, id, item.id);
    expect(addMarks(h, actor, item.id, [stroke()]).strokes[0].parent_id).toBe(item.id);
    const result = addNote(h, actor, { item_id: item.id, text: '修亮', marks: [stroke()] });
    expect(result.note.data_json.target_item_id).toBe(item.id);
    expect(result.strokes[0].parent_id).toBe(item.id);
    expect(getItem(h.db, id, item.id)).toEqual(before);
    expect((await f.success('getWork', { id })).items.filter((i) => i.kind === 'image')).toHaveLength(1);
  });

test('targeted note uses a 16px top-right gap even over an occupied slot; explicit coordinates win', async ({ f }) => {
  const { id, h, actor } = await scene(f);
  const target = await f.success('createItem', { id }, { kind: 'image', x: 100, y: 70, w: 200, h: 80 });
  await f.success('createItem', { id }, { kind: 'image', x: 316, y: 70, w: 220, h: 80 });
  expect(addNote(h, actor, { text: 'A', item_id: target.id }).note).toMatchObject({ x: 316, y: 70 });
  expect(addNote(h, actor, { text: 'B', item_id: target.id, x: 0, y: 9 }).note).toMatchObject({ x: 0, y: 9 });
  expect(addNote(h, actor, { text: 'C' }).note.x).toBeGreaterThanOrEqual(536);
});

test('presence expires at five seconds per item and after the last SSE disconnect; user ignores presence', async ({
  f,
}) => {
  const { id, h, actor } = await scene(f);
  const item = await f.success('createItem', { id }, { kind: 'image' }),
    p = { id, item_id: item.id };
  let time = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
  const listener = () => {};
  try {
    h.listeners.add(listener);
    presenceConnection(h);
    await f.success('putPresence', { id }, { item_ids: [item.id] });
    await f.success('patchItem', p, { rev: item.rev, x: 7 });
    time += 4999;
    expect(() => patchItem(h, actor, item.id, { x: 3 })).toThrow(expect.objectContaining({ statusCode: 423 }));
    time++;
    expect(patchItem(h, actor, item.id, { x: 3 }).x).toBe(3);
    h.listeners.delete(listener);
    presenceConnection(h);
    time += 4000;
    await f.success('putPresence', { id }, { item_ids: [item.id] });
    expect(operating(h, item.id)).toBe(true);
    time += 1000;
    expect(operating(h, item.id)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

test('seen clears badges without rev or history; move, resize and version mark again', async ({ f }) => {
  const { id, h, sub } = await scene(f),
    { item, version } = await uploadImage(f, id, '立繪');
  for (const edit of [
    () => patchItem(h, sub, item.id, { x: 7 }),
    () => patchItem(h, sub, item.id, { w: 13 }),
    () => addVersion(h, sub, item.id, versionFields(version)).item,
  ]) {
    const updated = edit(),
      seq = latest(h),
      steps = await f.success('listHistory', { id });
    expect(updated.new_by).toBe(sub);
    expect(updated.new_at).toBeTruthy();
    expect((await f.success('getWork', { id })).items[0].new_by).toBe(sub);
    await f.success('markSeen', { id }, { item_ids: [item.id, item.id] });
    expect(getItem(h.db, id, item.id)).toMatchObject({ new_by: null, new_at: null, rev: updated.rev });
    expect(replay(h, seq).map((e) => e.type)).toEqual(['item.updated']);
    expect(await f.success('listHistory', { id })).toEqual(steps);
  }
});

test('arrange, group movement, stacking, group copy and ungroup are atomic; protected descendants block edits', async ({
  f,
}) => {
  const { id, h, actor } = await scene(f),
    { item: a } = await uploadImage(f, id, '草稿');
  const b = await f.success('createItem', { id }, { kind: 'image', x: 135 });
  const note = await f.success('createItem', { id }, { kind: 'stroke', parent_id: a.id, data_json: stroke() });
  const group = groupItems(h, actor, [a.id, b.id], '一組');
  await f.success('putPresence', { id }, { item_ids: [a.id] });
  for (const target of [group.id, note.id])
    expect(() => patchItem(h, actor, target, { x: 3 })).toThrow(expect.objectContaining({ statusCode: 423 }));
  expect(() =>
    arrange(h, actor, [
      { item_id: b.id, x: 20, y: 8 },
      { item_id: a.id, x: 32, y: 8 },
    ]),
  ).toThrow(expect.objectContaining({ statusCode: 423 }));
  expect(getItem(h.db, id, b.id).x).toBe(135);
  const duplicate = duplicateItem(h, actor, group.id);
  expect(h.db.prepare('SELECT COUNT(*) n FROM items WHERE parent_id=?').get(duplicate.id)?.n).toBe(2);
  expect(h.db.prepare("SELECT COUNT(*) n FROM items WHERE kind='stroke'").get()?.n).toBe(1);
  expect(duplicate.x).toBeGreaterThanOrEqual(group.x + group.w + 24);
  const before = h.db.prepare('SELECT id,x,y FROM items WHERE parent_id=? ORDER BY id').all(duplicate.id);
  patchItem(h, actor, duplicate.id, { x: duplicate.x + 10, y: duplicate.y + 20 });
  for (const member of before)
    expect(getItem(h.db, id, String(member.id))).toMatchObject({
      x: Number(member.x) + 10,
      y: Number(member.y) + 20,
      new_by: actor,
    });
  const members = ungroup(h, actor, duplicate.id);
  expect(members.every((t) => t.parent_id === null)).toBe(true);
  const [c, d] = members;
  const moves = arrange(h, actor, [
    { item_id: c.id, x: 44, y: 33 },
    { item_id: d.id, x: 22, y: 33 },
  ]);
  expect(moves.map((i) => i.x)).toEqual([44, 22]);
  expect((await f.success('listHistory', { id }))[0]).toMatchObject({
    summary: '排列了 2 個物件',
    item_ids: [c.id, d.id],
  });
  expect(setLayer(h, actor, c.id, { order: 'front', hidden: true })).toMatchObject({ hidden: true });
  expect(setLayer(h, actor, c.id, { order: 'back' }).z < getItem(h.db, id, d.id).z).toBe(true);
});
