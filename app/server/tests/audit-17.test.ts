import { join } from 'node:path';
import { expect } from 'vitest';
import { ulid } from 'ulid';
import { itemToWorld, type CapturedTile, type Item } from '@sakkan/shared';
import { test } from './fixture.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';

function captured({ id: item_id, current_version_id: version_id, x, y, w, h, rotation }: Item): CapturedTile {
  return { item_id, version_id, x, y, w, h, rotation };
}
const ref = ({ item_id, version_id }: CapturedTile) => ({ item_id, version_id: version_id! });

test('066/163: capture-time geometry and version survive a move, resize, rotation, version switch and archive', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const a = await uploadImage(f, id, '舊.png'),
    b = await uploadImage(f, id, '新.png', 'red');
  const params = { id, item_id: a.item.id };
  const tile = captured(await f.success('patchItem', params, { rev: a.item.rev, x: 10, y: -5, rotation: 45 }));
  const rect = { x: 8, y: 35, w: 10, h: 6 };
  const selection = {
    kind: 'area',
    item_id: tile.item_id,
    world_rect_json: rect,
    context: { capture: [tile] },
    images: [ref(tile)],
    screenshot: await screenshot(),
  };
  const { id: old, mime, width, height, blob_sha } = a.version;
  await f.success('createVersion', params, {
    mime,
    width,
    height,
    blob_sha: b.version.blob_sha,
    parent_version_id: old,
    source_tool: null,
    gen_meta_json: null,
  });
  const current = (await f.success('getWork', { id })).items.find((t) => t.id === tile.item_id)!;
  await f.success('patchItem', params, { rev: current.rev, x: 400, y: 500, w: 250, h: 120, rotation: 125 });
  await f.success('archiveItem', params);
  const saved = await f.success('createMessage', { id }, { ...body, selections: [selection] });
  const s = saved.selections[0];
  expect(s).toMatchObject({
    item_id: tile.item_id,
    version_id: old,
    version_num: 1,
    world_rect_json: rect,
    image_refs_json: [join(f.works.get(id).dir, 'images', 'image_v1.png')],
  });
  expect(s.context_json).not.toHaveProperty('capture');
  const local = s.context_json!.area_corners!;
  const world = local.map((p) => itemToWorld(tile, p));
  for (const [i, [x, y]] of [
    [8, 35],
    [18, 35],
    [18, 41],
    [8, 41],
  ].entries()) {
    expect(world[i].x).toBeCloseTo(x);
    expect(world[i].y).toBeCloseTo(y);
  }
  const xs = local.map((p) => p.u),
    ys = local.map((p) => p.v);
  expect(s.norm_rect_json).toEqual({
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  });
  expect(s.screenshot_blob).not.toBe(blob_sha);
  f.works.get(id).close();
  expect((await f.success('getThread', { id, thread_id: saved.thread.id })).messages[0].selections[0]).toEqual(s);
});

test('067/219: cross-check both lists against the capture, including rotated empty corners; never substitute current overlaps', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const a = captured((await uploadImage(f, id, 'A.png')).item),
    b = captured((await uploadImage(f, id, 'B.png', 'red')).item);
  const area = { kind: 'area', world_rect_json: { x: 10, y: 10, w: 10, h: 8 }, screenshot: await screenshot() };
  // Both refs really exist in this work. B was rotated at capture time and its bounding box alone overlaps.
  const outside = { ...b, x: -35, y: 10, rotation: 45 };
  const manifest = { capture: [a, outside] };
  const invalid = async (images: ReturnType<typeof ref>[], context?: { capture: CapturedTile[] }) => {
    const res = await f.call(
      'createMessage',
      { id },
      { ...body, client_key: ulid(), selections: [{ ...area, context, images }] },
    );
    expect(res.statusCode, res.body).toBe(400);
  };
  await invalid([ref(a), ref(b)], manifest);
  await invalid([], { capture: [a, b] });
  await invalid([ref(a)], { capture: [a, b] });
  await invalid([], undefined); // legacy omitted an image; cannot silently fill it from the DB
  await invalid([ref({ ...a, version_id: b.version_id })], { capture: [{ ...a, version_id: b.version_id }] });
  const foreign = await f.success('createWork', {}, {});
  const other = captured((await uploadImage(f, foreign.id, '別處.png')).item);
  await invalid([ref(other)], { capture: [other] });
  expect(f.works.get(id).db.prepare('SELECT COUNT(*) n FROM messages').get()!.n).toBe(0);
  const { selections } = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        { ...area, images: [ref(a)], context: manifest },
        { ...area, images: [ref(b), ref(a)], context: { capture: [a, b] } },
        { ...area, item_id: a.item_id, images: [ref(a), ref(b)], context: { capture: [a, b] } },
      ],
    },
  );
  const file = (name: string) => join(f.works.get(id).dir, 'images', name + '_v1.png');
  expect(selections.map((s) => s.image_refs_json)).toEqual([[file('A')], [file('B'), file('A')], [file('A')]]);
  expect(selections.map((s) => s.item_id)).toEqual([a.item_id, null, a.item_id]);
});

test('066: legacy area with no evidence cannot use moved media for the crop', async ({ f }) => {
  const { id, body } = await conversation(f);
  const { item } = await uploadImage(f, id, '底.png');
  await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, x: 5 });
  const s = {
    kind: 'area',
    item_id: item.id,
    world_rect_json: { x: 15, y: 10, w: 10, h: 10 },
    screenshot: await screenshot(),
    images: [ref(captured(item))],
  };
  const result = await f.call('createMessage', { id }, { ...body, selections: [s] });
  expect(result.statusCode).toBe(400);
  expect(result.body).toContain('重新截圖');
});

test('164: existing stroke selections read back after archive with their saved ink bounds, without rewriting old rows', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const { item } = await uploadImage(f, id, '底圖.png');
  const stroke = await f.success(
    'createItem',
    { id },
    { kind: 'stroke', parent_id: item.id, data_json: { tool: 'pen', color: 'red', width: 2, points: [0.5, 0.5] } },
  );
  const rect = { x: 49, y: 39, w: 2, h: 2 };
  const mark = {
    kind: 'element',
    item_id: stroke.id,
    world_rect_json: rect,
    screenshot: await screenshot(),
    images: [ref(captured(item))],
    context: { capture: [captured(item)] },
  };
  const { thread } = await f.success('createMessage', { id }, { ...body, selections: [mark] });
  const db = f.works.get(id).db;
  db.exec('UPDATE selections SET context_json=NULL');
  await f.success('archiveItem', { id, item_id: stroke.id });
  const detail = await f.success('getThread', { id, thread_id: thread.id });
  expect(detail.archived_items[0]).toMatchObject({ x: 0, y: 0, w: 200, h: 150 });
  expect(detail.messages[0].selections[0]).toMatchObject({ world_rect_json: rect, context_json: { stroke: true } });
  expect(db.prepare('SELECT context_json FROM selections').get()!.context_json).toBeNull();
});
