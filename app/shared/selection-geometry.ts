import type { Item } from './schemas/item.js';
import type { Selection } from './schemas/discussion.js';
export const titleOf = (t: Pick<Item, 'kind' | 'data_json'>) =>
  String(
    t.data_json.name ??
      t.data_json.text ??
      { image: '圖片', video: '影片', note: '備註', stroke: '標註', group: '群組', html: '網頁' }[t.kind],
  );

type Rect = Selection['world_rect_json'];
type ImageRect = Pick<Item, 'x' | 'y' | 'w' | 'h' | 'rotation'>;
function corners<T>(w: number, h: number, project: (x: number, y: number) => T): [T, T, T, T] {
  return [project(0, 0), project(w, 0), project(w, h), project(0, h)];
}
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function extent(points: number[][]): Rect {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]),
    x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
function angle(image: ImageRect) {
  return (image.rotation * Math.PI) / 180;
}
// Rotation pivots around the item's top-left corner. The relative coordinates are not clipped.
export function worldToItem(image: ImageRect, point: { x: number; y: number }) {
  if (image.w <= 0 || image.h <= 0) return null;
  const x = point.x - image.x,
    y = point.y - image.y,
    a = angle(image),
    c = Math.cos(a),
    s = Math.sin(a);
  return { u: (c * x + s * y) / image.w, v: (c * y - s * x) / image.h };
}
export function itemToWorld(image: ImageRect, point: { u: number; v: number }) {
  const x = point.u * image.w,
    y = point.v * image.h,
    a = angle(image),
    c = Math.cos(a),
    s = Math.sin(a);
  return { x: image.x + c * x - s * y, y: image.y + s * x + c * y };
}
function worldCorners(image: ImageRect) {
  return corners(1, 1, (u, v) => {
    const { x, y } = itemToWorld(image, { u, v });
    return [x, y];
  });
}
export function bounds(image: ImageRect): Rect {
  return extent(worldCorners(image));
}
// Intersect a convex polygon with one axis-aligned half-plane.
function clip(points: number[][], axis: number, edge: number, sign: number) {
  const result: number[][] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[(i + points.length - 1) % points.length],
      q = points[i];
    const dp = sign * (p[axis] - edge),
      dq = sign * (q[axis] - edge);
    if (dp < 0 !== dq < 0) {
      const t = dp / (dp - dq);
      result.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
    if (dq >= 0) result.push(q);
  }
  return result;
}
// A canvas rotation pivots around the image's top-left corner.
export function intersection(image: ImageRect, area: Rect) {
  if (image.w <= 0 || image.h <= 0 || area.w <= 0 || area.h <= 0) return null;
  const normalize = ([x, y]: number[]) => {
    const { u, v } = worldToItem(image, { x, y })!;
    return [u, v];
  };
  // Keep the four screenshot corners (even outside the card). The clipped AABB is for media crops only.
  const areaCorners = corners(area.w, area.h, (dx, dy) => worldToItem(image, { x: area.x + dx, y: area.y + dy })!);
  const local = areaCorners.map(({ u, v }) => [u, v]);
  const left = Math.min(...local.map(([x]) => x)),
    right = Math.max(...local.map(([x]) => x));
  const top = Math.min(...local.map(([, y]) => y)),
    bottom = Math.max(...local.map(([, y]) => y));
  if (left >= 1 || right <= 0 || top >= 1 || bottom <= 0) return null;
  const world = worldCorners(image);
  if (
    world.every(([x]) => x <= area.x) ||
    world.every(([x]) => x >= area.x + area.w) ||
    world.every(([, y]) => y <= area.y) ||
    world.every(([, y]) => y >= area.y + area.h)
  )
    return null;
  const eps = 1e-12;
  const contained = left >= -eps && right <= 1 + eps && top >= -eps && bottom <= 1 + eps;
  const outer = extent(world),
    whole = world.every(
      ([x, y]) => x >= area.x - eps && y >= area.y - eps && x <= area.x + area.w + eps && y <= area.y + area.h + eps,
    );
  if (whole)
    return {
      outer,
      areaCorners,
      world: outer,
      whole,
      clipped: { x: 0, y: 0, w: 1, h: 1 },
      norm: contained ? { x: 0, y: 0, w: 1, h: 1 } : null,
    };
  if (contained) {
    const norm = extent(local.map((p) => p.map(clamp)));
    return { outer, areaCorners, world: area, whole, norm, clipped: norm };
  }
  let polygon: number[][] = world;
  for (const [axis, edge, sign] of [
    [0, area.x, 1],
    [0, area.x + area.w, -1],
    [1, area.y, 1],
    [1, area.y + area.h, -1],
  ])
    polygon = clip(polygon, axis, edge, sign);
  if (polygon.length < 3) return null;
  const clipped = extent(polygon.map((p) => normalize(p).map(clamp))),
    region = extent(polygon);
  if (region.w <= 0 || region.h <= 0 || clipped.w <= 0 || clipped.h <= 0) return null;
  return { outer, areaCorners, world: region, whole, norm: null, clipped };
}
