import { THUMB_SIZES, type ResponseOf, type Work } from '@sakkan/shared';
import type { ZoomAction } from './shortcuts';
export type View = NonNullable<Work['viewport_json']> & { mirrorWidth?: number };
export type Scene = ResponseOf<'getWork'>;
export type Tile = Scene['items'][number];
export type Point = { x: number; y: number };
export const easeOut = (progress: number) => 1 - (1 - progress) ** 3;
export const initialView: View = { x: 0, y: 0, scale: 1 };
export const world = (p: Point, v: View) => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });
function scaleAround(p: Point, v: View, nextScale: number): View {
  const scale = Math.min(4, Math.max(0.1, nextScale));
  const w = world(p, v);
  return { scale, x: p.x - w.x * scale, y: p.y - w.y * scale };
}
export function zoom(p: Point, v: View, delta: number): View {
  return scaleAround(p, v, v.scale * Math.exp(-delta * 0.0015));
}
export function keyboardZoom(action: ZoomAction, v: View, size: { width: number; height: number }) {
  const center = { x: size.width / 2, y: size.height / 2 };
  const step = 1.2;
  return scaleAround(center, v, action === 'zoomReset' ? 1 : action === 'zoomIn' ? v.scale * step : v.scale / step);
}
export function resolution(width: number, scale: number, dpr: number, focused: boolean) {
  const pixels = width * scale * dpr;
  return THUMB_SIZES.find((n) => pixels <= n) ?? (focused ? 'original' : THUMB_SIZES[1]);
}
export function visible(
  t: Pick<Tile, 'x' | 'y' | 'w' | 'h' | 'rotation'>,
  v: View,
  width: number,
  height: number,
  margin = 50,
) {
  const a = (t.rotation * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a),
    dx = t.w * c,
    dy = t.w * s,
    ex = -t.h * s,
    ey = t.h * c;
  const x = t.x * v.scale + v.x,
    y = t.y * v.scale + v.y;
  return (
    x + v.scale * Math.max(0, dx, ex, dx + ex) > -margin &&
    x + v.scale * Math.min(0, dx, ex, dx + ex) < width + margin &&
    y + v.scale * Math.max(0, dy, ey, dy + ey) > -margin &&
    y + v.scale * Math.min(0, dy, ey, dy + ey) < height + margin
  );
}
export { titleOf } from '@sakkan/shared';
export const opacityOf = (t: Tile) =>
  typeof t.data_json.opacity === 'number' ? Math.min(1, Math.max(0, t.data_json.opacity)) : 1;
export const byZ = (a: Pick<Tile, 'z' | 'id'>, b: Pick<Tile, 'z' | 'id'>) =>
  a.z < b.z ? -1 : a.z > b.z ? 1 : a.id.localeCompare(b.id);
export function isShown(t: Tile, index: Map<string, Tile>) {
  const seen = new Set<string>();
  let node: Tile | undefined = t;
  while (node) {
    if (node.hidden || seen.has(node.id)) return false;
    seen.add(node.id);
    node = node.parent_id ? index.get(node.parent_id) : undefined;
  }
  return true;
}
