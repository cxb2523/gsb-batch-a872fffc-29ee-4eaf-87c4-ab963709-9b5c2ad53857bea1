import { expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { rest, THUMB_SIZES } from '@sakkan/shared';
import { test } from './fixture.js';

test('rev, lock, archive/restore, durable undo/redo and branch after undo', async ({ f }) => {
  const w = await f.success('createWork', {}, {}),
    p = { id: w.id };
  const item = await f.success('createItem', p, { kind: 'note' }),
    i = { ...p, item_id: item.id };
  const moved = await f.success('patchItem', i, { x: 300, y: 150, rev: item.rev });
  const conflict = await f.call('patchItem', i, { x: 2, rev: item.rev });
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json()).toEqual({ latest: moved });
  const locked = await f.success('patchItem', i, { locked: true, rev: moved.rev });
  expect((await f.call('patchItem', i, { rev: locked.rev, y: 99 })).statusCode).toBe(423);
  expect((await f.call('archiveItem', i)).statusCode).toBe(423);
  await f.success('patchItem', i, { locked: false, rev: locked.rev });
  await f.success('archiveItem', i);
  expect((await f.success('getWork', p)).items).toEqual([]);
  f.works.get(w.id).close();
  expect((await f.success('undo', p)).applied).toBe(true);
  expect((await f.success('getWork', p)).items[0].x).toBe(300);
  await f.success('redo', p);
  expect((await f.success('getWork', p)).items).toEqual([]);
  await f.success('restoreItem', i);
  await f.success('undo', p);
  await f.success('createItem', p, { kind: 'group' });
  expect((await f.success('redo', p)).applied).toBe(false);
});
test('4K upload deduplicates original, renders both thumbnails; rename, cover, versions', async ({ f }) => {
  const w = await f.success('createWork', {}, { title: 'original' }),
    p = { id: w.id };
  const png = await sharp({ create: { width: 3840, height: 2160, channels: 3, background: '#336699' } })
    .png()
    .toBuffer();
  const a = await f.upload(w.id, png, '酒杯.png');
  expect(a.statusCode, a.body).toBe(200);
  const { item, version } = rest.upload.response.parse(a.json()),
    i = { ...p, item_id: item.id },
    b = { ...p, sha: version.blob_sha };
  expect((await f.upload(w.id, png, 'another.png')).statusCode).toBe(200);
  await f.thumbs.drain();
  expect(readdirSync(f.env.thumbs).sort()).toEqual(THUMB_SIZES.map((s) => `${b.sha}_${s}.webp`).sort());
  for (const size of THUMB_SIZES) {
    const response = await f.call('getThumb', { ...b, size });
    expect(response.statusCode, response.body).toBe(200);
    expect(await sharp(response.rawPayload).metadata()).toMatchObject({ width: size, format: 'webp' });
  }
  const db = f.works.get(w.id).db;
  expect(db.prepare('SELECT rel_path FROM files WHERE sha=?').get(b.sha)?.rel_path).toBe('images/image_v1.png');
  // A work copied from an older Windows install must still open on any OS.
  db.prepare('UPDATE files SET rel_path=? WHERE sha=?').run('images\\image_v1.png', b.sha);
  await f.success('patchWork', p, { title: 'renamed' });
  expect(readdirSync(join(f.env.root, w.folder, 'images'))).toEqual(['image_v1.png']);
  expect((await f.call('getBlob', b)).rawPayload.equals(png)).toBe(true);
  const ranged = await f.inject({ url: `/api/works/${w.id}/blobs/${b.sha}`, headers: { range: 'bytes=2-8' } });
  expect(ranged.statusCode).toBe(206);
  expect(ranged.headers['content-range']).toBe(`bytes 2-8/${png.length}`);
  expect(ranged.rawPayload).toEqual(png.subarray(2, 9));
  const { id, item_id, num, created_at, created_by, poster_sha, ...fields } = version;
  const v2 = await f.success('createVersion', i, { ...fields, parent_version_id: id });
  expect((await f.success('listVersions', i)).map((v) => v.num)).toEqual([1, 2]);
  const current = (await f.success('getWork', p)).items.find((x) => x.id === item.id)!;
  const old = await f.success('patchItem', i, { rev: current.rev, current_version_id: id });
  expect(old.current_version_id).toBe(id);
  await f.success('undo', p);
  expect((await f.success('getWork', p)).items.find((x) => x.id === item.id)?.current_version_id).toBe(v2.id);
  const cover = await f.inject({
    method: 'PUT',
    url: `/api/works/${w.id}/cover`,
    headers: { 'content-type': 'image/png' },
    payload: png,
  });
  expect(cover.statusCode, cover.body).toBe(200);
  expect(await sharp((await f.call('getCover', p)).rawPayload).metadata()).toMatchObject({
    width: 480,
    format: 'webp',
  });
  expect((await f.success('listWorks'))[0].has_cover).toBe(true);
  expect((await f.call('upload', p, { kind: 'url', url: 'http://127.0.0.1/private.png' })).statusCode).toBe(400);
});
