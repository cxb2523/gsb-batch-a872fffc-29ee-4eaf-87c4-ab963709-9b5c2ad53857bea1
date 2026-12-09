import { isPsd, itemToWorld, mediaKind, type RequestOf, type Version } from '@sakkan/shared';
import { api } from '../api/client';
import { applyItems, select, useSpace, viewport } from '../api/workspace';
import { overlapIndex, visibleOverlapLayers } from './overlapLayers';
import { type Scene, type Tile } from './geometry';
import type { MediaSession } from './media/session';
import { mediaKey } from './media/session';

type Side = RequestOf<'createCompareCard'>['body']['left'];
type Pair = [Side, Side];
function comparable(v: Pick<Version, 'mime' | 'media_json' | 'poster_sha'>) {
  return isPsd(v.media_json)
    ? !!v.poster_sha
    : v.mime.startsWith('image/') && mediaKind({ kind: 'image' }, v) === 'image';
}
function current(t: Tile): Side | null {
  return t.kind === 'image' && t.current_version_id && t.current_version && comparable(t.current_version)
    ? { item_id: t.id, version_id: t.current_version_id }
    : null;
}
export function editorComparePair(t: Tile, versions: Version[], items: Tile[]): Pair | null {
  const image = current(t);
  if (!image) return null;
  const images = versions.filter((v) => v.item_id === t.id && comparable(v));
  const index = images.findIndex((v) => v.id === image.version_id);
  if (index >= 0) {
    const adjacent = images[index - 1] ?? images[index + 1];
    if (adjacent) return [{ item_id: t.id, version_id: adjacent.id }, image];
  }
  const center = (tile: Tile) => itemToWorld(tile, { u: 0.5, v: 0.5 });
  const from = center(t),
    byId = new Map(items.map((tile) => [tile.id, tile]));
  const overlaps = overlapIndex(items),
    shown = new Set<string>();
  for (const c of new Set(overlaps.byId.values())) for (const id of visibleOverlapLayers(c.layers, byId)) shown.add(id);
  for (const tile of items)
    if (tile.kind === 'image' && !overlaps.byId.has(tile.id) && visibleOverlapLayers([tile], byId).size)
      shown.add(tile.id);
  let nearest: Side | null = null,
    distance = Infinity;
  for (const tile of items) {
    if (tile.id === t.id) continue;
    const other = current(tile);
    if (!other || !shown.has(tile.id)) continue;
    const to = center(tile),
      d = Math.hypot(to.x - from.x, to.y - from.y);
    if (d < distance) {
      nearest = other;
      distance = d;
    }
  }
  return nearest ? [image, nearest] : null;
}
export function selectionComparePair(items: Tile[]): Pair | null {
  if (items.length !== 2) return null;
  const [a, b] = [...items].sort((a, b) => a.x - b.x || a.y - b.y || a.id.localeCompare(b.id)).map(current);
  return a && b ? [a, b] : null;
}
export async function openCompareCard(scene: Scene, [left, right]: Pair, anchor: Tile, session: MediaSession | null) {
  const id = scene.work.id;
  const { item } = await api('createCompareCard', { params: { id }, body: { left, right, anchor_item_id: anchor.id } });
  if (useSpace.getState().scene?.work.id !== id) return;
  applyItems([item]);
  select(item.id);
  // A full-resolution source can be thousands of world pixels wide. Reveal the new card even if
  // emptyRight had to skip other artwork entirely outside the current view.
  const surface = document.querySelector('.surface');
  if (surface) {
    const { clientWidth: w, clientHeight: h } = surface,
      v = useSpace.getState().view;
    const inset = 32,
      top = 64;
    if (w > 2 * inset && h > top + inset) {
      const scale = Math.max(0.1, Math.min(v.scale, (w - 2 * inset) / item.w, (h - top - inset) / item.h));
      const x = Math.max(inset, Math.min(w - inset - item.w * scale, item.x * scale + v.x)) - item.x * scale;
      const y = Math.max(top, Math.min(h - inset - item.h * scale, item.y * scale + v.y)) - item.y * scale;
      if (x !== v.x || y !== v.y || scale !== v.scale) viewport({ x, y, scale });
    }
  }
  await session?.openPage(mediaKey({ ...item, current_version: null }));
}
