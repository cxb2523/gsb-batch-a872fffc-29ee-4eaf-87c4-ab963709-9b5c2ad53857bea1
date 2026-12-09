import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { DEFAULT_BACKGROUND, itemSchema, versionSchema, workSchema } from '@sakkan/shared';
import { fail } from '../works/paths.js';

type Row = Record<string, SQLOutputValue>;
export const now = () => new Date().toISOString();
export function archiveStamp(db: DatabaseSync) {
  const last = db.prepare('SELECT MAX(archived_at) stamp FROM items').get()?.stamp;
  return new Date(Math.max(Date.now(), last ? Date.parse(String(last)) + 1 : 0)).toISOString();
}
export function decode(row: Row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      key.endsWith('_json') && typeof value === 'string'
        ? JSON.parse(value)
        : ['hidden', 'locked', 'visible', 'unread'].includes(key)
          ? Boolean(value)
          : value,
    ]),
  );
}
export function getWork(db: DatabaseSync, folder: string) {
  const row = db.prepare('SELECT * FROM works').get() ?? fail(404, '找不到作品');
  return workSchema.parse({ background_json: DEFAULT_BACKGROUND, ...decode(row), folder });
}
export function getItem(db: DatabaseSync, workId: string, id: string) {
  const row = db.prepare('SELECT * FROM items WHERE id=?').get(id) ?? fail(404, '找不到物件');
  return itemSchema.parse({ ...decode(row), work_id: workId });
}
export function versions(db: DatabaseSync, item: string) {
  return db
    .prepare('SELECT * FROM versions WHERE item_id=? ORDER BY num')
    .all(item)
    .map((r) => versionSchema.parse(decode(r)));
}
export const isBusy = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM sessions WHERE writer_mode<>'idle' LIMIT 1").get();
export function insert(db: DatabaseSync, table: string, fields: Record<string, unknown>) {
  // Callers construct column names from validated records, never from raw requests.
  const keys = Object.keys(fields).filter((k) => k !== 'work_id');
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(
    ...keys.map((k) => encode(k, fields[k])),
  );
}
export function update(db: DatabaseSync, table: string, id: string, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`).run(
    ...keys.map((k) => encode(k, fields[k])),
    id,
  );
}
function encode(key: string, value: unknown) {
  if (value === null) return null;
  if (key.endsWith('_json')) return JSON.stringify(value);
  if (typeof value === 'boolean') return Number(value);
  if (typeof value === 'string' || typeof value === 'number') return value;
  throw new TypeError(`Invalid SQL value for ${key}`);
}
