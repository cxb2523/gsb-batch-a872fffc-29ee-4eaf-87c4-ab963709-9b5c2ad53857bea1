import { createReadStream, lstatSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import type { FastifyReply } from 'fastify';
import { isMarkdown, markdownMime, markdownSource, titleOf, versionSchema, type Item } from '@sakkan/shared';
import { filePath, fileRecord, storedPath } from '../blobs/store.js';
import { decode, getItem } from '../db/records.js';
import type { WorkHandle } from '../works/catalog.js';
import { directPath, fail } from '../works/paths.js';

function cleanStem(item: Item) {
  const cleaned = titleOf(item)
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '')
    .replace(/\p{Surrogate}/gu, '\uFFFD')
    .trim()
    .replace(/\.(?:a?png|jpe?g|webp|gif|avif|tiff?|ps[db]|svg|mp4|webm|html?|md|markdown)$/i, '');
  // Windows also reserves device names followed by a dot and another extension.
  const portable = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(cleaned) ? `_${cleaned}` : cleaned;
  return (
    Array.from(portable)
      .slice(0, 80)
      .join('')
      .trimStart()
      .replace(/[ .]+$/g, '') || titleOf({ kind: item.kind, data_json: {} })
  );
}
function attachment(item: Item, num: number, extension: string) {
  const suffix = `_v${num}${extension}`;
  const utf8 = encodeURIComponent(cleanStem(item) + suffix).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="download${suffix}"; filename*=UTF-8''${utf8}`;
}
function singlePage(path: string) {
  const entries = readdirSync(path, { withFileTypes: true });
  // Both HTML uploads and page folders are stored as directories with an index.html.
  return entries.length === 1 && entries[0].name === 'index.html' && entries[0].isFile();
}
export function downloadablePage(h: WorkHandle, relative: string) {
  try {
    return singlePage(storedPath(h, relative));
  } catch {
    // A missing or unreadable original should not prevent opening the work.
    return false;
  }
}
function currentOriginal(h: WorkHandle, id: string) {
  const item = getItem(h.db, h.id, id);
  if (item.archived_at) fail(404, '找不到物件');
  const row = h.db.prepare('SELECT * FROM versions WHERE item_id=? AND id=?').get(id, item.current_version_id);
  if (!row) fail(404, '找不到目前版本');
  const version = versionSchema.parse(decode(row));
  const file = fileRecord(h, version.blob_sha);
  const path = filePath(h, file);
  const type = lstatSync(path, { throwIfNoEntry: false });
  const page = file.mime === 'text/html';
  if (!(page ? type?.isDirectory() : type?.isFile())) fail(404, '找不到原檔');
  if (page && isMarkdown(version.media_json)) {
    const source = directPath(path, markdownSource);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) fail(404, '找不到 Markdown 原檔');
    return { item, version, mime: markdownMime, bundle: false, path: source };
  }
  const bundle = page && !singlePage(path);
  return { item, version, mime: file.mime, bundle, path: page && !bundle ? directPath(path, 'index.html') : path };
}
export function downloadItem(h: WorkHandle, id: string, reply: FastifyReply) {
  const { item, version, mime, bundle, path } = currentOriginal(h, id);
  if (bundle) fail(400, '網頁資料夾請用在資料夾中顯示');
  const extension = extname(path);
  return reply
    .type(mime)
    .header('Content-Disposition', attachment(item, version.num, /^\.[a-z\d]+$/i.test(extension) ? extension : '.bin'))
    .header('Cache-Control', 'no-store')
    .header('Content-Security-Policy', "sandbox; default-src 'none'")
    .send(createReadStream(path));
}
export const revealItemPath = (h: WorkHandle, id: string) => currentOriginal(h, id).path;
