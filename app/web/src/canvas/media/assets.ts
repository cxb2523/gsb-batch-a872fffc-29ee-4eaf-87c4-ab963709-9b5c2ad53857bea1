import { api } from '../../api/client';
import type { Tile } from '../geometry';
import { imageUrl, loadImage, type Quality } from '../layerAssets';
import type { Frame, FrameSource } from './frames';

export const original = (id: string, t: Tile) => imageUrl(id, t.current_version!.blob_sha, 'original');
export const posterUrl = (id: string, t: Tile, quality: Quality) => {
  const sha = t.current_version?.poster_sha;
  return sha ? imageUrl(id, sha, quality) : '';
};
export async function posterFrame({ id, t, quality, cached }: FrameSource): Promise<Frame | undefined> {
  if (cached) return cached;
  const url = posterUrl(id, t, quality);
  return url ? { image: await loadImage(url) } : undefined;
}
export function putPoster(id: string, t: Tile, body: Uint8Array) {
  return api('putPoster', {
    params: { id, item_id: t.id, version_id: t.current_version_id! },
    body: new Uint8Array(body),
  });
}
