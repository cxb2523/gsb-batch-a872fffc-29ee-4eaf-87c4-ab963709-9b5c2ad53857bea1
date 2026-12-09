import { expect } from 'vitest';
import { ulid } from 'ulid';
import type { Item, RequestOf } from '@sakkan/shared';
import { test, type TestEnv } from './fixture.js';
import { getItem } from '../src/db/records.js';
import { latest, replay } from '../src/db/events.js';
import { arrangeGroup } from '../src/db/layout.js';
import { operating } from '../src/db/runtime.js';

async function work(f: TestEnv) {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id);
  const read = (item: Item | string) => getItem(h.db, id, typeof item === 'string' ? item : item.id);
  const tile = (fields: Partial<Item> = {}) => f.success('createItem', { id }, { kind: 'note', ...fields });
  const group = (items: Item[], title?: string) =>
    f.success('createGroup', { id }, { item_ids: items.map((item) => item.id), title });
  const patch = (item: Item, fields: Omit<RequestOf<'patchItem'>['body'], 'rev'>) =>
    f.success('patchItem', { id, item_id: item.id }, { rev: read(item).rev, ...fields });
  const history = () => f.success('listHistory', { id });
  return { id, h, read, tile, group, patch, history };
}
const rect = ({ x, y, w, h }: Pick<Item, 'x' | 'y' | 'w' | 'h'>) => [x, y, w, h];
const revision = (item: Item) => ({ item_id: item.id, rev: item.rev });

test('creates and dissolves nested groups without moving members; validates targets and protects locked items', async ({
  f,
}) => {
  const { id, read, tile, group, patch, history } = await work(f);
  const a = await tile({ x: 10, y: 20, w: 40, h: 30 });
  const b = await tile({ x: 70, y: 50, w: 60, h: 25 });
  const bad = await tile({ locked: true });
  const create = (second: string) => f.call('createGroup', { id }, { item_ids: [a.id, second] });
  expect((await create(ulid())).statusCode).toBe(404);
  expect((await create(a.id)).statusCode).toBe(400);
  expect((await create(bad.id)).statusCode).toBe(423);
  expect(read(a)).toEqual(a);
  const inner = await group([a, b]);
  const outer = await group([inner], '外框');
  expect(inner).toMatchObject({ kind: 'group', data_json: { name: '群組' }, x: -14, y: -4, w: 168, h: 103 });
  expect(rect(read(outer))).toEqual([-38, -28, 216, 151]);
  expect(read(a)).toMatchObject({ x: a.x, y: a.y, parent_id: inner.id });
  expect((await create(outer.id)).statusCode).toBe(400);
  for (const group_id of [outer.id, inner.id, bad.id, ulid()]) {
    const invalid = await f.call('patchItem', { id, item_id: outer.id }, { rev: outer.rev, parent_id: group_id });
    expect(invalid.statusCode).toBe(400);
  }
  await patch(a, { locked: true });
  expect((await f.call('ungroup', { id, group_id: inner.id })).statusCode).toBe(423);
  expect((await f.call('ungroup', { id, group_id: a.id })).statusCode).toBe(400);
  expect((await f.call('ungroup', { id, group_id: ulid() })).statusCode).toBe(404);
  await patch(a, { locked: false });
  const count = (await history()).length;
  const dissolved = await f.success('ungroup', { id, group_id: inner.id });
  expect(dissolved.map((tile) => [tile.id, tile.parent_id, tile.x, tile.y])).toEqual([
    [a.id, outer.id, a.x, a.y],
    [b.id, outer.id, b.x, b.y],
  ]);
  expect(read(inner).archived_at).not.toBeNull();
  expect(rect(read(outer))).toEqual(rect(inner));
  expect((await history()).length).toBe(count + 1);
  await f.success('undo', { id });
  expect(read(inner).archived_at).toBeNull();
  expect(read(b).parent_id).toBe(inner.id);
  expect((await f.call('patchItem', { id, item_id: bad.id }, { rev: bad.rev, parent_id: outer.id })).statusCode).toBe(
    423,
  );
});

