import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { maxBytes } from './download.js';
import { inspectMediaFile, maxVideoBytes, type DetectedMedia } from './media.js';
import { stagePsd, withReadyPsd, workPsdBudget } from './psd-parse.js';
import { stageFile } from './stage.js';
import { maxPageBytes, singlePage, stagePage } from './pages.js';
import { markdownMeta, markdownTooLarge, maxMarkdownBytes, stageMarkdown } from './markdown.js';
import { basename, dirname, join, posix } from 'node:path';
import sharp from 'sharp';
import {
  PSD_BUDGET_MESSAGES,
  THUMB_SIZES,
  fileSchema,
  isMarkdownFile,
  isPsd,
  isPsdFile,
  psdBudget,
  versionSchema,
  type FileRecord,
} from '@sakkan/shared';
import { insert, now, decode } from '../db/records.js';
import { mutation } from '../db/events.js';
import { directPath, diskName, fail, localClock, type ImageName } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';

export const imagePixelLimit = 80_000_000;
const formats: Record<string, [string, string]> = {
  png: ['image/png', 'png'],
  jpeg: ['image/jpeg', 'jpg'],
  webp: ['image/webp', 'webp'],
  gif: ['image/gif', 'gif'],
  avif: ['image/avif', 'avif'],
  tiff: ['image/tiff', 'tif'],
};
const pngEndChunk = Buffer.from('0000000049454e44ae426082', 'hex');
export function fileRecord(h: WorkHandle, sha: string) {
  return fileSchema.parse(h.db.prepare('SELECT * FROM files WHERE sha=?').get(sha) ?? fail(404, '找不到原圖'));
}
export function filePath(h: WorkHandle, file: FileRecord) {
  return storedPath(h, file.rel_path);
}
export function storedPath(h: WorkHandle, relative: string) {
  const parts = relative.split(/[\\/]/);
  if (parts.length !== 2 || !['images', 'selections', 'pages'].includes(parts[0])) fail(400, '圖片路徑無效');
  return directPath(directPath(h.dir, parts[0]), parts[1]);
}
type ImageMetadata = Awaited<ReturnType<typeof inspectImage>>;
async function inspectImage(buffer: Uint8Array) {
  const image = sharp(buffer, { limitInputPixels: imagePixelLimit });
  const meta = await image.metadata().catch(() => fail(400, '無法讀取圖片'));
  const format = formats[meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : meta.format];
  if (!format || !meta.width || !meta.height || meta.width * meta.height > imagePixelLimit)
    fail(400, '圖片格式或大小不支援');

  return { mime: format[0], ext: format[1], width: meta.width, height: meta.height };
}
function hasPngEnd(bytes: Uint8Array) {
  return Buffer.from(bytes.subarray(-pngEndChunk.length)).equals(pngEndChunk);
}
export async function cleanScreenshot(input: Buffer) {
  const meta = await inspectImage(input);
  if (meta.mime !== 'image/png' || !hasPngEnd(input)) fail(400, '選區截圖需要完整的 PNG 圖片');
  const bytes = await sharp(input, { limitInputPixels: imagePixelLimit })
    .png()
    .toBuffer()
    .catch(() => fail(400, '無法讀取選區截圖'));
  return { bytes, meta };
}
export type PendingFiles = Map<string, string>;
type Staged = Awaited<ReturnType<typeof stageFile>>;
type SourceDetails = { filename: string; mime?: string; sourcePath?: string };
export type MediaSource =
  ({ stream: Readable } & SourceDetails) | { directory: string } | ({ staged: Staged } & SourceDetails);
