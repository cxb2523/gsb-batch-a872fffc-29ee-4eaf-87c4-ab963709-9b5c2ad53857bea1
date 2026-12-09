import type { Point } from '../canvas/geometry';
import type { Size } from './model';
// Bubble anchors are the bottom left corner: touching the right or top edge is offscreen.
export function bubbleIntersects(p: Point, dimensions: { w: number; h: number }, scale: number, size: Size) {
  return p.x + dimensions.w * scale > 0 && p.x < size.width && p.y > 0 && p.y - dimensions.h * scale < size.height;
}
