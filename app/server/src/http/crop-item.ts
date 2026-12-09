import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { mediaKind, titleOf, type RequestOf } from '@sakkan/shared';
import { applyCropMask, canvasImagePixels, canvasImageSource, sameImageContent } from '../blobs/canvas-image.js';
import { psdJob } from '../blobs/psd-composite.js';
import { imagePixelLimit, withStagedFile, type Thumbnails } from '../blobs/store.js';
import { placeItem } from '../db/canvas.js';
import { emptyRight } from '../db/copies.js';
import { liveItem } from '../db/item-writes.js';
import type { Catalog, WorkHandle } from '../works/catalog.js';
import { fail, localClock } from '../works/paths.js';
import { register } from './register.js';

type Body = RequestOf<'cropItem'>['body'];
const raster = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/tiff', 'image/gif']);
async function cropPixels(input: Buffer | string, rect: Body['rect'], mask: unknown) {
  // Sharp defaults to page 0 (including GIF). Bounds are always in the EXIF-oriented frame.
  const oriented = sharp(input, { limitInputPixels: imagePixelLimit }).autoOrient();
  const meta = await oriented.metadata().catch(() => fail(400, '無法讀取裁切圖片'));
  const { width, height } = meta.autoOrient;
  const left = Math.min(width - 1, Math.max(0, Math.round(rect.x * width))),
    top = Math.min(height - 1, Math.max(0, Math.round(rect.y * height))),
    cropW = Math.max(1, Math.min(width - left, Math.round(rect.w * width))),
    cropH = Math.max(1, Math.min(height - top, Math.round(rect.h * height)));
  // PNG defaults to 8-bit sRGB. Do not quantize 16-bit originals or discard their RGB profile.
  if (meta.depth === 'ushort') {
    const space = meta.space === 'grey16' ? 'grey16' : 'rgb16';
    oriented.pipelineColourspace(space).toColourspace(space);
  }
  if (meta.icc && meta.space !== 'cmyk') oriented.keepIccProfile();
  const region = { left, top, width: cropW, height: cropH };
  oriented.extract(region);
  await applyCropMask(oriented, mask, width, height, region);
  const bytes = await oriented
    .png()
    .toBuffer()
    .catch(() => fail(400, '無法裁切這張圖片'));
  return { width, cropW, cropH, bytes };
}
async function cropItem(h: WorkHandle, id: string, body: Body, thumbs: Thumbnails) {
  h.pending++;
  try {
    const item = liveItem(h, id),
      source = canvasImageSource(h, item),
      v = source.version;
    if (!source.doc && (!raster.has(v.mime) || (mediaKind(item, v) === 'animated' && v.mime !== 'image/gif')))
      fail(400, '裁切支援靜態點陣圖、GIF 首格或 PSD 圖層圖');
    const { width, cropW, cropH, bytes } = await psdJob(async () =>
      cropPixels(await canvasImagePixels(h, source), body.rect, item.data_json.soft_mask),
    );
    return await withStagedFile(h, bytes, { kind: 'paste', clock: localClock() }, (publish) => {
      const anchor = liveItem(h, id);
      if (anchor.rev !== item.rev || !sameImageContent(source, canvasImageSource(h, anchor)))
        fail(409, '裁切中的圖片已更新，請重試');
      const w = Math.max(24, anchor.w * (cropW / width)),
        outH = (w * cropH) / cropW;
      const { file } = publish();
      const result = placeItem(h, 'user', file, {
        x: emptyRight(h, { ...anchor, w, h: outH, rotation: 0 }, anchor),
        y: anchor.y,
        w,
        design: { width: cropW, height: cropH },
        title: body.title ?? `${titleOf(anchor)} · 裁切`,
      });
      thumbs.enqueue(h, file);
      return result;
    });
  } finally {
    h.pending--;
  }
}
export function cropItemRoutes(app: FastifyInstance, works: Catalog, thumbs: Thumbnails) {
  register(app, 'cropItem', ({ params, body }) => cropItem(works.get(params.id), params.item_id, body, thumbs));
}
