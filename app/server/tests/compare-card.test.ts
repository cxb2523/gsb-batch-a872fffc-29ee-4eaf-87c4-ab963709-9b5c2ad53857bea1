import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { writePsdBuffer } from 'ag-psd';
import sharp from 'sharp';
import { rest, type Version } from '@sakkan/shared';
import { filePath, fileRecord } from '../src/blobs/store.js';
import { test as it, type TestEnv } from './fixture.js';
import { png } from './discussion-fixture.js';
vi.setConfig({ testTimeout: 30_000 });

async function upload(f: TestEnv, id: string, bytes: Buffer, name: string, x = 30, y = 60) {
  const r = await f.upload(id, bytes, name, 'file', { x: String(x), y: String(y) });
  expect(r.statusCode, r.body).toBe(200);
  return rest.upload.response.parse(r.json());
}
const side = (v: Version) => ({ item_id: v.item_id, version_id: v.id });
function path(f: TestEnv, id: string, sha: string) {
  const h = f.works.get(id);
  return filePath(h, fileRecord(h, sha));
}
it('places a self-contained full-res page for two images, with a real 50/50 PNG poster, as one undoable user step', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const warm = await png(910, 510, '#e99077'),
    cool = await png(910, 510, '#3968a1');
  const a = await upload(f, id, warm, 'before.png');
  const b = await upload(f, id, cool, 'after.png', 980, 90);
  const card = await f.success(
    'createCompareCard',
    { id },
    { left: side(a.version), right: side(b.version), anchor_item_id: b.item.id, title: '暮色試稿' },
  );
  const { item, version } = card;
  expect(item).toMatchObject({
    kind: 'html',
    x: b.item.x + b.item.w + 24,
    y: 90,
    w: 760,
    h: 464,
    data_json: { name: '暮色試稿' },
  });
  expect(version).toMatchObject({
    item_id: item.id,
    mime: 'text/html',
    width: item.w,
    height: item.h,
    poster_sha: expect.any(String),
    media_json: { csp_domains: [] },
  });
  const root = path(f, id, version.blob_sha);
  expect(readdirSync(root).sort()).toEqual(['index.html', 'left.png', 'right.png']);
  expect(readFileSync(join(root, 'left.png')).equals(warm)).toBe(true);
  expect(readFileSync(join(root, 'right.png')).equals(cool)).toBe(true);
  expect(readFileSync(join(root, 'index.html'), 'utf8')).not.toMatch(/\/api\/|https?:\/\//);
  const poster = await sharp(path(f, id, version.poster_sha!))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sample = (x: number) => {
    const off = (Math.floor(poster.info.height / 2) * poster.info.width + x) * poster.info.channels;
    return Array.from(poster.data.subarray(off, off + 3));
  };
  expect(poster.info.width).toBe(1280);
  expect([sample(200), sample(639), sample(640), sample(980)]).toEqual([
    [233, 144, 119],
    [242, 245, 252],
    [242, 245, 252],
    [57, 104, 161],
  ]);
  expect((await f.call('getThumb', { id, sha: version.poster_sha!, size: 320 })).statusCode).toBe(200);
  await f.success('undo', { id });
  const ids = async () => (await f.success('getWork', { id })).items.map((t) => t.id);
  expect(await ids()).toEqual(expect.arrayContaining([a.item.id, b.item.id]));
  expect(await ids()).not.toContain(item.id);
  await f.success('redo', { id });
  expect(await ids()).toContain(item.id);
});
it('compares two exact versions of one image, escaping labels including quotes and script delimiters', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const a = await upload(f, id, await png(30, 20, 'red'), 'a.png');
  const b = await upload(f, id, await png(30, 20, 'blue'), 'b.png');
  const { id: parent_version_id, item_id, num, poster_sha, created_at, created_by, ...fields } = a.version;
  const v2 = await f.success(
    'createVersion',
    { id, item_id },
    { ...fields, parent_version_id, blob_sha: b.version.blob_sha },
  );
  const page = await upload(f, id, Buffer.from('<p>new format</p>'), 'new.html');
  const v3 = await f.success(
    'createVersion',
    { id, item_id },
    {
      ...fields,
      parent_version_id: v2.id,
      mime: page.version.mime,
      blob_sha: page.version.blob_sha,
      media_json: page.version.media_json,
    },
  );
  const t = (await f.success('getWork', { id })).items.find((i) => i.id === item_id)!;
  expect(t.kind).toBe('html');
  const bad = '</script><img onerror=alert(1)>" &';
  await f.success('patchItem', { id, item_id }, { rev: t.rev, data_json: { name: bad } });
  const { item, version } = await f.success('createCompareCard', { id }, { left: side(a.version), right: side(v2) });
  expect(item.data_json.name).toBe(`對比 · ${bad} · v1 vs ${bad} · v2`);
  const html = readFileSync(join(path(f, id, version.blob_sha), 'index.html'), 'utf8');
  expect(html).not.toContain(bad);
  expect(html).toContain('&lt;/script&gt;&lt;img onerror=alert(1)&gt;&quot; &amp; · v1');
  expect((await f.success('listVersions', { id, item_id })).map((v) => v.id)).toEqual([
    parent_version_id,
    v2.id,
    v3.id,
  ]);
});
it('bundles the PSD composite, never its Photoshop source, and rejects a PSD without a poster', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray([129, 85, 44, 255]) };
  const psd = writePsdBuffer({
    width: 1,
    height: 1,
    children: [{ name: 'art', imageData: pixels }],
    imageData: pixels,
  });
  const a = await upload(f, id, psd, 'art.psd'),
    b = await upload(f, id, await png(20, 30, 'red'), 'b.png');
  const body = { left: side(a.version), right: side(b.version) };
  const { version } = await f.success('createCompareCard', { id }, body);
  const root = path(f, id, version.blob_sha);
  expect(readdirSync(root).sort()).toEqual(['index.html', 'left.png', 'right.png']);
  expect(readFileSync(join(root, 'left.png'))).toEqual(readFileSync(path(f, id, a.version.poster_sha!)));
  f.works.get(id).db.prepare('UPDATE versions SET poster_sha=NULL WHERE id=?').run(a.version.id);
  expect((await f.call('createCompareCard', { id }, body)).statusCode).toBe(400);
});
it('does not accept a non-raster, mismatched pair, another work, or an archived source or anchor', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {}),
    other = await f.success('createWork', {}, {});
  const a = await upload(f, id, await png(20, 20, 'red'), 'a.png'),
    b = await upload(f, id, await png(20, 20, 'blue'), 'b.png');
  const svg = await upload(
    f,
    id,
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>'),
    'vector.svg',
  );
  const html = await upload(f, id, Buffer.from('<p>page</p>'), 'page.html');
  const c = await upload(f, other.id, await png(20, 20, 'red'), 'a.png');
  const left = side(a.version),
    right = side(b.version),
    request = (data: unknown) => f.call('createCompareCard', { id }, data);
  for (const v of [svg, html]) expect((await request({ left: side(v.version), right })).statusCode).toBe(400);
  expect((await request({ left, right: { ...left, version_id: b.version.id } })).statusCode).toBe(404);
  expect((await request({ left, right: side(c.version) })).statusCode).toBe(404);
  expect((await request({ left, right, anchor_item_id: c.item.id })).statusCode).toBe(404);
  await f.success('archiveItem', { id, item_id: a.item.id });
  expect((await request({ left, right })).statusCode).toBe(404);
  expect((await request({ left: right, right, anchor_item_id: a.item.id })).statusCode).toBe(404);
  expect((await f.success('getWork', { id })).items.filter((t) => t.kind === 'html').map((t) => t.id)).toEqual([
    html.item.id,
  ]);
});