type Design = { w?: number; h?: number; csp_domains?: string[] };
export function uploadLimit(head: Buffer, { filename, mime }: SourceDetails, psdMaxMb?: number) {
  if (isMarkdownFile(filename, mime)) return maxMarkdownBytes;
  if (head.toString('latin1', 0, 4) === '8BPS' || isPsdFile(filename, mime)) return psdBudget(psdMaxMb).maxFileBytes;
  if (
    head.toString('hex', 0, 4) === '1a45dfa3' ||
    (head.toString('latin1', 4, 8) === 'ftyp' &&
      !['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1'].includes(head.toString('latin1', 8, 12)))
  )
    return maxVideoBytes;
  if (/\.html?$/i.test(filename) || mime?.split(';', 1)[0].trim().toLowerCase() === 'text/html') return maxPageBytes;
  return maxBytes;
}
export async function stageUpload(h: WorkHandle, stream: Readable, details: SourceDetails) {
  const path = tempPath(join(h.dir, 'upload'));
  const source = stream[Symbol.asyncIterator]();
  try {
    // Keep the original chunks for staging. Only copy the magic bytes for classification.
    const first: Buffer[] = [];
    const head = Buffer.alloc(26);
    let length = 0;
    while (length < head.length) {
      const next = await source.next();
      if (next.done) break;
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      if (!chunk.length) continue;
      first.push(chunk);
      length += chunk.copy(head, length);
    }
    const { psdMaxMb } = workPsdBudget(h);
    const prefix = head.subarray(0, length);
    const isPsdUpload = prefix.toString('latin1', 0, 4) === '8BPS' || isPsdFile(details.filename, details.mime);
    const limit = uploadLimit(prefix, details, psdMaxMb);
    async function* chunks() {
      yield* first;
      first.length = 0;
      yield* source;
    }
    return await stageFile(
      Readable.from(chunks()),
      path,
      limit,
      limit === maxMarkdownBytes
        ? markdownTooLarge
        : isPsdUpload
          ? () => fail(413, `${PSD_BUDGET_MESSAGES.file}（目前上限 ${psdMaxMb} MB）`)
          : undefined,
    );
  } catch (e) {
    stream.destroy();
    rmSync(path, { force: true });
    throw e;
  } finally {
    await source.return?.();
  }
}
type StoredMedia = { file: FileRecord; meta: DetectedMedia };
type Publish = () => StoredMedia;
type OnStaged<T> = (publish: Publish) => T extends PromiseLike<unknown> ? never : T;
type Content = { sha: string; bytes: number; source: Uint8Array | string };

