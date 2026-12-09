import type { Point, Tile } from '../geometry';
import type { Rect } from '../../comments/model';
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export const initialCrop: Rect = { x: 0.15, y: 0.15, w: 0.7, h: 0.7 };
export const aspects = { 自由: 0, '1:1': 1, '3:4': 3 / 4, '16:9': 16 / 9 };
export function cropSourceSize(t: Tile, image?: HTMLImageElement, psd = false) {
  if (image?.naturalWidth && image.naturalHeight) return { width: image.naturalWidth, height: image.naturalHeight };
  const v = t.current_version;
  return psd && v?.width && v.height ? { width: v.width, height: v.height } : { width: t.w, height: t.h };
}
export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export function fitAspect(r: Rect, k: number): Rect {
  if (!k) return r;
  const w = Math.min(r.w, r.h * k),
    h = w / k;
  return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
}
export function resizeCrop(start: Point, at: Point, k: number, min: Point, direction?: Corner): Rect {
  const sx = direction ? (direction.endsWith('e') ? 1 : -1) : at.x >= start.x ? 1 : -1,
    sy = direction ? (direction.startsWith('s') ? 1 : -1) : at.y >= start.y ? 1 : -1;
  const mx = sx === 1 ? 1 - start.x : start.x,
    my = sy === 1 ? 1 - start.y : start.y;
  let w = clamp(sx * (at.x - start.x), Math.min(min.x, mx), mx),
    h = clamp(sy * (at.y - start.y), Math.min(min.y, my), my);
  if (k) {
    w = Math.min(mx, my * k, Math.max(w, h * k, min.x, min.y * k));
    h = w / k;
  }
  return { x: sx === 1 ? start.x : start.x - w, y: sy === 1 ? start.y : start.y - h, w, h };
}
