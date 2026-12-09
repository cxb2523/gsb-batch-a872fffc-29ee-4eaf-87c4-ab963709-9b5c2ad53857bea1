import { constants, lstatSync, realpathSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { BRIDGE_PATH, isMarkdown, versionSchema } from '@sakkan/shared';
import { invalidPageSegment } from '../blobs/pages.js';
import { filePath, fileRecord } from '../blobs/store.js';
import { decode } from '../db/records.js';
import { directPath, fail, inside } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';

export function pageFile(h: WorkHandle, versionId: string, asset: string) {
  const row = h.db.prepare("SELECT * FROM versions WHERE id=? AND mime='text/html'").get(versionId);
  if (!row) fail(404, '找不到網頁');
  const version = versionSchema.parse(decode(row));
  const file = fileRecord(h, version.blob_sha);
  if (file.mime !== 'text/html' || !file.rel_path.startsWith('pages/')) fail(404, '找不到網頁');
  const segments = asset.split('/');
  if (segments.some((part) => !part || invalidPageSegment.test(part))) fail(404, '找不到網頁檔案');
  try {
    const root = realpathSync.native(filePath(h, file));
    const path = segments.reduce(directPath, root);
    const stat = lstatSync(path, { bigint: true });
    if (!stat.isFile() || !inside(root, realpathSync.native(path))) fail(404, '找不到網頁檔案');
    const media = version.media_json;
    return {
      path,
      stat,
      domains: media && 'csp_domains' in media ? media.csp_domains : [],
      markdown: isMarkdown(media),
    };
  } catch {
    fail(404, '找不到網頁檔案');
  }
}

export async function openPageFile({ path, stat }: ReturnType<typeof pageFile>) {
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const actual = await file.stat({ bigint: true });
    if (!actual.isFile() || actual.ino !== stat.ino || actual.dev !== stat.dev) fail(404, '找不到網頁檔案');
    return { file, size: Number(actual.size) };
  } catch {
    await file?.close();
    fail(404, '找不到網頁檔案');
  }
}

const script = `<script src="${BRIDGE_PATH}"></script>`;
// Only scan the preamble, so e.g. a comment containing <head> isn't mistaken for an element.
function bridgePosition(html: string, complete: boolean) {
  const preamble =
    /\s+|<!--[\s\S]*?-->|<\?[^>]*>|<!doctype\s+(?:[^>"']|"[^"]*"|'[^']*')*>|<html(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/iy;
  let end = 0;
  while (preamble.test(html)) end = preamble.lastIndex;
  const head = /<head(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/iy;
  head.lastIndex = end;
  if (head.test(html)) return head.lastIndex;
  if (!complete) {
    const tail = html.slice(end).toLowerCase();
    if (['<!--', '<?', '<!doctype', '<html', '<head'].some((tag) => tag.startsWith(tail) || tail.startsWith(tag)))
      return -1;
  }
  return end;
}
export function injectBridge(html: string) {
  const end = bridgePosition(html, true);
  return `${html.slice(0, end)}${script}${html.slice(end)}`;
}

function htmlEncoding(prefix: Buffer) {
  const bom = prefix.toString('hex', 0, 3);
  if (bom.startsWith('fffe')) return 'utf-16le';
  if (bom.startsWith('feff')) return 'utf-16be';
  if (bom === 'efbbbf') return 'utf-8';
  const tags = prefix.toString('latin1').matchAll(/<!--[\s\S]*?(?:-->|$)|<meta\s+((?:[^>"']|"[^"]*"|'[^']*')*)>/gi);
  for (const [, attrs] of tags) {
    if (!attrs) continue;
    const fields = new Map<string, string>();
    for (const [, name, dq, sq, plain] of attrs.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const key = name.toLowerCase();
      if (!fields.has(key)) fields.set(key, dq ?? sq ?? plain ?? '');
    }
    const label =
      fields.get('charset') ||
      (fields.get('http-equiv')?.toLowerCase() === 'content-type' &&
        /\bcharset\s*=\s*["']?([\w.-]+)/i.exec(fields.get('content') ?? '')?.[1]);
    if (label) {
      try {
        return new TextDecoder(label).encoding;
      } catch {
        /* Ignore unsupported declarations. */
      }
    }
  }
  return 'utf-8';
}

export async function pageHtml(file: FileHandle, size: number) {
  const buffer = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
    if (!bytesRead) break;
    length += bytesRead;
  }
  const prefix = buffer.subarray(0, length);
  const encoding = htmlEncoding(prefix);
  if (encoding === 'utf-8') {
    // Match ASCII markup at byte offsets; leave the bytes (including split UTF-8 characters) intact.
    const bom = prefix.toString('hex', 0, 3) === 'efbbbf' ? 3 : 0;
    const offset = bridgePosition(prefix.toString('latin1', bom), length === size);
    if (offset >= 0) {
      const injected = Buffer.concat([
        prefix.subarray(0, bom + offset),
        Buffer.from(script),
        prefix.subarray(bom + offset),
      ]);
      if (length === size) return { body: injected, length: injected.length };
      const rest = file.createReadStream({ start: length, end: size - 1 });
      const body = Readable.from(
        (async function* () {
          yield injected;
          yield* rest;
        })(),
      );
      body.once('close', () => rest.destroy());
      return { body, length: size + Buffer.byteLength(script) };
    }
  }
  const whole = Buffer.concat([prefix, await file.readFile()]);
  const body = Buffer.from(injectBridge(new TextDecoder(encoding, { ignoreBOM: true }).decode(whole)));
  return { body, length: body.length };
}
