import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { expect } from 'vitest';
import { filePath, putFile } from '../src/blobs/store.js';
import { placeItem } from '../src/db/canvas.js';
import { host, test, type TestEnv } from './fixture.js';

const itemUrl = (id: string, itemId: string, action: 'download' | 'reveal') =>
  `/api/works/${id}/items/${itemId}/${action}`;
async function image(f: TestEnv) {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id);
  const pixels = () => sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } });
  const original = await pixels().png().toBuffer();
  const jpeg = await pixels().jpeg().toBuffer();
  const { file } = await putFile(
    h,
    { stream: Readable.from([jpeg]), filename: '原圖.jpeg' },
    { kind: 'upload', original: '原圖.jpeg' },
  );
  const { item, version } = placeItem(h, 'user', file, { title: '原圖.jpeg' });
  return { id, h, item, version, original, jpeg, path: filePath(h, file) };
}

const unicode = '🌷圖'.repeat(43);
const names = [
  ['中文、非法字元、控制字元', `海<岸>:"/\\|?*\u0000\u001f\u007f\u0085`, '海岸'],
  ['過長的 Unicode 名稱', unicode, '🌷圖'.repeat(40)],
  ['空名稱', ' <> . ', '圖片'],
  ['保留名稱', 'NUL.圖', '_NUL.圖'],
  ['上傳的副檔名不重複', '立繪.JPEG', '立繪'],
  ['RFC 5987 保留符號', "圖!'()", "圖!'()"],
] as const;
for (const [label, name, stem] of names)
  test(`downloads an attachment: ${label}`, async ({ f }) => {
    const { id, item, jpeg } = await image(f);
    await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, data_json: { name } });
    const result = await f.inject({ url: itemUrl(id, item.id, 'download') });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.headers['content-type']).toBe('image/jpeg');
    expect(result.rawPayload).toEqual(jpeg);
    const disposition = String(result.headers['content-disposition']);
    expect(disposition).toMatch(/^attachment; .*filename\*=UTF-8''[A-Za-z0-9%_.~-]+$/);
    expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(`${stem}_v1.jpeg`);
  });

test('download and reveal use the current version, including after switching versions', async ({ f }) => {
  const { id, h, item, version, original, path } = await image(f);
  const file = await putFile(h, original, { kind: 'upload', original: 'next.png' });
  const params = { id, item_id: item.id };
  const next = await f.success('createVersion', params, {
    parent_version_id: version.id,
    blob_sha: file.sha,
    mime: file.mime,
    width: 2,
    height: 2,
    source_tool: null,
    gen_meta_json: null,
  });
  async function check(ext: string, num: number, path: string) {
    const downloaded = await f.inject({ url: itemUrl(id, item.id, 'download') });
    expect(downloaded.statusCode, downloaded.body).toBe(200);
    expect(decodeURIComponent(String(downloaded.headers['content-disposition']).split("UTF-8''")[1])).toBe(
      `原圖_v${num}.${ext}`,
    );
    const shown = await f.inject({ method: 'POST', url: itemUrl(id, item.id, 'reveal') });
    expect(shown.statusCode, shown.body).toBe(200);
    expect(f.revealed.at(-1)).toEqual({ path, select: true });
  }
  await check('png', 2, filePath(h, file));
  const { items } = await f.success('getWork', { id });
  await f.success('patchItem', params, { rev: items[0].rev, current_version_id: version.id });
  await check('jpeg', 1, path);
  expect(next.num).toBe(2);
});

test('downloads a single HTML file with original bytes and rejects a web folder with 400', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const html = Buffer.from('<p>網頁</p>');
  const uploaded = await f.upload(id, html, 'sketch.html');
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const single = uploaded.json().item.id;
  const h = f.works.get(id),
    dir = join(f.dir, 'source');
  await mkdir(dir);
  await writeFile(join(dir, 'index.html'), html);
  await writeFile(join(dir, 'style.css'), 'p {color:red}');
  const { file, meta } = await putFile(h, { directory: dir }, { kind: 'page', clock: '000000' });
  const { item } = placeItem(h, 'user', file, { media_json: meta.media_json });
  const open = await f.inject({ url: itemUrl(id, item.id, 'download') });
  expect(open.statusCode, open.body).toBe(400);
  expect(open.json().reason).toBe('網頁資料夾請用在資料夾中顯示');
  const saved = await f.inject({ url: itemUrl(id, single, 'download') });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.rawPayload).toEqual(html);
  expect(saved.headers['content-disposition']).toContain("filename*=UTF-8''sketch_v1.html");
  const { items } = await f.success('getWork', { id });
  expect(items.find((i) => i.id === item.id)?.current_version?.downloadable).toBe(false);
  expect(items.find((i) => i.id === single)?.current_version?.downloadable).not.toBe(false);
  const shown = await f.inject({ method: 'POST', url: itemUrl(id, item.id, 'reveal') });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(f.revealed.at(-1)).toEqual({ path: filePath(h, file), select: true });
});

test('item exports require authentication and reject invalid, archived, or versionless items', async ({ f }) => {
  const { id, item } = await image(f);
  for (const [action, method] of [
    ['download', 'GET'],
    ['reveal', 'POST'],
  ] as const) {
    const url = itemUrl(id, item.id, action);
    expect((await f.app.inject({ method, url, headers: { host } })).statusCode).toBe(401);
    expect((await f.inject({ method, url: itemUrl(id, 'invalid', action) })).statusCode).toBe(400);
  }
  const note = await f.success('createItem', { id }, { kind: 'note' });
  await f.success('archiveItem', { id, item_id: item.id });
  for (const [action, method] of [
    ['download', 'GET'],
    ['reveal', 'POST'],
  ] as const)
    for (const target of [note.id, item.id])
      expect((await f.inject({ method, url: itemUrl(id, target, action) })).statusCode).toBe(404);
  expect(f.revealed).toEqual([]);
});