test('patches membership, name and whole-group position; sizes and rotations recompute frames in the same step', async ({
  f,
}) => {
  const { id, h, read, tile, group, patch, history } = await work(f);
  const a = await tile({ x: 10, y: 10, w: 40, h: 30 });
  const b = await tile({ x: 90, y: 50, w: 50, h: 30 });
  const c = await tile({ x: 200, y: 80, w: 60, h: 20 });
  const g = await group([a, b]);
  const target = await group([c]);
  const seq = latest(h);
  const count = (await history()).length;
  await patch(a, { x: 20, y: 0, w: 20, h: 40, rotation: 90 });
  expect(rect(read(g))).toEqual([-44, -24, 208, 128]);
  expect(replay(h, seq).map((event) => event.type)).toEqual(['item.updated', 'item.updated', 'history.updated']);
  expect((await history())[0].item_ids).toEqual([a.id, g.id]);
  expect((await history()).length).toBe(count + 1);
  await patch(b, { parent_id: target.id });
  expect(rect(read(g))).toEqual([-44, -24, 88, 68]);
  expect(rect(read(target))).toEqual([66, 26, 218, 98]);
  await patch(a, { parent_id: null });
  expect(read(g).archived_at).not.toBeNull();
  expect(read(a).parent_id).toBeNull();
  await f.success('undo', { id });
  expect(read(g).archived_at).toBeNull();
  expect(read(a).parent_id).toBe(g.id);
  await f.success('redo', { id });
  expect(read(g).archived_at).not.toBeNull();
  expect((await f.call('patchItem', { id, item_id: a.id }, { rev: read(a).rev, parent_id: g.id })).statusCode).toBe(
    400,
  );
  expect((await f.call('patchItem', { id, item_id: a.id }, { rev: read(a).rev, parent_id: b.id })).statusCode).toBe(
    400,
  );
  expect((await f.call('patchItem', { id, item_id: a.id }, { rev: read(a).rev, parent_id: ulid() })).statusCode).toBe(
    400,
  );
  const moved = await patch(target, { x: -10, y: -10, title: '新名稱' });
  expect(moved).toMatchObject({ x: -10, y: -10, data_json: { name: '新名稱' } });
  expect(read(b)).toMatchObject({ x: 14, y: 14 });
  expect(read(c)).toMatchObject({ x: 124, y: 44 });
  await f.success('undo', { id });
  expect(rect(read(target))).toEqual([66, 26, 218, 98]);
  expect(read(b)).toMatchObject({ x: b.x, y: b.y });
});

test('batch move and archive are atomic, check every revision and support undo and redo', async ({ f }) => {
  const { id, h, read, tile, group, patch, history } = await work(f);
  const a = await tile({ x: 10, y: 30, w: 40, h: 30 });
  const b = await tile({ x: 90, y: 50, w: 50, h: 30 });
  const g = await group([a, b]);
  const outer = await group([g]);
  const items = () => [read(a), read(b)].map(revision);
  const moves = () => items().map((entry, i) => ({ ...entry, x: 80 + 70 * i, y: 50 - 100 * i }));
  const before = (await history()).length;
  const seq = latest(h);
  for (const endpoint of ['moveItems', 'archiveItems'] as const) {
    const list = endpoint === 'moveItems' ? moves() : items();
    const stale = await f.call(endpoint, { id }, { items: list.map((entry) => ({ ...entry, rev: a.rev })) });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ latest: [read(a), read(b)] });
    const oneStale = await f.call(endpoint, { id }, { items: [list[0], { ...list[1], rev: b.rev }] });
    expect(oneStale.statusCode).toBe(409);
    expect(oneStale.json()).toEqual({ latest: [read(b)] });
    expect((await f.call(endpoint, { id }, { items: [list[0], { ...list[1], item_id: ulid() }] })).statusCode).toBe(
      404,
    );
    expect((await f.call(endpoint, { id }, { items: [list[0], list[0]] })).statusCode).toBe(400);
  }
  expect(latest(h)).toBe(seq);
  expect((await history()).length).toBe(before);
  const moved = await f.success('moveItems', { id }, { items: moves() });
  expect(moved.map((item) => [item.x, item.y])).toEqual([
    [80, 50],
    [150, -50],
  ]);
  expect(rect(read(g))).toEqual([56, -74, 168, 178]);
  expect(rect(read(outer))).toEqual([32, -98, 216, 226]);
  expect((await history())[0].item_ids).toEqual([a.id, b.id, g.id, outer.id]);
  expect((await history()).length).toBe(before + 1);
  await f.success('undo', { id });
  expect(rect(read(g))).toEqual(rect(g));
  expect(rect(read(a))).toEqual(rect(a));
  await f.success('redo', { id });
  expect(read(a).x).toBe(80);
  await patch(b, { locked: true });
  const protectedSeq = latest(h);
  expect((await f.call('moveItems', { id }, { items: moves() })).statusCode).toBe(423);
  expect((await f.call('archiveItems', { id }, { items: items() })).statusCode).toBe(423);
  expect((await f.call('moveItems', { id }, { items: [{ ...revision(read(outer)), x: 0, y: 0 }] })).statusCode).toBe(
    423,
  );
  expect(latest(h)).toBe(protectedSeq);
  await patch(b, { locked: false });
  const beforeArchive = (await history()).length;
  const archived = await f.success('archiveItems', { id }, { items: items() });
  expect(archived.every((item) => item.archived_at)).toBe(true);
  expect(read(g).archived_at).not.toBeNull();
  expect(read(outer).archived_at).not.toBeNull();
  expect((await f.call('restoreItem', { id, item_id: outer.id })).statusCode).toBe(409);
  expect((await history()).length).toBe(beforeArchive + 1);
  await f.success('undo', { id });
  for (const item of [a, b, g, outer]) expect(read(item).archived_at).toBeNull();
  expect(rect(read(outer))).toEqual([32, -98, 216, 226]);
  await f.success('redo', { id });
  for (const item of [a, b, g, outer]) expect(read(item).archived_at).not.toBeNull();
  await f.success('restoreItem', { id, item_id: a.id });
  expect(read(b).archived_at).not.toBeNull();
  expect(rect(read(g))).toEqual([56, 26, 88, 78]);
  expect(rect(read(outer))).toEqual([32, 2, 136, 126]);
  await f.success('undo', { id });
  expect(read(outer).archived_at).not.toBeNull();
  await f.success('redo', { id });
  await f.success('archiveItems', { id }, { items: [revision(read(a)), revision(read(outer))] });
  expect((await f.call('restoreItem', { id, item_id: a.id })).statusCode).toBe(409);
  await f.success('restoreItem', { id, item_id: outer.id });
  expect(read(a).archived_at).toBeNull();
  expect(read(b).archived_at).not.toBeNull();
});

