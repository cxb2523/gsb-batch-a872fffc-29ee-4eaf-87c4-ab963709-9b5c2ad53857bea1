import { describe, it, expect } from 'vitest';
import { arrowHead, imagePoint, screenPoint, simplifyPen } from '../src/canvas/pen/geometry';
import { fontPixels, fontRatio } from '../src/canvas/pen/textStyle';
import { strokeDataSchema } from '@sakkan/shared';
describe('image annotations', () => {
  it('renders old text at 14 image pixels without a background and round trips a new font size', () => {
    const data = strokeDataSchema.parse({ tool: 'text', text: '亮度', color: '#ffff00', width: 3, points: [0, 0] });
    if (data.tool !== 'text') throw Error('expected text');
    expect(fontPixels(data.font_size, 800)).toBe(14);
    expect(data.background ?? null).toBeNull();
    expect(fontPixels(fontRatio(72, 800), 800)).toBe(72);
  });
  const rect = { x: 40, y: -20, w: 320, h: 90, rotation: 37 },
    view = { x: -123, y: 90, scale: 2.8 };
  it('round trips image fractions through rotation, pan and zoom', () => {
    for (const point of [
      { x: 0, y: 1 },
      { x: 0.93, y: 0.275 },
      { x: 0.5, y: 0.5 },
    ]) {
      const actual = imagePoint(screenPoint(point, rect, view), rect, view);
      expect(actual.x).toBeCloseTo(point.x, 10);
      expect(actual.y).toBeCloseTo(point.y, 10);
    }
    expect(imagePoint(screenPoint({ x: -2, y: 4 }, rect, view), rect, view)).toEqual({ x: 0, y: 1 });
  });
  it('keeps endpoints and corners and discards collinear samples', () => {
    const points = Array.from({ length: 501 }, (_, i) => [i / 1000, 0.2]).flat();
    expect(simplifyPen([...points, 0.5, 0.8, 0.5, 0.8], 800, 600)).toEqual([0, 0.2, 0.5, 0.2, 0.5, 0.8]);
  });
  it('bounds the saved point count even for a long jagged stroke', () => {
    const points = Array.from({ length: 2048 }, (_, i) => [i / 2047, i % 2]).flat();
    const reduced = simplifyPen(points, 2400, 200);
    expect(reduced.length).toBeLessThanOrEqual(1024);
    expect(reduced.slice(0, 2)).toEqual([0, 0]);
    expect(reduced.slice(-2)).toEqual([1, 1]);
  });
  it('sizes triangular arrowheads in source pixels and limits the head to the shaft', () => {
    const head = arrowHead(25, 3);
    expect(head.pointerLength).toBe(12);
    expect(head.pointerWidth).toBeCloseTo(9.6);
    expect(arrowHead(5, 6)).toEqual({ pointerLength: 5, pointerWidth: 4 });
    expect(arrowHead(0, 6)).toEqual({ pointerLength: 0, pointerWidth: 0 });
  });
});
