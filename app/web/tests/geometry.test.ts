import { describe, it, expect } from 'vitest';
import { between } from '@sakkan/shared';
import { world, zoom, resolution, visible, isShown, initialView, type Tile } from '../src/canvas/geometry';
describe('infinite canvas', () => {
  it('converts screen coordinates and keeps the pixel under the cursor stationary', () => {
    const p = { x: 200, y: 120 },
      v = { x: -20, y: 40, scale: 2 };
    expect(world(p, v)).toEqual({ x: 110, y: 40 });
    expect(world(p, zoom(p, v, -100))).toEqual(world(p, v));
  });
  it('limits wheel zoom', () => {
    expect(zoom({ x: 0, y: 0 }, initialView, 100000).scale).toBe(0.1);
    expect(zoom({ x: 0, y: 0 }, initialView, -100000).scale).toBe(4);
  });
  it('uses shared thumbnail sizes, reserving the original for a focused image', () => {
    expect(resolution(160, 1, 2, false)).toBe(320);
    expect(resolution(320, 1.1, 1, true)).toBe(1600);
    expect(resolution(1200, 2, 1, false)).toBe(1600);
    expect(resolution(1200, 2, 1, true)).toBe('original');
  });
  it('culls offscreen objects but preserves rotated or panned objects in view', () => {
    const tile = { x: 1500, y: 200, w: 20, h: 1200, rotation: 0 };
    expect(visible(tile, initialView, 1000, 600)).toBe(false);
    expect(visible({ ...tile, rotation: 90 }, initialView, 1000, 600)).toBe(true);
    expect(visible(tile, { x: -1400, y: 0, scale: 1 }, 1000, 600)).toBe(true);
  });
  it('hides descendants of a hidden group; cycles do not hang the renderer', () => {
    const group = { id: 'a', hidden: true } as Tile,
      child = { id: 'b', parent_id: 'a' } as Tile;
    const index = new Map([
      ['a', group],
      ['b', child],
    ]);
    expect(isShown(child, index)).toBe(false);
    group.hidden = false;
    expect(isShown(child, index)).toBe(true);
    group.parent_id = 'b';
    expect(isShown(child, index)).toBe(false);
  });
  it('places an item between adjacent server z keys', () => {
    for (const [a, b] of [
      ['a000', 'a001'],
      ['a', 'a0'],
      ['', 'a000'],
    ]) {
      const mid = between(a, b);
      expect(a < mid && mid < b).toBe(true);
    }
    expect(between('a001') > 'a001').toBe(true);
  });
});
