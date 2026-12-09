import type { Item, CapturedTile } from '@sakkan/shared';
import { expect, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { test } from './fixture.js';
import { conversation, png, screenshot, uploadImage } from './discussion-fixture.js';
import { download } from '../src/blobs/download.js';

const captured = ({ id: item_id, current_version_id: version_id, x, y, w, h, rotation }: Item): CapturedTile => ({
  item_id,
  version_id,
  x,
  y,
  w,
  h,
  rotation,
});

vi.mock('../src/blobs/download.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/blobs/download.js')>()),
  download: vi.fn(),
}));

test('whole element and central quarter have normalized rectangles; real PNG survives disk and thread reload', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const { item, version } = await uploadImage(f, id, '原圖.png');
  const tile = captured(await f.success('patchItem', { id, item_id: item.id }, { x: -80, y: 300, rev: item.rev }));
  const shot = await screenshot();
  const images = [{ item_id: item.id, version_id: version.id }];
  const element = {
    images,
    context: { capture: [tile] },
    kind: 'element',
    item_id: item.id,
    world_rect_json: { x: -80, y: 300, w: 100, h: 80 },
    screenshot: shot,
  };
  const area = {
    images,
    context: { capture: [tile] },
    kind: 'area',
    world_rect_json: { x: -55, y: 320, w: 50, h: 40 },
    screenshot: shot,
  };
  const created = await f.success('createMessage', { id }, { ...body, selections: [element, area] });
  const h = f.works.get(id);
  const absolute = join(h.dir, 'images', 'image_v1.png');
  expect(created.selections.map((s) => s.norm_rect_json)).toEqual([
    { x: 0, y: 0, w: 1, h: 1 },
    { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
  ]);
  for (const s of created.selections)
    expect(s).toMatchObject({ item_id: item.id, version_id: version.id, image_refs_json: [absolute] });
  const files = readdirSync(join(h.dir, 'selections'));
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^selection_\d{6}_1\.png$/);
  const bytes = readFileSync(join(h.dir, 'selections', files[0]));
  expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 12, height: 8 });
  expect((await f.call('getBlob', { id, sha: created.selections[0].screenshot_blob })).rawPayload).toEqual(bytes);
  h.close();
  const p = { id, thread_id: created.thread.id };
  expect((await f.success('getThread', p)).messages[0].selections).toEqual(created.selections);
  expect(
    JSON.parse(String(h.db.prepare('SELECT image_refs_json FROM selections LIMIT 1').get()?.image_refs_json)),
  ).toEqual(['images/image_v1.png']);
  await f.success('patchWork', { id }, { title: '新名稱' });
  expect((await f.success('getThread', p)).messages[0].selections[0].image_refs_json).toEqual([absolute]);
});

test('a screenshot reused as a background copies to a new work independently', async ({ f }) => {
  const { id, body } = await conversation(f);
  const shot = await screenshot();
  const result = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [{ images: [], kind: 'area', world_rect_json: { x: 0, y: 0, w: 3, h: 3 }, screenshot: shot }],
    },
  );
  const sha = result.selections[0].screenshot_blob;
  await f.success('patchWork', { id }, { background_json: { kind: 'image', sha, brightness: 0.45, blur: 0 } });
  const copy = await f.success('createWork', {}, { copy_settings_from: id });
  expect(copy.background_json).toMatchObject({ kind: 'image', sha });
  expect((await f.call('getBlob', { id: copy.id, sha })).rawPayload.toString('base64')).toBe(shot.split(',')[1]);
});

test('area spanning two images has both absolute paths, blank and partial areas have no single image', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const a = await uploadImage(f, id, '左.png');
  const b = await uploadImage(f, id, '右.png', '#774400');
  const right = captured(await f.success('patchItem', { id, item_id: b.item.id }, { x: 100, rev: b.item.rev }));
  const shot = await screenshot();
  const selections = [50, -50, 350].map((x) => ({
    kind: 'area',
    context: { capture: [captured(a.item), right] },
    images: (x === 50 ? [a, b] : x === -50 ? [a] : []).map((row) => ({
      item_id: row.item.id,
      version_id: row.version.id,
    })),
    world_rect_json: { x, y: 0, w: 100, h: 80 },
    screenshot: shot,
  }));
  const { selections: stored } = await f.success('createMessage', { id }, { ...body, selections });
  const dir = join(f.works.get(id).dir, 'images');
  expect(stored.map((s) => s.image_refs_json)).toEqual([
    [join(dir, 'image_v1.png'), join(dir, 'image_v2.png')],
    [join(dir, 'image_v1.png')],
    [],
  ]);
  for (const s of stored) expect(s).toMatchObject({ item_id: null, version_id: null, norm_rect_json: null });
  const left = captured(await f.success('patchItem', { id, item_id: a.item.id }, { rotation: 90, rev: a.item.rev }));
  const rotated = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      client_key: ulid(),
      selections: [
        {
          context: { capture: [left, right] },
          images: [{ item_id: a.item.id, version_id: a.version.id }],
          kind: 'area',
          world_rect_json: { x: -60, y: 25, w: 40, h: 50 },
          screenshot: shot,
        },
      ],
    },
  );
  const norm = rotated.selections[0].norm_rect_json!;
  expect(norm.x).toBeCloseTo(0.25);
  expect(norm.y).toBeCloseTo(0.25);
  expect(norm.w).toBeCloseTo(0.5);
  expect(norm.h).toBeCloseTo(0.5);
});