async function storeMedia<T>(h: WorkHandle, input: MediaSource, name: ImageName, run: OnStaged<T>, design?: Design) {
  const markdown = !('directory' in input) && isMarkdownFile(input.filename, input.mime);
  const staged =
    'directory' in input
      ? await stagePage(h.dir, input.directory)
      : 'staged' in input
        ? input.staged
        : await stageUpload(h, input.stream, input);
  let stored = staged;
  try {
    let meta: DetectedMedia;
    if (markdown) {
      const { bundle, domains } = await stageMarkdown(h.dir, staged, input.sourcePath, design?.csp_domains);
      stored = bundle;
      meta = markdownMeta(
        Math.max(1, Math.round(design?.w ?? 800)),
        design?.h === undefined ? undefined : Math.max(1, Math.round(design.h)),
        domains,
      );
    } else {
      meta =
        'directory' in input
          ? { mime: 'text/html', width: 1280, height: 800, media_json: { csp_domains: [] } }
          : await inspectMediaFile(staged.path, input.filename, workPsdBudget(h).psdMaxMb);
      if (meta.mime === 'text/html') {
        if (!('directory' in input)) stored = singlePage(h.dir, staged);
        meta.width = design?.w ?? 1280;
        meta.height = design?.h ?? 800;
        meta.media_json = { csp_domains: design?.csp_domains ?? [] };
      }
    }
    if (isPsd(meta.media_json)) {
      const content = { sha: stored.sha, bytes: stored.bytes, source: stored.path };
      return await stagePsd(h, stored.path, stored.sha, (d) =>
        useStaged(
          h,
          imageContent(d.poster),
          { mime: 'image/png', width: d.meta.width, height: d.meta.height, media_json: null },
          'png',
          { kind: 'poster', clock: localClock() },
          (publishPoster) =>
            withReadyPsd(h, stored.sha, d, publishPoster().file.sha, () =>
              useStaged(h, content, d.meta, d.meta.media_json.is_psb ? 'psb' : 'psd', name, run),
            ),
        ),
      );
    }
    if (meta.mime === 'text/html') name = { kind: 'page', clock: localClock() };
    const ext =
      Object.values(formats).find(([mime]) => mime === meta.mime)?.[1] ??
      { 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/svg+xml': 'svg', 'text/html': '' }[meta.mime] ??
      fail(400, '格式無效');
    return useStaged(h, { sha: stored.sha, bytes: stored.bytes, source: stored.path }, meta, ext, name, run);
  } finally {
    rmSync(stored.path, { recursive: true, force: true });
    if (staged !== stored) rmSync(staged.path, { force: true });
  }
}
function imageContent(buffer: Uint8Array): Content {
  return { sha: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.byteLength, source: buffer };
}

// Stage/inspect asynchronously, then publish and consume synchronously. Call publish() inside the
// mutation when possible. Existing placeItem/addVersion start their own mutation: publish immediately
// before calling them in the same callback. A failed caller never has to delete shared content.
export async function withStagedFile<T>(
  h: WorkHandle,
  input: MediaSource | Uint8Array,
  name: ImageName,
  run: OnStaged<T>,
  design?: Design,
) {
  if (!(input instanceof Uint8Array)) return storeMedia(h, input, name, run, design);
  const m = await inspectImage(input);
  return useStaged(h, imageContent(input), { ...m, media_json: null }, m.ext, name, run);
}

function useStaged<T>(
  h: WorkHandle,
  content: Content,
  meta: DetectedMedia,
  ext: string,
  name: ImageName,
  run: OnStaged<T>,
) {
  let published: { file: FileRecord; added: boolean } | undefined;
  let active = true;
  try {
    return run(() => {
      if (!active) throw new Error('檔案提交已結束');
      published ??= commitFile(h, content, { ...meta, ext }, name);
      return { file: published.file, meta };
    });
  } catch (error) {
    if (published?.added) discardNewFile(h, published.file);
    throw error;
  } finally {
    active = false;
  }
}

// Prepared metadata lets a message commit its validated screenshots in the same synchronous SQLite transaction.
export function putFile(h: WorkHandle, source: MediaSource, name: ImageName, design?: Design): Promise<StoredMedia>;
export function putFile(h: WorkHandle, buffer: Uint8Array, name: ImageName): Promise<FileRecord>;
export function putFile(
  h: WorkHandle,
  buffer: Uint8Array,
  name: ImageName,
  meta: ImageMetadata,
  pending: PendingFiles,
): FileRecord;
export function putFile(
  h: WorkHandle,
  buffer: Uint8Array | MediaSource,
  name: ImageName,
  meta?: ImageMetadata | Design,
  pending?: PendingFiles,
) {
  if (!(buffer instanceof Uint8Array))
    return withStagedFile(h, buffer, name, (publish) => publish(), meta && !('mime' in meta) ? meta : undefined);
  if (meta && 'mime' in meta) return commitFile(h, imageContent(buffer), meta, name, pending).file;
  return withStagedFile(h, buffer, name, (publish) => publish().file);
}
function commitFile(
  h: WorkHandle,
  { sha, bytes, source }: Content,
  meta: ImageMetadata,
  name: ImageName,
  pending?: PendingFiles,
) {
  const hit = h.db.prepare('SELECT * FROM files WHERE sha=?').get(sha);
  if (hit) {
    const file = fileSchema.parse(hit);
    const path = filePath(h, file);
    if (!pending?.has(path)) {
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) {
        mkdirSync(dirname(path), { recursive: true });
        // Repair a previously registered file even if the *new* reference ultimately fails.
        publishTemp(path, source);
      } else if (file.mime === 'text/html' ? !info.isDirectory() : !info.isFile()) fail(409, '原檔路徑的檔案類型不符');
    }
    return { file, added: false };
  }
  const subdir = name.kind === 'selection' ? 'selections' : name.kind === 'page' ? 'pages' : 'images';
  const dir = directPath(h.dir, subdir);
  if (subdir !== 'images') mkdirSync(dir, { recursive: true });
  const input = { ...name, ext: meta.ext };
  let num = 1;
  let filename = diskName(input, num);
  const collation = process.platform === 'win32' ? 'COLLATE NOCASE' : '';
  const reserved = h.db.prepare(`SELECT 1 FROM files WHERE rel_path ${collation} IN (?, ?)`);
  while (
    existsSync(join(dir, filename)) ||
    pending?.has(join(dir, filename)) ||
    reserved.get(posix.join(subdir, filename), `${subdir}\\${filename}`)
  )
    filename = diskName(input, ++num);
  const record = fileSchema.parse({
    sha,
    rel_path: posix.join(subdir, filename),
    mime: meta.mime,
    bytes,
    width: meta.width,
    height: meta.height,
    created_at: now(),
  });
  const path = directPath(dir, filename);
  publishTemp(path, source, pending);
  try {
    insert(h.db, 'files', record);
  } catch (error) {
    rmSync(pending?.get(path) ?? path, { recursive: true, force: true });
    pending?.delete(path);
    throw error;
  }
  return { file: record, added: true };
}

