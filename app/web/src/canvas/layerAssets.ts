import { useEffect, useState } from 'react';
import type { ImageLayer, THUMB_SIZES } from '@sakkan/shared';
import { asset } from '../api/client';
import { byZ } from './geometry';
export function versionLayers(layers: ImageLayer[], version: string | null) {
  return layers.filter((l) => !l.archived_at && l.base_version_id === version).sort(byZ);
}
export type Quality = 'original' | (typeof THUMB_SIZES)[number];
export function imageUrl(id: string, sha: string, size: Quality) {
  return size === 'original' ? asset('getBlob', { id, sha }) : asset('getThumb', { id, sha, size });
}
export async function loadImage(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}
// Share in-flight decodes and recently used thumbnails by their immutable asset URL.
// Limit retention to small images; originals can be tens of MB each.
const thumbnailCache = new Map<string, Promise<HTMLImageElement>>();
const maxThumbnails = 128;
function thumbnail(url: string) {
  const existing = thumbnailCache.get(url);
  const image = existing ?? loadImage(url);
  thumbnailCache.delete(url);
  thumbnailCache.set(url, image);
  if (thumbnailCache.size > maxThumbnails) thumbnailCache.delete(thumbnailCache.keys().next().value!);
  if (!existing) {
    image.then(
      ({ naturalWidth, naturalHeight }) => {
        if (naturalWidth * naturalHeight > 320 * 320 && thumbnailCache.get(url) === image) thumbnailCache.delete(url);
      },
      () => {
        if (thumbnailCache.get(url) === image) thumbnailCache.delete(url);
      },
    );
  }
  return image;
}
export function useImage(url: string) {
  const [source, setSource] = useState<{ url: string; img: HTMLImageElement } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    thumbnail(url)
      .then((img) => {
        if (live) setSource({ url, img });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url]);
  return source?.url === url ? source.img : undefined;
}
