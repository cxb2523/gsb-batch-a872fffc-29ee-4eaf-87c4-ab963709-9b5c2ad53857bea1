import { openSync, closeSync, readSync, statSync } from 'node:fs';
import sharp from 'sharp';
import { isPsdFile, type Version } from '@sakkan/shared';
import { inspectPsdHeader } from './psd-parse.js';
import { fail } from '../works/paths.js';
import { mp4Metadata, webmMetadata } from './video.js';
import { maxBytes } from './download.js';
export type DetectedMedia = {
  mime: string;
  width: number;
  height: number;
  // Set only when the card's intrinsic size differs from the stored pixel size.
  displaySize?: { width: number; height: number };
  media_json: Version['media_json'];
};
export const maxVideoBytes = 2 * 1024 ** 3;
const ebml = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
export function itemMediaKind(mime: string) {
  return mime === 'text/html' ? 'html' : mime.startsWith('video/') ? 'video' : 'image';
}
function isSvg(bytes: Buffer) {
  if (![0xef, 0x3c, 9, 10, 13, 32].includes(bytes[0])) return false;
  return /^\s*(?:(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[\s\S]*?>)\s*)*<svg\b/i.test(
    bytes.subarray(0, 10 * 1024 ** 2).toString('utf8'),
  );
}
async function inspect(
  read: (offset: number, length: number) => Buffer,
  size: number,
  filename: string,
  psdMaxMb?: number,
): Promise<DetectedMedia> {
  const head = read(0, Math.min(size, 26));
  if (head.toString('ascii', 0, 4) === '8BPS' || isPsdFile(filename)) return inspectPsdHeader(head, size, psdMaxMb);
  if (
    head.toString('ascii', 4, 8) === 'ftyp' &&
    !['avif', 'avis', 'mif1', 'msf1', 'heic', 'heix'].includes(head.toString('ascii', 8, 12))
  )
    return mp4Metadata(read, size);
  if (head.subarray(0, 4).equals(ebml)) return webmMetadata(read(0, Math.min(size, 8 * 1024 ** 2)));
  if (head.toString('ascii', 8, 12) === 'AVI ') fail(400, '影片請用 MP4 或 WebM');
  if (/\.html?$/i.test(filename))
    return { mime: 'text/html', width: 1280, height: 800, media_json: { csp_domains: [] } };
  if (size > maxBytes) fail(413, '圖片太大');
  const bytes = read(0, size);
  if (size > 10 * 1024 ** 2 && isSvg(bytes)) fail(413, 'SVG 檔案太大');
  const meta = await sharp(bytes, { limitInputPixels: 80_000_000 })
    .metadata()
    .catch(() =>
      fail(400, /\.(avi|mov|mp4|webm|mkv|wmv|flv|mpe?g)$/i.test(filename) ? '影片請用 MP4 或 WebM' : '無法讀取圖片'),
    );
  const fmt = meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : meta.format;
  if (
    !meta.width ||
    !meta.height ||
    meta.width * meta.height > 80_000_000 ||
    !['svg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'tiff'].includes(fmt)
  )
    fail(400, '圖片格式或大小不支援');
  if (fmt === 'svg' && size > 10 * 1024 ** 2) fail(413, 'SVG 檔案太大');
  return {
    mime: fmt === 'svg' ? 'image/svg+xml' : `image/${fmt}`,
    width: meta.width,
    height: meta.height,
    ...(meta.autoOrient.width !== meta.width || meta.autoOrient.height !== meta.height
      ? { displaySize: { width: meta.autoOrient.width, height: meta.autoOrient.height } }
      : {}),
    media_json: ['gif', 'webp'].includes(fmt) && (meta.pages ?? 1) > 1 ? { frames: meta.pages! } : null,
  };
}
export function inspectMedia(bytes: Buffer, filename = '', psdMaxMb?: number) {
  return inspect((p, n) => bytes.subarray(p, p + n), bytes.length, filename, psdMaxMb);
}
export async function inspectMediaFile(path: string, name: string, psdMaxMb?: number) {
  const fd = openSync(path, 'r');
  try {
    return await inspect(
      (p, n) => {
        const b = Buffer.allocUnsafe(n);
        return b.subarray(0, readSync(fd, b, 0, n, p));
      },
      statSync(path).size,
      name,
      psdMaxMb,
    );
  } finally {
    closeSync(fd);
  }
}