function discardNewFile(h: WorkHandle, file: FileRecord) {
  // Publishing inside a rolled-back mutation already removed the row. Publishing before an existing
  // canvas API may require compensation; if COMMIT succeeded and only notification failed, keep it.
  const owner = h.db.prepare('SELECT sha FROM files WHERE rel_path=?').get(file.rel_path);
  if (owner) {
    if (owner.sha !== file.sha) return;
    const removed = h.db
      .prepare(
        `DELETE FROM files WHERE sha=$sha AND rel_path=$path
      AND NOT EXISTS (SELECT 1 FROM versions WHERE blob_sha=$sha OR poster_sha=$sha)
      AND NOT EXISTS (SELECT 1 FROM image_layers WHERE blob_sha=$sha)
      AND NOT EXISTS (SELECT 1 FROM selections WHERE screenshot_blob=$sha OR EXISTS
        (SELECT 1 FROM json_each(image_refs_json) WHERE value=$path))
      AND NOT EXISTS (SELECT 1 FROM agents WHERE avatar_blob=$sha)
      AND NOT EXISTS (SELECT 1 FROM works WHERE background_json->>'sha'=$sha)`,
      )
      .run({ $sha: file.sha, $path: file.rel_path });
    if (!removed.changes) return;
  }
  rmSync(filePath(h, file), { recursive: true, force: true });
}
export async function setPoster(h: WorkHandle, versionId: string, png: Uint8Array, itemId?: string) {
  const row = h.db.prepare('SELECT * FROM versions WHERE id=?').get(versionId);
  if (!row || (itemId && row.item_id !== itemId)) fail(404, '找不到版本');
  if (!['video/mp4', 'video/webm', 'text/html'].includes(String(row.mime))) fail(400, '只有影片和網頁能設定預覽圖');
  if (row.poster_sha) fail(409, '預覽圖已設定');
  const metadata = await inspectImage(png);
  if (metadata.mime !== 'image/png') fail(400, '預覽圖需要 PNG');
  if (!hasPngEnd(png)) fail(400, '預覽圖需要完整的 PNG');
  await sharp(png, { limitInputPixels: imagePixelLimit, failOn: 'warning' })
    .raw()
    .toBuffer()
    .catch(() => fail(400, '無法讀取預覽圖'));
  return useStaged(
    h,
    imageContent(png),
    { ...metadata, media_json: null },
    metadata.ext,
    { kind: 'poster', clock: localClock() },
    (publish) =>
      mutation(h, (notify) => {
        const { file } = publish();
        const changed = h.db
          .prepare('UPDATE versions SET poster_sha=? WHERE id=? AND poster_sha IS NULL')
          .run(file.sha, versionId);
        if (!changed.changes) fail(409, '預覽圖已設定');
        const updated = versionSchema.parse(decode(h.db.prepare('SELECT * FROM versions WHERE id=?').get(versionId)!));
        notify({ type: 'version.updated', payload: updated });
        return updated;
      }),
  );
}
export class Thumbnails {
  private jobs = new Map<string, Promise<Buffer>>();
  private waiting: (() => void)[] = [];
  private active = 0;
  constructor(private readonly cache: string) {}
  get(h: WorkHandle, file: FileRecord, size: (typeof THUMB_SIZES)[number]) {
    return this.getSize(file.sha, size, () => readFile(filePath(h, file)));
  }
  private async getSize(sha: string, size: (typeof THUMB_SIZES)[number], source: () => Promise<Buffer>) {
    const path = directPath(this.cache, diskName({ kind: 'thumb', sha, size }));
    try {
      return readFileSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const hit = this.jobs.get(path);
    if (hit) return hit;
    const job = this.render(path, size, source).finally(() => this.jobs.delete(path));
    this.jobs.set(path, job);
    return job;
  }
  enqueue(h: WorkHandle, file: FileRecord) {
    // Start the shared read only when a missing size has a render slot. Neither cache hits nor
    // queued uploads hold image buffers, and the last size to finish releases this closure.
    let bytes: Promise<Buffer> | undefined;
    const source = () => (bytes ??= readFile(filePath(h, file)));
    for (const size of THUMB_SIZES)
      void this.getSize(file.sha, size, source).catch(() => {
        /* GET retries failed jobs. */
      });
  }
  async drain() {
    await Promise.allSettled(this.jobs.values());
  }
  private async render(path: string, size: number, source: () => Promise<Buffer>) {
    if (this.active >= 4) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    try {
      const data = await sharp(await source(), { pages: 1 })
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp()
        .toBuffer();
      mkdirSync(this.cache, { recursive: true });
      publishTemp(path, data);
      return data;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
function tempPath(path: string) {
  return directPath(dirname(path), diskName({ kind: 'temp', filename: basename(path) }));
}
function publishTemp(path: string, source: Content['source'], pending?: PendingFiles) {
  // Streams and page bundles are already fully staged. For in-memory images, acquire an exclusive
  // file before cleanup takes ownership, including when the first write fails partway through.
  const tmp = typeof source === 'string' ? source : tempPath(path);
  const fd = typeof source === 'string' ? undefined : openSync(tmp, 'wx');
  try {
    if (fd !== undefined) {
      try {
        writeFileSync(fd, source);
      } finally {
        closeSync(fd);
      }
    }
    if (pending) pending.set(path, tmp);
    else renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
}
export async function cover(h: WorkHandle, png: Uint8Array) {
  const image = sharp(png, { limitInputPixels: imagePixelLimit });
  if ((await image.metadata().catch(() => fail(400, '封面需要 PNG 圖片'))).format !== 'png')
    fail(400, '封面需要 PNG 圖片');
  const bytes = await image
    .resize({ width: 480 })
    .webp()
    .toBuffer()
    .catch(() => fail(400, '無法讀取封面'));
  publishTemp(directPath(h.dir, 'cover.webp'), bytes);
}
