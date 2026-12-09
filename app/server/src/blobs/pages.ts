import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { directPath, fail, inside } from '../works/paths.js';
import { stageFile } from './stage.js';

export const maxPageBytes = 500 * 1024 ** 2;
const maxFiles = 2000;
export const invalidPageSegment = /[\\:\x00-\x1f]|[. ]$/;
function pageDigest(entries: Map<string, string>) {
  const hash = createHash('sha256');
  for (const name of [...entries.keys()].sort()) hash.update(`${name}\0${entries.get(name)}\n`);
  return hash.digest('hex');
}
export function singlePage(work: string, file: { path: string; sha: string; bytes: number }) {
  if (file.bytes > maxPageBytes) fail(413, '網頁太大');
  const path = mkdtempSync(join(work, 'pagetmp'));
  try {
    renameSync(file.path, join(path, 'index.html'));
    return { path, sha: pageDigest(new Map([['index.html', file.sha]])), bytes: file.bytes };
  } catch (e) {
    rmSync(path, { recursive: true, force: true });
    throw e;
  }
}
function fileIdentity(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat?.isFile()) return stat.ino ? `${stat.dev}:${stat.ino}` : realpathSync.native(path);
}
function pageSource(src: string | Buffer, remaining: number) {
  if (typeof src !== 'string') {
    if (src.byteLength > remaining) fail(413, '網頁太大');
    return Readable.from([src]);
  }
  const before = lstatSync(src, { bigint: true });
  if (!before.isFile()) fail(400, '網頁資料夾只接受一般檔案');
  const fd = openSync(src, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) fail(400, '網頁檔案已變更');
    if (stat.size > remaining) fail(413, '網頁太大');
    return createReadStream('', { fd, autoClose: true });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
type PageWriter = {
  add: (name: string, src: string | Buffer, options?: { mergeAliases: boolean }) => Promise<void>;
  directory: (name: string) => void;
};
export async function stagePageBundle(work: string, write: (writer: PageWriter) => Promise<void>) {
  const path = mkdtempSync(join(work, 'pagetmp')),
    entries = new Map<string, string>();
  const copiedSources = new Map<string, string>();
  let bytes = 0;
  function destination(name: string) {
    if (isAbsolute(name) || name.split('/').some((part) => !part || invalidPageSegment.test(part)))
      fail(400, '網頁檔案路徑無效');
    return join(path, name);
  }
  try {
    await write({
      directory: (name) => mkdirSync(destination(name), { recursive: true }),
      async add(name, src, options) {
        const dest = destination(name);
        const sourceId = options?.mergeAliases && typeof src === 'string' ? fileIdentity(src) : undefined;
        if (sourceId) {
          // Only merge when both lookups alias: a case-sensitive destination still needs both URL spellings.
          const existing = fileIdentity(dest);
          if (existing && copiedSources.get(existing) === sourceId) return;
        }
        if (entries.size >= maxFiles) fail(413, '網頁檔案太多');
        mkdirSync(dirname(dest), { recursive: true });
        const remaining = maxPageBytes - bytes;
        const result = await stageFile(pageSource(src, remaining), dest, remaining);
        if (sourceId) copiedSources.set(fileIdentity(dest)!, sourceId);
        entries.set(name, result.sha);
        bytes += result.bytes;
      },
    });
    if (!lstatSync(join(path, 'index.html'), { throwIfNoEntry: false })?.isFile())
      fail(400, '網頁資料夾需要 index.html');
    return { path, bytes, sha: pageDigest(entries) };
  } catch (e) {
    rmSync(path, { recursive: true, force: true });
    throw e;
  }
}
export async function stagePage(work: string, input: string) {
  const root = realpathSync(input);
  if (lstatSync(input).isSymbolicLink() || inside(root, realpathSync(work))) fail(400, '網頁資料夾路徑無效');
  const index = directPath(root, 'index.html');
  if (!lstatSync(index, { throwIfNoEntry: false })?.isFile()) fail(400, '網頁資料夾需要 index.html');
  async function walk(sub: string, writer: PageWriter) {
    const dir = opendirSync(join(root, sub));
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (entry.name.startsWith('.')) continue;
        if (invalidPageSegment.test(entry.name)) fail(400, '網頁檔案路徑無效');
        const src = directPath(join(root, sub), entry.name);
        if (!inside(root, realpathSync(src))) fail(400, '網頁檔案路徑無效');
        const name = sub ? `${sub}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          writer.directory(name);
          await walk(name, writer);
        } else if (entry.isFile()) await writer.add(name, src);
        else fail(400, '網頁資料夾只接受一般檔案');
      }
    } finally {
      dir.closeSync();
    }
  }
  return stagePageBundle(work, (writer) => walk('', writer));
}