for (const n of [1, 4, 5]) {
  test(`arranges ${n} mixed-size members from the old top left, with 24 between rows and columns`, async ({ f }) => {
    const { id, read, tile, group, history } = await work(f);
    const fields = [
      { x: 10, y: 10, w: 20, h: 100 },
      { x: 100, y: 10, w: 60, h: 10 },
      { x: 0, y: 300, w: 10, h: 20 },
      { x: 300, y: 305, w: 15, h: 50 },
      { x: 10, y: 400, w: 50, h: 40 },
    ];
    const items = [];
    for (const field of fields.slice(0, n).reverse()) items.unshift(await tile(field));
    const g = await group(items);
    const p = { id, group_id: g.id };
    const count = (await history()).length;
    const result = await f.success('arrangeGroup', p);
    const start = n === 1 ? 10 : 0;
    const positions =
      n === 1
        ? [[start, 10]]
        : n === 4
          ? [
              [start, 10],
              [44, 10],
              [start, 134],
              [34, 134],
            ]
          : [
              [start, 10],
              [44, 10],
              [128, 10],
              [start, 134],
              [39, 134],
            ];
    expect(result.map(({ id, x, y, w, h }) => [id, x, y, w, h])).toEqual(
      items.map(({ id, w, h }, i) => [id, ...positions[i]!, w, h]),
    );
    const arrangedFrame = rect(read(g));
    expect(arrangedFrame.slice(0, 2)).toEqual([g.x, g.y]);
    expect((await history()).length).toBe(count + 1);
    const again = await f.success('arrangeGroup', p);
    expect(again.map(rect)).toEqual(result.map(rect));
    expect(again.map((item) => item.id)).toEqual(result.map((item) => item.id));
    expect(rect(read(g))).toEqual(arrangedFrame);
    await f.success('undo', { id });
    expect(items.map((item) => rect(read(item)))).toEqual(result.map(rect));
    expect(rect(read(g))).toEqual(arrangedFrame);
    await f.success('undo', { id });
    expect(items.map((item) => rect(read(item)))).toEqual(items.map(rect));
    expect(rect(read(g))).toEqual(rect(g));
  });
}

test('reopens an older group without migration and recomputes its frame on a member edit', async ({ f }) => {
  const { id, h, read, tile, group, patch } = await work(f);
  const a = await tile({ x: 20, y: 10, w: 50, h: 60 });
  const g = await group([a]);
  const schema = () => h.db.prepare('SELECT version FROM schema_version ORDER BY version').all();
  const before = schema();
  // Older groupItems persisted the bare member bounds, with no 24-unit padding.
  h.db.prepare('UPDATE items SET x=?,y=?,w=?,h=? WHERE id=?').run(...rect(a), g.id);
  h.close();
  expect((await f.success('getWork', { id })).items.find((i) => i.id === g.id)).toMatchObject({ x: 20, w: 50 });
  expect(schema()).toEqual(before);
  await patch(a, { x: 30 });
  expect(rect(read(g))).toEqual([6, -14, 98, 108]);
  await f.success('undo', { id });
  expect(rect(read(g))).toEqual([-4, -14, 98, 108]);
});

test('replaying membership in a pre-existing empty group preserves redo', async ({ f }) => {
  const { id, read, tile, patch } = await work(f);
  const empty = await tile({ kind: 'group' });
  const a = await tile();
  await patch(a, { parent_id: empty.id });
  await f.success('undo', { id });
  expect(read(empty).archived_at).toBeNull();
  expect(read(a).parent_id).toBeNull();
  await f.success('redo', { id });
  expect(read(a).parent_id).toBe(empty.id);
  expect(read(empty).archived_at).toBeNull();
});

