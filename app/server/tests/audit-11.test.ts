import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { expect, test as base, vi } from 'vitest';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { addVersion, placeItem } from '../src/db/canvas.js';
import { addLayer, changeLayer, composeLayers } from '../src/db/layers.js';
import { withMessageFiles } from '../src/db/message-files.js';
import {
  cleanScreenshot,
  cover,
  filePath,
  fileRecord,
  putFile,
  setPoster,
  Thumbnails,
  withStagedFile,
} from '../src/blobs/store.js';
import { png } from './discussion-fixture.js';
import { mp4 } from './video-fixture.js';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync) };
});
const test = base.extend<{ h: WorkHandle }>({
  h: async ({}, use) => {
    const root = mkdtempSync(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'sakkan-blobs-'));
    const catalog = new Catalog({ agentDir: root, root, platform: root, thumbs: join(root, 'thumbs') });
    try {
      await use(catalog.get(catalog.create().id));
    } finally {
      catalog.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
});
const name = { kind: 'upload', original: 'art.png' } as const;
const source = (bytes: string | Buffer, filename: string) => ({ stream: Readable.from([bytes]), filename });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const images = (h: WorkHandle) => readdirSync(join(h.dir, 'images')).sort();
const rows = (h: WorkHandle) => h.db.prepare('SELECT sha, rel_path FROM files ORDER BY rel_path').all();
async function video(h: WorkHandle) {
  const { file } = await putFile(h, source(mp4(), 'clip.mp4'), { kind: 'upload', original: 'clip.mp4' });
  return placeItem(h, 'user', file).version;
}

test('096/097: a missing original still reserves its name; a same-SHA stream restores the original bytes in place', async ({
  h,
}) => {
  const a = await png(8, 8, 'red'),
    b = await png(8, 8, 'blue');
  const first = await putFile(h, a, name);
  const original = filePath(h, first);
  unlinkSync(original);
  const other = await putFile(h, b, name);
  expect(other.rel_path).toBe('images/art_v2.png');
  expect(existsSync(original)).toBe(false);
  const { file } = await putFile(h, source(a, 'renamed.png'), { kind: 'upload', original: 'renamed.png' });
  expect(file).toEqual(first);
  expect(readFileSync(original)).toEqual(a);
  expect(readFileSync(filePath(h, other))).toEqual(b);
  expect(rows(h)).toHaveLength(2);
  expect(images(h)).toEqual(['art_v1.png', 'art_v2.png']);
});

test('096/103: a partial restoration never exposes an incomplete original or removes its existing row', async ({
  h,
}) => {
  const bytes = await png(6, 6, 'blue');
  const file = await putFile(h, bytes, name),
    path = filePath(h, file);
  unlinkSync(path);
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(writeFileSync).mockImplementationOnce((out) => {
    fs.writeFileSync(out, bytes.subarray(0, 1));
    expect(existsSync(path)).toBe(false);
    throw Error('short write');
  });
  await expect(putFile(h, bytes, name)).rejects.toThrow('short write');
  expect(images(h)).toEqual([]);
  expect(fileRecord(h, file.sha)).toEqual(file);
  expect(await putFile(h, bytes, name)).toEqual(file);
  expect(readFileSync(path)).toEqual(bytes);
});

test('096: rejects an occupied original path of the wrong type without deleting it', async ({ h }) => {
  const bytes = await png(4, 4, 'red');
  const record = await putFile(h, bytes, name),
    path = filePath(h, record);
  unlinkSync(path);
  mkdirSync(path);
  await expect(putFile(h, bytes, name)).rejects.toMatchObject({ statusCode: 409 });
  expect(readdirSync(path)).toEqual([]);
  expect(fileRecord(h, record.sha)).toEqual(record);
});

test('096: a missing page bundle is restored for existing references even if the new caller fails', async ({ h }) => {
  const text = '# document';
  const input = () => source(text, 'readme.md');
  const { file, meta } = await putFile(h, input(), name);
  placeItem(h, 'user', file, { media_json: meta.media_json });
  const path = filePath(h, file),
    html = readFileSync(join(path, 'index.html'));
  rmSync(path, { recursive: true });
  await expect(
    withStagedFile(h, input(), name, (publish) => {
      expect(publish().file).toEqual(file);
      throw Error('cancelled');
    }),
  ).rejects.toThrow('cancelled');
  expect(readFileSync(join(path, 'source.md'), 'utf8')).toBe(text);
  expect(readFileSync(join(path, 'index.html'))).toEqual(html);
  expect(readdirSync(join(h.dir, 'pages'))).toHaveLength(1);
  expect(readdirSync(h.dir).filter((n) => n.startsWith('pagetmp') || n.endsWith('.tmp'))).toEqual([]);
  expect(rows(h)).toHaveLength(1);
});

test('096: repeated pending screenshots share one temporary file; later repair is not undone by message rollback', async ({
  h,
}) => {
  const { bytes, meta } = await cleanScreenshot(await png(12, 8, 'blue'));
  const screenshot = { kind: 'selection', clock: '123456' } as const;
  const first = withMessageFiles(h, (_notify, pending) => {
    const a = putFile(h, bytes, screenshot, meta, pending);
    expect(putFile(h, bytes, screenshot, meta, pending)).toEqual(a);
    expect(pending.size).toBe(1);
    expect(existsSync(filePath(h, a))).toBe(false);
    return a;
  });
  const path = filePath(h, first);
  unlinkSync(path);
  expect(() =>
    withMessageFiles(h, (_notify, pending) => {
      expect(putFile(h, bytes, screenshot, meta, pending)).toEqual(first);
      expect(pending.size).toBe(0);
      throw Error('message rollback');
    }),
  ).toThrow('message rollback');
  expect(readFileSync(path)).toEqual(bytes);
});

test('101: a PNG with valid metadata and IEND but damaged IDAT cannot take the poster slot', async ({ h }) => {
  const v = await video(h),
    good = await png(18, 16, 'red'),
    bad = Buffer.from(good);
  const data = bad.indexOf('IDAT');
  expect(data).toBeGreaterThan(0);
  bad[data + 4] ^= 255;
  expect(await sharp(bad).metadata()).toMatchObject({ format: 'png', width: 18, height: 16 });
  await expect(setPoster(h, v.id, bad)).rejects.toMatchObject({ statusCode: 400 });
  expect(h.db.prepare('SELECT poster_sha FROM versions WHERE id=?').get(v.id)?.poster_sha).toBeNull();
  expect(rows(h)).toHaveLength(1);
  expect(images(h)).toHaveLength(1);
  expect((await setPoster(h, v.id, good)).poster_sha).toBe(digest(good));
});

test('102: two valid, different posters yield one update and no file or row from the loser', async ({ h }) => {
  const v = await video(h),
    bytes = await Promise.all(['red', 'blue'].map((color) => png(10, 8, color)));
  const posted = await Promise.allSettled(bytes.map((p) => setPoster(h, v.id, p)));
  const winner = posted.findIndex((r) => r.status === 'fulfilled');
  expect(winner).toBeGreaterThanOrEqual(0);
  expect(posted[1 - winner]).toMatchObject({ status: 'rejected', reason: { statusCode: 409 } });
  const sha = digest(bytes[winner]);
  expect(h.db.prepare('SELECT poster_sha FROM versions WHERE id=?').get(v.id)).toEqual({ poster_sha: sha });
  expect(readFileSync(filePath(h, fileRecord(h, sha)))).toEqual(bytes[winner]);
  expect(
    rows(h)
      .map((r) => r.sha)
      .sort(),
  ).toEqual([v.blob_sha, sha].sort());
  expect(images(h)).toHaveLength(2);
  expect(h.db.prepare("SELECT seq FROM events WHERE type='version.updated'").all()).toHaveLength(1);
});

test('102: a rejected conditional poster update preserves a previously registered duplicate', async ({ h }) => {
  const v = await video(h),
    bytes = await png(12, 8, 'green');
  const shared = await putFile(h, bytes, name);
  h.db.exec('CREATE TEMP TRIGGER occupied BEFORE UPDATE OF poster_sha ON versions BEGIN SELECT RAISE(IGNORE); END');
  await expect(setPoster(h, v.id, bytes)).rejects.toMatchObject({ statusCode: 409 });
  expect(fileRecord(h, shared.sha)).toEqual(shared);
  expect(readFileSync(filePath(h, shared))).toEqual(bytes);
});

async function partialWrite() {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(writeFileSync).mockImplementationOnce((path) => {
    fs.writeFileSync(path, Buffer.from([1]), { flag: 'wx' });
    throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
  });
}

test('103: a partial original or failed registration leaves no final file, temporary file, or file row', async ({
  h,
}) => {
  const bytes = await png(8, 8, 'red');
  await partialWrite();
  await expect(putFile(h, bytes, name)).rejects.toThrow('disk full');
  expect(images(h)).toEqual([]);
  expect(rows(h)).toEqual([]);
  h.db.exec("CREATE TEMP TRIGGER no_file BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT,'insert failed'); END");
  await expect(putFile(h, bytes, name)).rejects.toThrow('insert failed');
  expect(images(h)).toEqual([]);
  expect(rows(h)).toEqual([]);
  h.db.exec('DROP TRIGGER no_file');
  const file = await putFile(h, bytes, name);
  expect(readFileSync(filePath(h, file))).toEqual(bytes);
});

test('103: a short temporary cover write preserves the existing cover and removes partial output', async ({ h }) => {
  const bytes = await png(10, 8, 'red');
  await cover(h, bytes);
  const path = join(h.dir, 'cover.webp'),
    old = readFileSync(path),
    before = readdirSync(h.dir).sort();
  await partialWrite();
  await expect(cover(h, await png(10, 8, 'blue'))).rejects.toThrow('disk full');
  expect(readdirSync(h.dir).sort()).toEqual(before);
  expect(readFileSync(path)).toEqual(old);
});

test('119: deleting one cached thumbnail or its whole directory regenerates both sizes without restarting', async ({
  h,
}) => {
  const cache = join(h.root, 'cache', 'thumbs');
  mkdirSync(cache, { recursive: true });
  const thumbs = new Thumbnails(cache),
    file = await putFile(h, await png(12, 8, 'red'), name);
  const path = join(cache, `${file.sha}_320.webp`);
  const expected = await thumbs.get(h, file, 320);
  unlinkSync(path);
  expect(await thumbs.get(h, file, 320)).toEqual(expected);
  unlinkSync(path);
  rmdirSync(cache);
  const [small, large] = await Promise.all([thumbs.get(h, file, 320), thumbs.get(h, file, 1600)]);
  expect(small).toEqual(expected);
  expect(readFileSync(path)).toEqual(small);
  expect(readFileSync(join(cache, `${file.sha}_1600.webp`))).toEqual(large);
  expect(readdirSync(cache)).toHaveLength(2);
});

test('073: a changed base during layer load leaves no file or layer; a retry succeeds', async ({ h }) => {
  const file = await putFile(h, await png(16, 12, 'white'), name),
    { item, version } = placeItem(h, 'user', file);
  const before = images(h),
    beforeRows = rows(h);
  const bytes = await png(16, 12, 'blue');
  await expect(
    addLayer(
      h,
      'user',
      item.id,
      async () => {
        addVersion(h, 'user', item.id, {
          blob_sha: file.sha,
          mime: file.mime,
          width: file.width,
          height: file.height,
          parent_version_id: version.id,
          source_tool: null,
          gen_meta_json: null,
        });
        return bytes;
      },
      'blue',
    ),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(images(h)).toEqual(before);
  expect(rows(h)).toEqual(beforeRows);
  expect(h.db.prepare('SELECT id FROM image_layers').all()).toEqual([]);
  const { layer } = await addLayer(h, 'user', item.id, async () => bytes, 'blue');
  expect(existsSync(filePath(h, fileRecord(h, layer.blob_sha)))).toBe(true);
});

test('073: changing a layer while composing leaves only the originals; retry commits the new version', async ({
  h,
}) => {
  const base = await putFile(h, await png(24, 12, 'white'), name),
    { item } = placeItem(h, 'user', base);
  const { layer } = await addLayer(h, 'user', item.id, () => png(24, 12, 'red'), 'red');
  changeLayer(h, layer.id, { opacity: 0.5 });
  const before = images(h),
    beforeRows = rows(h);
  const composing = composeLayers(h, item.id);
  changeLayer(h, layer.id, { opacity: 0.25 });
  await expect(composing).rejects.toMatchObject({ statusCode: 409 });
  expect(images(h)).toEqual(before);
  expect(rows(h)).toEqual(beforeRows);
  expect(h.db.prepare('SELECT num FROM versions WHERE item_id=?').all(item.id)).toEqual([{ num: 1 }]);
  const next = await composeLayers(h, item.id);
  expect(next.num).toBe(2);
  expect(existsSync(filePath(h, fileRecord(h, next.blob_sha)))).toBe(true);
});

test('073: a late SQLite COMMIT failure removes the new layer original and its rolled-back row', async ({ h }) => {
  const base = await putFile(h, await png(12, 8, 'white'), name),
    { item } = placeItem(h, 'user', base);
  const before = images(h),
    beforeRows = rows(h),
    db = h.db,
    exec = db.exec.bind(db);
  const spy = vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') throw Error('commit failed');
    exec(sql);
  });
  try {
    await expect(addLayer(h, 'user', item.id, () => png(12, 8, 'red'), 'red')).rejects.toThrow('commit failed');
  } finally {
    spy.mockRestore();
  }
  expect(images(h)).toEqual(before);
  expect(rows(h)).toEqual(beforeRows);
  expect(h.db.prepare('SELECT id FROM image_layers').all()).toEqual([]);
});

