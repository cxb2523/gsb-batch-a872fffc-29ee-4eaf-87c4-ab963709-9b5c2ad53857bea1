import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect } from 'vitest';
import { DEFAULT_DISPLAY_SETTINGS, rest } from '@sakkan/shared';
import { test } from './fixture.js';
import { png } from './discussion-fixture.js';
import { mp4 } from './video-fixture.js';

const missing = '0'.repeat(26);

test('124: failed source lookup and a failed place transaction leave no file or history; corrected frames can retry', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id),
    video = rest.upload.response.parse((await f.upload(id, mp4(), 'clip.mp4')).json());
  const frame = await png(4, 2, 'red');
  const state = () => ({
    files: h.db.prepare('SELECT sha FROM files ORDER BY sha').all(),
    images: readdirSync(join(h.dir, 'images')).sort(),
    temp: readdirSync(h.dir).filter((name) => name.endsWith('.tmp')),
    history: h.db.prepare('SELECT id FROM history ORDER BY id').all(),
    items: h.db.prepare('SELECT id FROM items ORDER BY id').all(),
  });
  const capture = (source_version_id: string) =>
    f.upload(id, frame, 'frame.png', 'clipboard', { source_version_id, at_sec: '0' });
  const before = state();
  expect((await capture(missing)).statusCode).toBe(400);
  expect(state()).toEqual(before);
  h.db.exec("CREATE TEMP TRIGGER fail_place BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
  expect((await capture(video.version.id)).statusCode).toBe(500);
  expect(state()).toEqual(before);
  h.db.exec('DROP TRIGGER fail_place');
  const response = await capture(video.version.id);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().item).toMatchObject({ x: video.item.x + video.item.w + 24, y: video.item.y });
  const saved = state();
  expect(saved.images.length).toBe(before.images.length + 1);
  expect((await capture(missing)).statusCode).toBe(400);
  expect(state()).toEqual(saved); // The failed duplicate did not retract the successfully shared original.
});

