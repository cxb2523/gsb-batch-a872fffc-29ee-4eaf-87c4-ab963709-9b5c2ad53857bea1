import { imageLayerSchema, layerChangesSchema } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { decode, update } from './records.js';
import type { Notify } from './events.js';
export type LayerChanges = ReturnType<typeof layerChangesSchema.parse>;
export function listLayers(h: WorkHandle, version?: string) {
  const rows = h.db
    .prepare(
      `SELECT l.* FROM image_layers l JOIN items i ON i.id=l.item_id WHERE l.archived_at IS NULL AND i.archived_at IS NULL ${version === undefined ? '' : 'AND base_version_id=?'} ORDER BY l.z,l.id`,
    )
    .all(...(version === undefined ? [] : [version]));
  return rows.map((r) => imageLayerSchema.parse(decode(r)));
}
export function layerById(h: WorkHandle, id: string) {
  return imageLayerSchema.parse(
    decode(h.db.prepare('SELECT * FROM image_layers WHERE id=?').get(id) ?? fail(404, '找不到圖層')),
  );
}
export function applyLayer(h: WorkHandle, id: string, changes: LayerChanges, notify: Notify) {
  const fields = layerChangesSchema.parse(changes);
  update(h.db, 'image_layers', id, fields);
  const layer = layerById(h, id);
  notify({
    type: fields.archived_at === undefined ? 'layer.updated' : fields.archived_at ? 'layer.archived' : 'layer.restored',
    payload: layer,
  });
  return layer;
}
