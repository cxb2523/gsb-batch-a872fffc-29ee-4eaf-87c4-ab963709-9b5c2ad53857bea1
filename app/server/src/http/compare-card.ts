import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { isPsd, mediaKind, titleOf, versionSchema, type Actor, type RequestOf } from '@sakkan/shared';
import { backdrop, buildCompareHtml, toolbarHeight } from '../blobs/compare-html.js';
import { psdJob } from '../blobs/psd-composite.js';
import { filePath, fileRecord, imagePixelLimit, putFile, withStagedFile, type Thumbnails } from '../blobs/store.js';
import { authorize } from '../db/permissions.js';
import { withMessageFiles } from '../db/message-files.js';
import { placeItemInStep } from '../db/canvas.js';
import { Step } from '../db/history.js';
import { emptyRight } from '../db/copies.js';
import { decode, getItem } from '../db/records.js';
import type { Catalog, WorkHandle } from '../works/catalog.js';
import { fail, localClock } from '../works/paths.js';
import { register } from './register.js';

type Input = RequestOf<'createCompareCard'>['body'];
const extensions = new Map(
  Object.entries({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'image/tiff': 'tif',
  }),
);
function live(h: WorkHandle, id: string) {
  const item = getItem(h.db, h.id, id);
  if (item.archived_at) fail(404, '找不到對比物件');
  return item;
}
function versionOf(h: WorkHandle, side: Input['left']) {
  const row = h.db.prepare('SELECT * FROM versions WHERE id=? AND item_id=?').get(side.version_id, side.item_id);
  return versionSchema.parse(decode(row ?? fail(404, '找不到這個物件的對比版本')));
}
function resolveSide(h: WorkHandle, side: Input['left']) {
  const item = live(h, side.item_id);
  const v = versionOf(h, side),
    psd = isPsd(v.media_json);
  if (!psd && (!extensions.has(v.mime) || mediaKind(item, v) !== 'image'))
    fail(400, '對比只支援靜態點陣圖片或 PSD 預覽圖');
  const file = fileRecord(h, psd ? (v.poster_sha ?? fail(400, 'PSD 尚無預覽圖')) : v.blob_sha);
  const ext = extensions.get(file.mime);
  if (!ext || (psd ? file.mime !== 'image/png' : v.mime !== file.mime)) fail(400, '無法讀取對比版本的圖片');
  const path = filePath(h, file);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) fail(404, '找不到對比圖片原檔');
  return { path, ext, label: `${titleOf(item)} · v${v.num}` };
}
const raster = (path: string) => sharp(path, { limitInputPixels: imagePixelLimit });
async function bundleSide(dir: string, key: 'left' | 'right', side: ReturnType<typeof resolveSide>) {
  let src = `${key}.${side.ext}`;
  const path = join(dir, src);
  await copyFile(side.path, path);
  const {
    autoOrient: { width, height },
  } = await raster(path)
    .metadata()
    .catch(() => fail(400, '無法讀取對比圖片'));
  if (side.ext === 'tif') {
    // Chromium doesn't decode TIFF. Keep the original and supply a lossless full-size local rendering.
    src = `${key}.png`;
    await raster(path).autoOrient().png().toFile(join(dir, src));
  }
  return { label: side.label, src, path, width, height };
}
type Picture = Awaited<ReturnType<typeof bundleSide>>;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
async function splitPoster(a: Picture, b: Picture, base: Picture, w: number, h: number) {
  const width = Math.min(1280, w * 2),
    height = Math.round((width * h) / w),
    mid = Math.floor(width / 2);
  // Preserve the same registration within the common reference frame as the interactive canvas.
  const scale = Math.min(width / base.width, height / base.height);
  const bw = Math.max(1, Math.round(base.width * scale)),
    bh = Math.max(1, Math.round(base.height * scale));
  async function half(img: Picture, left: number, right: number) {
    const frame = await raster(img.path)
      .autoOrient()
      .resize(bw, bh, { fit: 'contain', background: backdrop })
      .flatten({ background: backdrop })
      .png()
      .toBuffer();
    const x = Math.floor((width - bw) / 2),
      start = Math.max(x, left),
      end = Math.min(x + bw, right);
    if (end <= start) return [];
    const input = await sharp(frame)
      .extract({ left: start - x, top: 0, width: end - start, height: bh })
      .png()
      .toBuffer();
    return [{ input, left: start, top: Math.floor((height - bh) / 2) }];
  }
  const left = await half(a, 0, mid),
    right = await half(b, mid, width);
  const divider = { create: { width: 2, height, channels: 4 as const, background: '#f2f5fc' } };
  return sharp({ create: { width, height, channels: 3, background: backdrop } })
    .composite([...left, ...right, { left: mid - 1, top: 0, input: divider }])
    .png()
    .toBuffer();
}
async function createCard(
  h: WorkHandle,
  body: Input,
  dir: string,
  thumbs?: Thumbnails,
  actor: Actor = 'user',
  signal?: AbortSignal,
) {
  const left = resolveSide(h, body.left),
    right = resolveSide(h, body.right);
  const anchorId = body.anchor_item_id ?? body.left.item_id;
  live(h, anchorId);
  const a = await bundleSide(dir, 'left', left),
    b = await bundleSide(dir, 'right', right);
  const base = a.width * a.height >= b.width * b.height ? a : b;
  const w = clamp(base.width, 480, 760),
    height = clamp(Math.round((w * base.height) / base.width) + toolbarHeight, 320, 760);
  await writeFile(join(dir, 'index.html'), buildCompareHtml(a, b), 'utf8');
  const poster = await splitPoster(a, b, base, w, height).catch(() => fail(400, '無法製作圖片對比預覽'));
  const { width: pw, height: ph } = await sharp(poster).metadata();
  const { item, version } = await withStagedFile(
    h,
    { directory: dir },
    { kind: 'page', clock: localClock() },
    (publish) =>
      withMessageFiles(h, (notify, pending) => {
        // Both the page and its poster must exist, or neither should appear on the canvas.
        signal?.throwIfAborted();
        authorize(h, actor, 'place');
        live(h, body.left.item_id);
        live(h, body.right.item_id);
        const anchor = live(h, anchorId),
          x = emptyRight(h, { ...anchor, w, h: height, rotation: 0 }, anchor);
        const { file, meta } = publish();
        const shot = putFile(
          h,
          poster,
          { kind: 'poster', clock: localClock() },
          { mime: 'image/png', ext: 'png', width: pw, height: ph },
          pending,
        );
        const step = new Step(h, actor, notify, 'place');
        const { item, version } = placeItemInStep(step, file, {
          x,
          y: anchor.y,
          w,
          design: { width: w, height },
          media_json: meta.media_json,
          title: body.title ?? `對比 · ${a.label} vs ${b.label}`,
        });
        h.db.prepare('UPDATE versions SET poster_sha=? WHERE id=?').run(shot.sha, version.id);
        const updated = { ...version, poster_sha: shot.sha };
        notify({ type: 'version.updated', payload: updated });
        step.finish();
        return { item, version: updated };
      }),
    { w, h: height },
  );
  thumbs?.enqueue(h, fileRecord(h, version.poster_sha));
  return { item, version };
}
export async function createCompareCard(
  h: WorkHandle,
  body: Input,
  thumbs?: Thumbnails,
  actor: Actor = 'user',
  signal?: AbortSignal,
) {
  authorize(h, actor, 'place');
  const dir = mkdtempSync(join(tmpdir(), 'sakkan-compare-'));
  h.pending++;
  try {
    return await psdJob(() => createCard(h, body, dir, thumbs, actor, signal), signal);
  } finally {
    h.pending--;
    rmSync(dir, { recursive: true, force: true });
  }
}
export function compareCardRoutes(app: FastifyInstance, works: Catalog, thumbs: Thumbnails) {
  register(app, 'createCompareCard', ({ params, body }) => createCompareCard(works.get(params.id), body, thumbs));
}
