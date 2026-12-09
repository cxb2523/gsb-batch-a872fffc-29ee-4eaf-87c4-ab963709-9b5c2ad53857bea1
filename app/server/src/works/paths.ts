import { lstatSync } from 'node:fs';
import { basename, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { workFolderName } from '@sakkan/shared';

export const programRoot = resolve(import.meta.dirname, '../../../..');
export function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
export function directPath(parent: string, name: string) {
  if (basename(name) !== name || ['.', '..', ''].includes(name)) fail(400, '檔案路徑無效');
  const path = join(parent, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) fail(400, '不支援連結的資料夾或檔案');
  return path;
}
export function inside(parent: string, path: string) {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}
export type ImageName =
  | { kind: 'upload'; original: string }
  | { kind: 'background' | 'selection' | 'layer' | 'paste' | 'poster' | 'page'; clock: string };
type DiskName =
  | (ImageName & { ext: string })
  | { kind: 'work'; created: Date; id: string }
  | { kind: 'thumb'; sha: string; size: number }
  | { kind: 'temp'; filename: string };

function imageStem(original: string) {
  // ASCII takes one byte per character; leave room for suffixes and temporary extensions.
  const stem =
    original
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+/, '')
      .slice(0, 160)
      .replace(/_+$/, '') || 'image';
  const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
  return device.test(original) || device.test(stem) ? `_${stem}` : stem;
}
export function diskName(input: DiskName, n = 1) {
  const collision = n === 1 ? '' : `_${n}`;
  switch (input.kind) {
    case 'work':
      return workFolderName(input.created, input.id) + collision;
    case 'thumb':
      return `${input.sha}_${input.size}.webp`;
    case 'temp':
      return `${input.filename}.${randomUUID()}.tmp`;
    case 'background':
      return `background_${input.clock}${collision}.${input.ext}`;
    case 'selection':
    case 'layer':
    case 'poster':
      return `${input.kind}_${input.clock}_${n}.${input.ext}`;
    case 'page':
      return `page_${input.clock}_${n}`;
    case 'paste':
      return `paste_${input.clock}_v${n}.${input.ext}`;
    case 'upload': {
      // A browser can send either path convention regardless of the server's OS.
      const name = win32.basename(input.original);
      const originalExt = posix.extname(name);
      const ext = input.ext === 'jpg' && originalExt.toLowerCase() === '.jpeg' ? 'jpeg' : input.ext;
      return `${imageStem(posix.basename(name, originalExt))}_v${n}.${ext}`;
    }
  }
}
export function localClock(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((v) => String(v).padStart(2, '0')).join('');
}
