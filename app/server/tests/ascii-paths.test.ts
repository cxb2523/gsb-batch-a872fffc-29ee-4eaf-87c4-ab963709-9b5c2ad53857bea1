import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { rest } from '@sakkan/shared';
import { conversation, png, screenshot, uploadImage } from './discussion-fixture.js';
import { test } from './fixture.js';

test('uploads keep original display names and use ASCII stems with version collisions on disk', async ({ f }) => {
  const { id } = await f.success('createWork', {}, { title: '插畫' });
  const h = f.works.get(id);
  for (const [original, filename, color] of [
    ['酒杯.png', 'image_v1.png', 'red'],
    ['xy test (1).png', 'xy_test_1_v1.png', 'green'],
    ['立繪final.png', 'final_v1.png', 'blue'],
    ['水瓶.png', 'image_v2.png', 'yellow'],
  ]) {
    const { item, version } = await uploadImage(f, id, original, color);
    expect(item.data_json.name).toBe(original);
    expect(h.db.prepare('SELECT rel_path FROM files WHERE sha=?').get(version.blob_sha)?.rel_path).toBe(
      `images/${filename}`,
    );
    expect(readdirSync(join(h.dir, 'images'))).toContain(filename);
  }
});

test('clipboard uses paste on disk and the same clock in its Chinese display name', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const response = await f.upload(id, await png(8, 12, 'red'), 'ignored.png', 'clipboard');
  expect(response.statusCode).toBe(200);
  const { item } = rest.upload.response.parse(response.json());
  const clock = /^貼上_(\d{6})$/.exec(String(item.data_json.name))?.[1];
  expect(clock).toBeDefined();
  expect(readdirSync(join(f.works.get(id).dir, 'images'))).toEqual([`paste_${clock}_v1.png`]);
});

test('every component under SakkanWorks is ASCII after uploads, version, selection message and background', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const original = await uploadImage(f, id, '花瓶.png');
  const edited = await uploadImage(f, id, '花瓶修訂.png', 'red');
  const { id: parent_version_id, item_id, created_at, created_by, num, poster_sha, ...fields } = original.version;
  const version = await f.success(
    'createVersion',
    { id, item_id },
    { ...fields, parent_version_id, blob_sha: edited.version.blob_sha },
  );
  expect(version.num).toBe(2);
  const selection = {
    kind: 'element',
    item_id,
    images: [{ item_id, version_id: version.id }],
    world_rect_json: { x: 0, y: 0, w: 100, h: 80 },
    screenshot: await screenshot(),
  };
  const message = await f.success('createMessage', { id }, { ...body, selections: [selection] });
  expect(message.selections[0].version_id).toBe(version.id);
  const background = await f.inject({
    method: 'PUT',
    url: `/api/works/${id}/background`,
    headers: { 'content-type': 'image/png' },
    payload: await png(9, 9, 'blue'),
  });
  expect(background.statusCode).toBe(200);
  expect(background.json().background_json.kind).toBe('image');
  await f.thumbs.drain();
  const root = join(realpathSync.native(f.dir), 'SakkanWorks');
  expect(f.env.root).toBe(root);
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) expect(entry.name, join(entry.parentPath, entry.name)).toMatch(/^[A-Za-z0-9._-]+$/);
  const names = entries.map((e) => e.name);
  expect(names).toEqual(
    expect.arrayContaining([
      'images',
      'selections',
      'image_v1.png',
      'image_v2.png',
      'work.db',
      expect.stringMatching(/^selection_\d{6}_1\.png$/),
      expect.stringMatching(/^background_\d{6}\.png$/),
    ]),
  );
});
