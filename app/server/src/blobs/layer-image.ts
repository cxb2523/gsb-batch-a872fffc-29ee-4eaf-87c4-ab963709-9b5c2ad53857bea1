import sharp, { type OverlayOptions } from 'sharp';
import type { ImageLayer, Selection } from '@sakkan/shared';
import { fail } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';
import { imagePixelLimit, filePath, fileRecord } from './store.js';
export type Region = NonNullable<Selection['norm_rect_json']>;
export function regionPixels(width: number, height: number, region?: Region) {
  const left = Math.min(width - 1, Math.floor((region?.x ?? 0) * width));
  const top = Math.min(height - 1, Math.floor((region?.y ?? 0) * height));
  return {
    left,
    top,
    width: region ? Math.max(1, Math.min(width, Math.ceil((region.x + region.w) * width)) - left) : width,
    height: region ? Math.max(1, Math.min(height, Math.ceil((region.y + region.h) * height)) - top) : height,
  };
}
export async function normalizeLayer(bytes: Buffer, base: string, region?: Region) {
  const image = sharp(bytes, { limitInputPixels: imagePixelLimit }).autoOrient();
  const { autoOrient: src } = await image.metadata().catch(() => fail(400, '無法讀取圖層圖片'));
  const {
    autoOrient: { width, height },
  } = await sharp(base).metadata();
  if (Math.abs(src.width * height - width * src.height) > 0.01 * width * src.height)
    fail(400, '圖層與原圖寬高比相差超過 1%');
  image.resize(width, height, { fit: 'fill' }).toColourspace('srgb').ensureAlpha();
  if (!region) return image.png().toBuffer();
  const box = regionPixels(width, height, region);
  const part = await image.extract(box).png().toBuffer();
  return sharp({ create: { width, height, channels: 4, background: '#00000000' } })
    .composite([{ input: part, left: box.left, top: box.top }])
    .png()
    .toBuffer();
}
export async function renderLayers(h: WorkHandle, base: string, layers: ImageLayer[]) {
  const inputs: OverlayOptions[] = [];
  for (const l of layers) {
    const path = filePath(h, fileRecord(h, l.blob_sha));
    const input =
      l.opacity === 1
        ? path
        : await sharp(path).ensureAlpha().linear([1, 1, 1, l.opacity], [0, 0, 0, 0]).png().toBuffer();
    inputs.push({ input, left: 0, top: 0 });
  }
  return sharp(base).autoOrient().composite(inputs).png().toBuffer();
}
