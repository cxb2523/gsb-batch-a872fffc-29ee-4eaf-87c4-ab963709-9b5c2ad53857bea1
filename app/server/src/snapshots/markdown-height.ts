import { isMarkdown, versionSchema } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { mutation } from '../db/events.js';
import { apply } from '../db/history.js';
import { GroupFrames } from '../db/group-frames.js';
import { decode, getItem, update } from '../db/records.js';

export function setMarkdownHeight(h: WorkHandle, id: string, height: number) {
  const db = h.db;
  const row = db.prepare('SELECT * FROM versions WHERE id=?').get(id);
  if (!row) return;
  const version = versionSchema.parse(decode(row));
  if (
    !isMarkdown(version.media_json) ||
    !version.media_json.auto_height ||
    version.height === height ||
    !version.width ||
    !version.height
  )
    return;
  const { width, height: previous } = version;
  mutation(h, (notify) => {
    update(db, 'versions', id, { height });
    notify({ type: 'version.updated', payload: { ...version, height } });
    const item = getItem(db, h.id, version.item_id);
    const ratio = item.h / item.w;
    if (item.current_version_id === id && Math.abs(ratio / (previous / width) - 1) <= 1e-6) {
      const frames = new GroupFrames(h);
      apply(h, item, { h: (height * item.w) / width }, notify, frames);
      frames.refresh((group, changes) => apply(h, group, changes, notify));
    }
  });
}
