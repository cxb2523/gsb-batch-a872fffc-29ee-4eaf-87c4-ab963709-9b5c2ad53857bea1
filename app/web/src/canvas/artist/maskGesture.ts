import type { Point } from '../geometry';
import { maskLimits, type SoftMaskStroke } from './softMask';
export const inside = ({ x, y }: Point) => x >= 0 && x <= 1 && y >= 0 && y <= 1;
const unit = (v: number) => Math.max(0, Math.min(1, v));
// Intersect the POINTER SEGMENT with each unit slab; never project an outside move onto an edge.
function clip(a: Point, b: Point) {
  let lo = 0,
    hi = 1;
  for (const axis of ['x', 'y'] as const) {
    const start = a[axis],
      delta = b[axis] - start;
    if (!delta) {
      if (start < 0 || start > 1) return;
      continue;
    }
    const i = -start / delta,
      j = (1 - start) / delta;
    lo = Math.max(lo, Math.min(i, j));
    hi = Math.min(hi, Math.max(i, j));
    if (lo > hi) return;
  }
  const at = (u: number) => ({ x: unit(a.x + (b.x - a.x) * u), y: unit(a.y + (b.y - a.y) * u) });
  return [at(lo), at(hi)];
}
export function maskGesture(first: Point, brush: Omit<SoftMaskStroke, 'points'>) {
  const strokes = [{ ...brush, points: [first.x, first.y] }];
  let previous = first,
    coords = 2,
    exceeded = false;
  return {
    strokes,
    get exceeded() {
      return exceeded;
    },
    move(p: Point) {
      const a = previous;
      previous = p;
      if (exceeded || (a.x === p.x && a.y === p.y)) return;
      const span = clip(a, p);
      if (!span) return;
      let current = strokes.at(-1)!;
      if (!inside(a)) {
        if (strokes.length >= maskLimits.strokes) {
          exceeded = true;
          return;
        }
        strokes.push((current = { ...brush, points: [] }));
      }
      for (const { x, y } of span) {
        const pts = current.points;
        if (pts.at(-2) === x && pts.at(-1) === y) continue;
        if ((coords += 2) > maskLimits.coords) {
          exceeded = true;
          return;
        }
        pts.push(x, y);
      }
    },
  };
}
