import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { ulid } from 'ulid';
import {
  MAX_AVATAR_BYTES,
  mergeSettings,
  rest,
  type AvatarTarget,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';
import { directPath, diskName, fail } from './paths.js';
const filename = 'settings.json';
const settings = rest.patchSettings.response;
const storedSettings = settings.extend({
  new_mark: settings.shape.new_mark.default('click'),
});
export function getSettings(dir: string): ResponseOf<'patchSettings'> {
  try {
    const raw = JSON.parse(readFileSync(directPath(dir, filename), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'placement' in raw) {
      delete (raw as Record<string, unknown>).placement;
    }
    return storedSettings.parse(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return storedSettings.parse({});
    throw error;
  }
}
function writeAtomic(dir: string, filename: string, data: string | Buffer) {
  const dest = directPath(dir, filename),
    temp = directPath(dir, diskName({ kind: 'temp', filename }));
  try {
    writeFileSync(temp, data, { flag: 'wx' });
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { force: true });
  }
  return dest;
}
function writeSettings(dir: string, settings: ResponseOf<'patchSettings'>) {
  writeAtomic(dir, filename, JSON.stringify(settings) + '\n');
  return settings;
}
export function saveSettings(dir: string, patch: RequestOf<'patchSettings'>['body']) {
  return writeSettings(dir, mergeSettings(getSettings(dir), patch));
}
function setAvatar(dir: string, target: AvatarTarget, png?: Buffer) {
  // Read after conversion; no awaits between here and the settings rename, so a concurrent PATCH is preserved.
  const next = getSettings(dir);
  const previous = next.avatars[target];
  if (!png && !previous) return next;
  const folder = directPath(dir, 'avatars');
  const oldPath = previous && directPath(folder, previous);
  let newPath: string | undefined;
  if (png) {
    mkdirSync(folder, { recursive: true });
    const name = `${target}-${ulid()}.png`;
    newPath = writeAtomic(folder, name, png);
    next.avatars[target] = name;
  } else delete next.avatars[target];
  try {
    writeSettings(dir, next);
  } catch (error) {
    if (newPath) rmSync(newPath, { force: true });
    throw error;
  }
  if (oldPath && !Object.values(next.avatars).some((name) => name.toLowerCase() === previous.toLowerCase())) {
    try {
      rmSync(oldPath, { force: true });
    } catch (error) {
      // Settings already point at the new avatar. A locked obsolete file must not undo that success.
      console.warn(`頭像設定已儲存，舊頭像檔案未能清理（${(error as NodeJS.ErrnoException).code ?? '未知錯誤'}）`);
    }
  }
  return next;
}
export async function saveAvatar(dir: string, target: AvatarTarget, bytes: Buffer) {
  if (bytes.byteLength > MAX_AVATAR_BYTES) fail(400, '頭像不能超過 8 MB');
  let png: Buffer;
  try {
    png = await sharp(bytes, { limitInputPixels: 80_000_000 })
      .rotate()
      .resize(256, 256, { fit: 'cover', position: 'centre' })
      .png()
      .toBuffer();
  } catch {
    fail(400, '無法讀取頭像圖片');
  }
  return setAvatar(dir, target, png);
}
export function removeAvatar(dir: string, target: AvatarTarget) {
  return setAvatar(dir, target);
}
export function avatarFilePath(dir: string, file: string) {
  if (!rest.avatarFile.request.shape.params.shape.file.safeParse(file).success) fail(400, '頭像檔名無效');
  const path = directPath(directPath(dir, 'avatars'), file);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) fail(404, '找不到頭像');
  return path;
}
