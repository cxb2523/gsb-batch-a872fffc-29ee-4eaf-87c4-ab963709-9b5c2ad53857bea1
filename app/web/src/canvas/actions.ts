import { between, type RequestOf } from '@sakkan/shared';
import { api } from '../api/client';
import { patch, select } from '../api/workspace';
import { byZ, type Scene, type Tile } from './geometry';
export const update = (scene: Scene, t: Tile, fields: Omit<RequestOf<'patchItem'>['body'], 'rev'>) =>
  patch(scene.work.id, t.id, { rev: t.rev, ...fields });
async function reorder(scene: Scene, t: Tile, at: number) {
  const all = scene.items.filter((i) => i.parent_id === t.parent_id && i.id !== t.id).sort(byZ);
  const pos = Math.max(0, Math.min(all.length, at));
  await update(scene, t, { z: between(all[pos - 1]?.z, all[pos]?.z) });
}
export async function step(scene: Scene, t: Tile, delta: number) {
  const all = scene.items.filter((i) => i.parent_id === t.parent_id).sort(byZ);
  const index = all.findIndex((i) => i.id === t.id);
  if (index + delta < 0 || index + delta >= all.length) return;
  await reorder(scene, t, index + delta);
}
export async function duplicate(scene: Scene, t: Tile) {
  const id = scene.work.id,
    v = t.current_version;
  const copy = await api('createItem', {
    params: { id },
    body: {
      kind: t.kind,
      x: t.x + 24,
      y: t.y + 24,
      w: t.w,
      h: t.h,
      rotation: t.rotation,
      z: between([...scene.items].sort(byZ).at(-1)?.z),
      parent_id: t.parent_id,
      data_json: { ...t.data_json },
      hidden: false,
      locked: false,
    },
  });
  if (v)
    await api('createVersion', {
      params: { id, item_id: copy.id },
      body: {
        parent_version_id: null,
        blob_sha: v.blob_sha,
        mime: v.mime,
        copy_from_version_id: t.current_version_id ?? undefined,
        media_json: v.media_json,
        width: v.width,
        height: v.height,
        source_tool: null,
        gen_meta_json: null,
      },
    });
  select(copy.id);
}
