import { expect } from 'vitest';
import sharp from 'sharp';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { test } from './fixture.js';
import { conversation, screenshot, uploadImage, png } from './discussion-fixture.js';
test('uses the captured version after a switch and returns immutable history labels after archive', async ({ f }) => {
  const { id, body } = await conversation(f),
    a = await uploadImage(f, id, '山稜.png'),
    b = await uploadImage(f, id, '海.png', 'red');
  const { id: v1, item_id, num, created_at, created_by, poster_sha, ...fields } = a.version;
  const params = { id, item_id };
  const second = await f.success('createVersion', params, {
    ...fields,
    blob_sha: b.version.blob_sha,
    parent_version_id: v1,
  });
  const mark = {
    kind: 'element',
    item_id,
    images: [{ item_id, version_id: v1 }],
    world_rect_json: { x: 0, y: 0, w: 100, h: 80 },
    screenshot: await screenshot(),
  };
  const first = await f.success('createMessage', { id }, { ...body, selections: [mark] });
  expect(first.selections[0]).toMatchObject({
    version_id: v1,
    version_num: 1,
    image_refs_json: [join(f.works.get(id).dir, 'images', 'image_v1.png')],
  });
  const wrong = { ...mark, images: [{ item_id, version_id: b.version.id }] };
  expect((await f.call('createMessage', { id }, { ...body, client_key: ulid(), selections: [wrong] })).statusCode).toBe(
    400,
  );
  const next = await f.success(
    'createMessage',
    { id },
    { ...body, client_key: ulid(), selections: [{ ...mark, images: [{ item_id, version_id: second.id }] }] },
  );
  const tile = (await f.success('getWork', { id })).items.find((t) => t.id === item_id)!;
  await f.success('patchItem', params, { rev: tile.rev, data_json: { name: '別名' } });
  await f.success('archiveItem', params);
  const { messages } = await f.success('getThread', { id, thread_id: next.thread.id });
  expect(messages.map((m) => [m.selections[0].item_title, m.selections[0].version_num])).toEqual([
    ['山稜.png', 1],
    ['山稜.png', 2],
  ]);
});
test('stores decoded PNG pixels and drops uploaded metadata', async ({ f }) => {
  const { id, body } = await conversation(f);
  const raw = await sharp(await png(5, 6, 'red'))
    .withMetadata({ density: 144 })
    .png()
    .toBuffer();
  expect((await sharp(raw).metadata()).icc).toBeDefined();
  const mark = {
    kind: 'area',
    images: [],
    world_rect_json: { x: 0, y: 0, w: 5, h: 6 },
    screenshot: `data:image/png;base64,${raw.toString('base64')}`,
  };
  const { selections } = await f.success('createMessage', { id }, { ...body, selections: [mark] });
  const stored = (await f.call('getBlob', { id, sha: selections[0].screenshot_blob })).rawPayload;
  const meta = await sharp(stored).metadata();
  expect(meta.icc).toBeUndefined();
  expect(meta.format).toBe('png');
  expect(await sharp(stored).raw().toBuffer()).toEqual(await sharp(raw).raw().toBuffer());
});