test.for(['file', 'clipboard'])(
  '177: multipart %s is created at its destination, one history step before undo/redo',
  async (kind, { f }) => {
    const { id } = await f.success('createWork', {}, {}),
      params = { id };
    const bytes = await sharp({ create: { width: 4, height: 7, channels: 3, background: 'red' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const response = await f.upload(id, bytes, 'art.jpg', kind, { x: '-27.5', y: '0' }, 'image/jpeg');
    expect(response.statusCode, response.body).toBe(200);
    const { item, version } = rest.upload.response.parse(response.json());
    const geometry = { x: -27.5, y: 0, w: 7, h: 4 };
    expect(item).toMatchObject(geometry);
    expect(version).toMatchObject({ width: 4, height: 7 });
    const steps = await f.success('listHistory', params);
    expect(steps).toHaveLength(1);
    expect(steps[0].item_ids).toEqual([item.id]);
    const created = f.works.get(id).db.prepare("SELECT payload_json FROM events WHERE type='item.created'").get()!;
    expect(JSON.parse(String(created.payload_json))).toMatchObject(geometry);
    await f.success('undo', params);
    expect((await f.success('getWork', params)).items).toHaveLength(0);
    await f.success('redo', params);
    expect((await f.success('getWork', params)).items[0]).toMatchObject({ id: item.id, ...geometry });
    const bad = await f.upload(id, bytes, 'art.jpg', kind, { x: ' ', y: '0' }, 'image/jpeg');
    expect(bad.statusCode).toBe(400);
    expect(await f.success('listHistory', params)).toHaveLength(1);
  },
);

test('185/198: concurrent PATCHes merge only named switches and input IDs, preserving unknowns and empty arrays on disk', async ({
  f,
}) => {
  const save = (body: unknown) => f.success('patchSettings', {}, body);
  const key = { type: 'key', key: 'KeyJ', ctrl: false, shift: false, alt: false, meta: false };
  await save({ inputs: { future: [key], undo: [key], duplicate: [key] } });
  await Promise.all([
    save({ inputs: { undo: [] }, snap: { grid: true } }),
    save({ inputs: { duplicate: null, download: [key] }, snap: { guides: false } }),
  ]);
  const saved = {
    ...DEFAULT_DISPLAY_SETTINGS,
    user_name: 'User',
    avatars: {},
    new_mark: 'click',
    inputs: { future: [key], undo: [], download: [key] },
    snap: { guides: false, grid: true },
  };
  expect(await f.success('getSettings')).toEqual(saved);
  expect(JSON.parse(readFileSync(join(f.env.platform, 'settings.json'), 'utf8'))).toEqual(saved);
});

test('224: an empty Markdown original round-trips with its content type; an empty PNG upload is rejected', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const empty = Buffer.alloc(0);
  const response = await f.upload(id, empty, 'draft.md', 'file', {}, 'application/octet-stream');
  expect(response.statusCode, response.body).toBe(200);
  const downloaded = await f.call('downloadItem', { id, item_id: response.json().item.id });
  expect(downloaded.statusCode).toBe(200);
  expect(downloaded.headers['content-type']).toMatch(/^text\/markdown/);
  expect(downloaded.rawPayload).toEqual(empty);
  expect((await f.upload(id, empty, 'bad.png')).statusCode).toBe(400);
});

test('216: new versions use the stored MIME to validate design size while legacy HTML stays readable', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const uploaded = await f.upload(id, Buffer.from('<p>draft</p>'), 'a.html', 'file', {}, 'text/html');
  const { item, version } = rest.upload.response.parse(uploaded.json());
  const params = { id, item_id: item.id };
  f.works.get(id).db.prepare('UPDATE versions SET width=NULL,height=NULL WHERE id=?').run(version.id);
  const body = {
    blob_sha: version.blob_sha,
    mime: 'image/png',
    parent_version_id: null,
    source_tool: null,
    gen_meta_json: null,
    width: null,
    height: null,
  };
  const rejected = await f.call('createVersion', params, body);
  expect(rejected.statusCode).toBe(400);
  expect(rejected.json().reason).toContain('設計寬高');
  expect(await f.success('listVersions', params)).toEqual([{ ...version, width: null, height: null }]);
  expect(await f.success('listHistory', { id })).toHaveLength(1);
  expect(await f.success('createVersion', params, { ...body, width: 320, height: 240 })).toMatchObject({
    num: 2,
    mime: 'text/html',
    width: 320,
    height: 240,
  });
});

test('225: REST copies the selected source version’s own poster only within the same work and for the same SHA', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {}),
    other = await f.success('createWork', {}, {});
  const movie = mp4();
  const upload = async (work: string) => rest.upload.response.parse((await f.upload(work, movie, 'a.mp4')).json());
  const a = await upload(id),
    b = await upload(id),
    foreign = await upload(other.id);
  const put = (item_id: string, version_id: string, payload: Buffer) =>
    f.inject({
      method: 'PUT',
      url: `/api/works/${id}/items/${item_id}/versions/${version_id}/poster`,
      headers: { 'content-type': 'image/png' },
      payload,
    });
  const first = (await put(a.item.id, a.version.id, await png(3, 3, 'red'))).json();
  const second = (await put(b.item.id, b.version.id, await png(3, 3, 'blue'))).json();
  expect(first.poster_sha).toEqual(expect.any(String));
  expect(second.poster_sha).toEqual(expect.any(String));
  expect(second.poster_sha).not.toBe(first.poster_sha);
  const copy = await f.success('createItem', { id }, { kind: 'video' }),
    params = { id, item_id: copy.id };
  const body = {
    blob_sha: a.version.blob_sha,
    width: 640,
    height: 360,
    mime: 'video/mp4',
    parent_version_id: null,
    source_tool: null,
    gen_meta_json: null,
  };
  const copied = await f.success('createVersion', params, { ...body, copy_from_version_id: b.version.id });
  expect(copied.poster_sha).toBe(second.poster_sha);
  for (const extra of [
    { poster_sha: first.poster_sha },
    { poster_sha: null },
    { copy_from_version_id: foreign.version.id },
    { blob_sha: first.poster_sha, copy_from_version_id: a.version.id },
  ])
    expect((await f.call('createVersion', params, { ...body, ...extra })).statusCode).toBe(400);
  expect((await f.success('createVersion', params, body)).poster_sha).toBeNull();
});
