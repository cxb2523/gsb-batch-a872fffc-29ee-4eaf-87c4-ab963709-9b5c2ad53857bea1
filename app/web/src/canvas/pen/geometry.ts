import type { StrokeData } from '@sakkan/shared';
import { screen } from '../../comments/model';
import { world, type Point, type Tile, type View } from '../geometry';

type ImageRect = Pick<Tile, 'x' | 'y' | 'w' | 'h' | 'rotation'>;
const unit = (n: number) => Math.max(0, Math.min(1, n));
function rotate(x: number, y: number, degrees: number) {
  const rad = (degrees * Math.PI) / 180,
    c = Math.cos(rad),
    s = Math.sin(rad);
  return { x: c * x - s * y, y: s * x + c * y };
}
export function localPoint(at: Point, image: ImageRect) {
  return rotate(at.x - image.x, at.y - image.y, -image.rotation);
}
export function imagePoint(p: Point, image: ImageRect, view: View) {
  const local = localPoint(world(p, view), image);
  return { x: unit(local.x / image.w), y: unit(local.y / image.h) };
}
export function screenPoint(p: Point, image: ImageRect, view: View) {
  const d = rotate(p.x * image.w, p.y * image.h, image.rotation);
  return screen({ x: image.x + d.x, y: image.y + d.y }, view);
}
export function naturalSize(t: Tile) {
  return { width: t.current_version?.width || t.w, height: t.current_version?.height || t.h };
}
// Keep the head within short shafts and preserve its aspect ratio at every angle.
export function arrowHead(length: number, width: number) {
  const pointerLength = Math.min(length, 4 * width);
  return { pointerLength, pointerWidth: pointerLength * 0.8 };
}
// Iterative Ramer–Douglas–Peucker in image pixels. Increase tolerance only if the saved line is still too large.
function simplifyAt(points: number[], width: number, height: number, tolerance: number) {
  const last = points.length - 2;
  const keep = new Set([0, last]),
    stack = [[0, last]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = (points[b] - points[a]) * width,
      dy = (points[b + 1] - points[a + 1]) * height,
      length = dx * dx + dy * dy;
    let best = tolerance * tolerance,
      pivot = -1;
    for (let i = a + 2; i < b; i += 2) {
      const x = (points[i] - points[a]) * width,
        y = (points[i + 1] - points[a + 1]) * height;
      const u = length ? unit((x * dx + y * dy) / length) : 0,
        distance = (x - u * dx) ** 2 + (y - u * dy) ** 2;
      if (distance > best) {
        best = distance;
        pivot = i;
      }
    }
    if (pivot !== -1) {
      keep.add(pivot);
      stack.push([a, pivot], [pivot, b]);
    }
  }
  return [...keep].sort((a, b) => a - b).flatMap((i) => [points[i], points[i + 1]]);
}
export function simplifyPen(points: number[], width: number, height: number) {
  if (points.length <= 4) return points;
  let tolerance = 0.7;
  let result = simplifyAt(points, width, height, tolerance);
  while (result.length > 1024) {
    tolerance *= 2;
    result = simplifyAt(result, width, height, tolerance);
  }
  return result;
}
export function appendPoint(data: Exclude<StrokeData, { tool: 'text' }>, p: Point): typeof data {
  const points = data.points;
  if (points.at(-2) === p.x && points.at(-1) === p.y) return data;
  return { ...data, points: data.tool === 'pen' ? [...points, p.x, p.y] : [points[0], points[1], p.x, p.y] };
}
