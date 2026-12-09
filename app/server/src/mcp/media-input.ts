import { createReadStream, lstatSync } from 'node:fs';
import { addAbortSignal, Readable } from 'node:stream';
import { basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import type { DetectedMedia } from '../blobs/media.js';
import { isMarkdownFile, markdownMime, type FileRecord } from '@sakkan/shared';
import { invalidMarkdown, markdownTooLarge, maxMarkdownBytes } from '../blobs/markdown.js';
import { download, maxBytes } from '../blobs/download.js';
import { withStagedFile, type MediaSource } from '../blobs/store.js';
import { fail, localClock, type ImageName } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';
import { mediaSizeHint } from './instructions.js';

export const mediaInput = z
  .union([
    z.strictObject({ path: z.string().min(1) }),
    z.strictObject({ url: z.url({ protocol: /^https?$/ }) }),
    z.strictObject({ base64: z.base64(), mime: z.string().min(1) }),
    z.strictObject({ html: z.string().min(1) }),
    z.strictObject({ markdown: z.string() }),
  ])
  .describe(
    `Absolute file or page directory path, public URL, base64 with MIME, HTML or Markdown source. ${mediaSizeHint}`,
  );

type Media = z.infer<typeof mediaInput>;
export const mediaDimension = z
  .number()
  .positive()
  .max(Number.MAX_SAFE_INTEGER)
  .describe(
    'Positive size. HTML and Markdown design dimensions are rounded to the nearest whole CSS pixel (minimum 1).',
  );
const designPixels = mediaDimension.transform((value) => Math.max(1, Math.round(value))).optional();

async function openSource(media: Media) {
  let source: MediaSource,
    name: ImageName = { kind: 'paste', clock: localClock() };
  if ('path' in media) {
    if (!isAbsolute(media.path)) fail(400, '媒體需要絕對路徑');
    const info = lstatSync(media.path, { throwIfNoEntry: false });
    if (!info || (!info.isFile() && !info.isDirectory())) fail(400, '無法讀取指定的媒體檔案');
    name = { kind: 'upload', original: basename(media.path) };
    source = info.isDirectory()
      ? { directory: media.path }
      : { stream: createReadStream(media.path), filename: name.original, sourcePath: media.path };
  } else if ('url' in media) {
    const markdownUrl = isMarkdownFile(new URL(media.url).pathname);
    const file = await download(media.url);
    source = { stream: file.stream, filename: file.name, mime: markdownUrl ? markdownMime : file.mime };
    name = { kind: 'upload', original: file.name };
  } else if ('html' in media) source = { stream: Readable.from([Buffer.from(media.html)]), filename: 'index.html' };
  else if ('markdown' in media) {
    if (Buffer.byteLength(media.markdown) > maxMarkdownBytes) markdownTooLarge();
    if (/\p{Surrogate}/u.test(media.markdown)) invalidMarkdown();
    source = { stream: Readable.from([Buffer.from(media.markdown)]), filename: '', mime: markdownMime };
  } else {
    const mime = media.mime.split(';', 1)[0].trim().toLowerCase();
    source = {
      stream: Readable.from([Buffer.from(media.base64, 'base64')]),
      filename: mime === 'text/html' ? 'index.html' : '',
      mime,
    };
  }
  return { source, name };
}
export async function readLayerMedia(media: Media, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { source } = await openSource(media);
  if (!('stream' in source)) fail(400, '這種媒體不能加圖層');
  if (isMarkdownFile(source.filename, source.mime)) {
    source.stream.destroy();
    fail(400, '這種媒體不能加圖層');
  }
  if (signal) addAbortSignal(signal, source.stream);
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of source.stream) {
    bytes += chunk.length;
    if (bytes > maxBytes) fail(413, '圖片太大');
    chunks.push(chunk);
  }
  signal?.throwIfAborted();
  return Buffer.concat(chunks);
}

type Imported = Pick<DetectedMedia, 'width' | 'height' | 'displaySize' | 'media_json'> & {
  file: FileRecord;
  originalName?: string;
};
type Design = { w?: number; h?: number; csp_domains?: string[] };

// Keep the canvas write inside the staged file's synchronous commit callback, so the store
// can discard only this import's new content if the target changes or the write fails.
export async function withImportedMedia<T>(
  h: WorkHandle,
  media: Media,
  design: Design,
  commit: (imported: Imported) => T extends PromiseLike<unknown> ? never : T,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const pixels = { ...design, w: designPixels.parse(design.w), h: designPixels.parse(design.h) };
  const { source, name } = await openSource(media);
  if (signal && 'stream' in source) addAbortSignal(signal, source.stream);
  return withStagedFile<T>(
    h,
    source,
    name,
    (publish) => {
      signal?.throwIfAborted();
      const { file, meta } = publish();
      return commit({
        file,
        width: meta.width,
        height: meta.height,
        displaySize: meta.displaySize,
        media_json: meta.media_json,
        originalName: name.kind === 'upload' ? name.original : undefined,
      });
    },
    pixels,
  );
}

export function importMedia(h: WorkHandle, media: Media, domains?: string[], w?: number, height?: number) {
  return withImportedMedia<Imported>(h, media, { csp_domains: domains, w, h: height }, (imported) => imported);
}