test('bound areas validate the rotated image, clamp coordinates and keep only its refs', async ({ f }) => {
  const { id, body } = await conversation(f),
    a = await uploadImage(f, id, '左.png'),
    b = await uploadImage(f, id, '右.png', 'red');
  const left = captured(await f.success('patchItem', { id, item_id: a.item.id }, { rev: a.item.rev, rotation: 90 }));
  const mark = {
    context: { capture: [left, captured(b.item)] },
    kind: 'area',
    item_id: a.item.id,
    images: [a, b].map((row) => ({ item_id: row.item.id, version_id: row.version.id })),
    world_rect_json: { x: -100, y: 25, w: 80, h: 100 },
    screenshot: await screenshot(),
  };
  const result = await f.success('createMessage', { id }, { ...body, selections: [mark] });
  const s = result.selections[0];
  expect(s).toMatchObject({
    item_id: a.item.id,
    version_id: a.version.id,
    image_refs_json: [join(f.works.get(id).dir, 'images', 'image_v1.png')],
  });
  for (const [key, value] of Object.entries({ x: 0.25, y: 0.25, w: 0.75, h: 0.75 }))
    expect(s.norm_rect_json?.[key as 'x' | 'y' | 'w' | 'h']).toBeCloseTo(value);
  const invalid = await f.call(
    'createMessage',
    { id },
    { ...body, client_key: ulid(), selections: [{ ...mark, world_rect_json: { x: 10, y: 10, w: 5, h: 5 } }] },
  );
  expect(invalid.statusCode).toBe(400);
});

test('URL upload records original URL alongside local image path for a non-image element', async ({ f }) => {
  const { id, body } = await conversation(f);
  const url = 'https://example.org/image.png';
  vi.mocked(download).mockResolvedValueOnce({
    stream: (await import('node:stream')).Readable.from([await png(32, 32, '#555555')]),
    mime: 'image/png',
    name: 'image.png',
  });
  const uploaded = await f.success('upload', { id }, { kind: 'url', url });
  expect(uploaded.version.gen_meta_json).toEqual({ source_url: url });
  const note = await f.success('createItem', { id }, { kind: 'note' });
  const { selections } = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'element',
          item_id: note.id,
          images: [{ item_id: uploaded.item.id, version_id: uploaded.version.id }],
          world_rect_json: { x: 1, y: 1, w: 4, h: 4 },
          screenshot: await screenshot(),
        },
      ],
    },
  );
  expect(selections[0]).toMatchObject({
    item_id: note.id,
    version_id: null,
    norm_rect_json: null,
    image_refs_json: [join(f.works.get(id).dir, 'images', 'image_v1.png'), url],
  });
});

test('invalid or truncated PNG, forged metadata and missing or archived elements are rejected atomically', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const h = f.works.get(id);
  const area = {
    images: [],
    kind: 'area',
    world_rect_json: { x: 0, y: 0, w: 4, h: 4 },
    screenshot: await screenshot(),
  };
  const jpeg = await sharp(await png(12, 8, 'red'))
    .jpeg()
    .toBuffer();
  const valid = await png(16, 16, 'blue');
  for (const bytes of [jpeg, valid.subarray(0, 54), valid.subarray(0, -1)]) {
    const wrong = { ...area, screenshot: `data:image/png;base64,${bytes.toString('base64')}` };
    expect((await f.call('createMessage', { id }, { ...body, selections: [area, wrong] })).statusCode).toBe(400);
  }
  expect(
    (await f.call('createMessage', { id }, { ...body, selections: [{ ...area, version_id: ulid() }] })).statusCode,
  ).toBe(400);
  const note = await f.success('createItem', { id }, { kind: 'note' });
  await f.success('archiveItem', { id, item_id: note.id });
  for (const item_id of [note.id, ulid()]) {
    expect(
      (await f.call('createMessage', { id }, { ...body, selections: [area, { ...area, kind: 'element', item_id }] }))
        .statusCode,
    ).toBe(404);
  }
  for (const table of ['threads', 'messages', 'selections', 'files'])
    expect(h.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get()?.n).toBe(0);
  const dir = join(h.dir, 'selections');
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  expect((await f.success('getWork', { id })).sessions[0].title).toBe('新的對話');
});
