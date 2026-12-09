import { ulid } from 'ulid';
import { inspectMedia } from '../blobs/media.js';
import {
  mediaKind,
  visibleLayers,
  compositeParts,
  between,
  imageLayerSchema,
  type Actor,
  type Item,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail, localClock } from '../works/paths.js';
import { withStagedFile, filePath, fileRecord } from '../blobs/store.js';
import { normalizeLayer, renderLayers, type Region } from '../blobs/layer-image.js';
import { authorize } from './permissions.js';
import { contentTarget } from './copies.js';
import { requireAvailable } from './protection.js';
import { insert, now } from './records.js';
import { liveItem, newMark, writeVersion } from './item-writes.js';
import { editCanvas, apply } from './history.js';
import { mutation } from './events.js';
import { layerById, listLayers, applyLayer, type LayerChanges } from './layer-records.js';

function basePath(h: WorkHandle, item: Item) {
  const row = h.db
    .prepare('SELECT blob_sha FROM versions WHERE id=? AND item_id=?')
    .get(item.current_version_id, item.id);
  if (item.kind !== 'image' || !row) fail(400, '請選擇有版本的圖片');
  return filePath(h, fileRecord(h, String(row.blob_sha)));
}
function current(h: WorkHandle, original: Item) {
  const latest = liveItem(h, original.id);
  if (latest.current_version_id !== original.current_version_id) fail(409, '底圖版本已改變，請重試');
  return latest;
}
export async function addLayer(
  h: WorkHandle,
  actor: Actor,
  id: string,
  load: () => Promise<Buffer>,
  name: string,
  region?: Region,
  signal?: AbortSignal,
) {
  authorize(h, actor, 'edit');
  const original = liveItem(h, id);
  const media = original.current_version_id
    ? h.db.prepare('SELECT mime,media_json FROM versions WHERE id=?').get(original.current_version_id)
    : undefined;
  if (
    original.kind !== 'image' ||
    !media ||
    mediaKind(original, {
      mime: String(media.mime),
      media_json: media.media_json ? JSON.parse(String(media.media_json)) : null,
    }) !== 'image'
  )
    fail(400, '這種媒體不能加圖層');

  const path = basePath(h, original);
  const candidate = await load();
  if (mediaKind(original, await inspectMedia(candidate)) !== 'image') fail(400, '這種媒體不能加圖層');
  const bytes = await normalizeLayer(candidate, path, region);
  return withStagedFile(h, bytes, { kind: 'layer', clock: localClock() }, (publish) =>
    editCanvas(h, actor, 'edit', (s) => {
      signal?.throwIfAborted();
      const target = contentTarget(s, current(h, original));
      const version = target.item.current_version_id!;
      const top = h.db
        .prepare('SELECT max(z) z FROM image_layers WHERE base_version_id=? AND archived_at IS NULL')
        .get(version)?.z;
      const layer = imageLayerSchema.parse({
        id: ulid(),
        item_id: target.item.id,
        base_version_id: version,
        name,
        z: between(String(top ?? '')),
        blob_sha: publish().file.sha,
        opacity: 1,
        visible: true,
        created_by: actor,
        created_at: now(),
        archived_at: null,
      });
      insert(h.db, 'image_layers', layer);
      s.notify({ type: 'layer.created', payload: layer });
      s.recordLayer(target.item.id, layer.id, { archived_at: null }, { archived_at: layer.created_at });
      const item = apply(h, target.item, newMark(actor), s.notify);
      s.description = { kind: 'layerAdd', item };
      return { ...target, item, layer };
    }),
  );
}
export function changeLayer(h: WorkHandle, id: string, changes: LayerChanges) {
  const layer = layerById(h, id),
    item = liveItem(h, layer.item_id);
  if (layer.archived_at) fail(409, '圖層已刪除');
  if (item.current_version_id !== layer.base_version_id) fail(409, '底圖版本已改變');
  requireAvailable(h, 'user', item);
  const historical = Object.fromEntries(
    Object.entries(changes).filter(([key]) => ['z', 'name', 'archived_at'].includes(key)),
  );
  if (!Object.keys(historical).length) return mutation(h, (notify) => applyLayer(h, id, changes, notify));
  return editCanvas(h, 'user', changes.archived_at ? 'archive' : 'edit', (s) => {
    const inverse = Object.fromEntries(Object.keys(historical).map((k) => [k, layer[k as keyof LayerChanges]]));
    s.recordLayer(item.id, id, historical, inverse);
    s.description = { kind: changes.archived_at ? 'layerDelete' : 'layerEdit', item };
    return applyLayer(h, id, changes, s.notify);
  });
}
export async function composeLayers(h: WorkHandle, id: string) {
  const original = liveItem(h, id),
    path = basePath(h, original),
    version = original.current_version_id!;
  requireAvailable(h, 'user', original);
  const parts = () => visibleLayers(listLayers(h, version));
  const layers = parts();
  const bytes = await renderLayers(h, path, layers);
  return withStagedFile(h, bytes, { kind: 'paste', clock: localClock() }, (publish) =>
    editCanvas(h, 'user', 'version', (s) => {
      const item = current(h, original);
      requireAvailable(h, 'user', item);
      if (JSON.stringify(parts()) !== JSON.stringify(layers)) fail(409, '圖層已改變，請重新合成');
      const composite = compositeParts(layers);
      const { file } = publish();
      const result = writeVersion(s, item, {
        blob_sha: file.sha,
        mime: file.mime,
        width: file.width,
        height: file.height,
        parent_version_id: version,
        source_tool: null,
        gen_meta_json: { composite },
      });
      s.description = { kind: 'compose', item, version: result.num };
      return result;
    }),
  );
}