test('moving the last member out of nested groups archives the chain and undo restores it', async ({ f }) => {
  const { id, read, tile, patch, group } = await work(f);
  const a = await tile();
  const inner = await group([a]);
  const outer = await group([inner]);
  await patch(a, { parent_id: null });
  expect([read(inner), read(outer)].every((item) => item.archived_at)).toBe(true);
  await f.success('undo', { id });
  expect([read(inner), read(outer)].every((item) => !item.archived_at)).toBe(true);
  expect(read(a).parent_id).toBe(inner.id);
  await f.success('redo', { id });
  expect([read(inner), read(outer)].every((item) => item.archived_at)).toBe(true);
});

test('arrange spaces rotated members by their outer bounds', async ({ f }) => {
  const { id, read, tile, group } = await work(f);
  const rotated = await tile({ x: 50, y: 20, w: 60, h: 40, rotation: 90 });
  // The leftmost bound belongs to the second member in reading order.
  const flat = await tile({ x: 0, y: 30, w: 30, h: 30 });
  const g = await group([flat, rotated]);
  const p = { id, group_id: g.id };
  const result = await f.success('arrangeGroup', p);
  expect(read(rotated)).toMatchObject({ x: 40, y: 20, w: 60, h: 40, rotation: 90 });
  expect(read(flat)).toMatchObject({ x: 64, y: 20 });
  expect(rect(read(g)).slice(0, 2)).toEqual([g.x, g.y]);
  expect((await f.success('arrangeGroup', p)).map(rect)).toEqual(result.map(rect));
});

test('keeps the order on a second arrange when rotation introduces tiny differences in the same row', async ({ f }) => {
  const { id, read, tile, group } = await work(f);
  const flat = await tile({ x: 3.1, y: 30.3, w: 30.25, h: 25.5 });
  const rotated = await tile({ x: 0.125, y: 124.4, w: 99.1234, h: 89.456, rotation: 125 });
  const g = await group([rotated, flat]);
  const params = { id, group_id: g.id };
  const first = await f.success('arrangeGroup', params);
  expect(first.map((t) => t.id)).toEqual([flat.id, rotated.id]);
  const arrangedFrame = rect(read(g));
  expect(arrangedFrame[0]).toBeCloseTo(g.x, 9);
  expect(arrangedFrame[1]).toBeCloseTo(g.y, 9);
  const second = await f.success('arrangeGroup', params);
  expect(second.map((t) => t.id)).toEqual(first.map((t) => t.id));
  expect(second.map(rect)).toEqual(first.map(rect));
  expect(rect(read(g))).toEqual(arrangedFrame);
});

test('arrange validates the target, allows user presence, and still rejects locked descendants', async ({ f }) => {
  const { id, h, read, tile, group, patch, history } = await work(f);
  const a = await tile({ x: 60, y: 80 });
  const inner = await group([a]);
  const b = await tile({ x: 300, y: 20, w: 70, h: 50 });
  const outer = await group([inner, b]);
  const arrange = (group_id: string) => f.call('arrangeGroup', { id, group_id });
  expect((await arrange(ulid())).statusCode).toBe(404);
  expect((await arrange(a.id)).statusCode).toBe(400);

  const agent = await f.success('createAgent', { id }, { kind: 'pi', name: '測試 agent' });
  const count = (await history()).length;
  await f.success('putPresence', { id }, { item_ids: [a.id] });
  const seq = latest(h);
  const reason = '組裡有鎖定的東西，不能排整齊';
  expect(() => arrangeGroup(h, `agent:${agent.id}`, outer.id)).toThrow(
    expect.objectContaining({ statusCode: 409, message: reason }),
  );
  expect(latest(h)).toBe(seq);
  expect(operating(h, a.id)).toBe(true);
  const arranged = await f.success('arrangeGroup', { id, group_id: outer.id });
  expect(arranged).toEqual([
    expect.objectContaining({ id: b.id, x: inner.x, y: b.y }),
    expect.objectContaining({ id: inner.id, x: inner.x + b.w + 24, y: b.y }),
  ]);
  expect(read(a)).toMatchObject({ x: a.x + b.w + 24, y: a.y + b.y - inner.y, parent_id: inner.id });
  expect((await history()).length).toBe(count + 1);
  await f.success('undo', { id });
  expect(rect(read(a))).toEqual(rect(a));

  await patch(a, { locked: true });
  const lockedSeq = latest(h);
  const response = await arrange(outer.id);
  expect(response.statusCode).toBe(409);
  expect(response.json()).toEqual({ reason });
  expect(latest(h)).toBe(lockedSeq);
  expect(rect(read(a))).toEqual(rect(a));
});