test('shared import: cancellation before publication and a failed canvas write both release staged bundles', async ({
  h,
}) => {
  const input = () => source('# notes', 'source.md');
  await expect(
    withStagedFile(h, input(), name, () => {
      throw Error('cancelled');
    }),
  ).rejects.toThrow('cancelled');
  await expect(
    withStagedFile(h, input(), name, (publish) => {
      const { file, meta } = publish();
      expect(readFileSync(join(filePath(h, file), 'source.md'), 'utf8')).toBe('# notes');
      return placeItem(h, 'user', file, { media_json: meta.media_json, source_version_id: 'missing' });
    }),
  ).rejects.toThrow('找不到來源版本');
  expect(rows(h)).toEqual([]);
  expect(readdirSync(join(h.dir, 'pages'))).toEqual([]);
  expect(readdirSync(h.dir).filter((n) => n.startsWith('pagetmp') || n.endsWith('.tmp'))).toEqual([]);
});

test('shared import: a listener exception after a successful canvas commit preserves the referenced original', async ({
  h,
}) => {
  const bytes = await png(10, 6, 'blue');
  const off = h.observe(() => {
    throw Error('listener failed');
  });
  try {
    await expect(
      withStagedFile(h, source(bytes, 'art.png'), name, (publish) => placeItem(h, 'user', publish().file)),
    ).rejects.toThrow('listener failed');
  } finally {
    off();
  }
  const file = fileRecord(h, digest(bytes));
  expect(h.db.prepare('SELECT blob_sha FROM versions').all()).toEqual([{ blob_sha: file.sha }]);
  expect(readFileSync(filePath(h, file))).toEqual(bytes);
});
