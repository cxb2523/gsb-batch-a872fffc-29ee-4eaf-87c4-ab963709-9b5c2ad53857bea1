import { describe, expect, it } from 'vitest';
import { gridSpacing } from '../src/canvas/grid';
import { SNAP_PIXELS, snapCandidates, snapMove, snapResize, type Box, type SnapOptions } from '../src/canvas/snap';

const rect = (x: number, y: number, w = 100, h = 50) => ({ x, y, w, h });
const viewport = rect(-1000, -1000, 3000, 3000);
const tiles = (boxes: Box[]) =>
  boxes.map((b, i) => ({ ...b, id: String(i), rotation: 0, hidden: false, kind: 'image' as const }));
const candidates = (...boxes: Box[]) => snapCandidates(tiles(boxes), 'self', viewport);
const options: SnapOptions = { guides: true, grid: false, threshold: SNAP_PIXELS, spacing: 22 };
const bottomRight = { x: 1, y: 1 } as const;

describe('snapMove', () => {
  it.each([
    ['left', 'x', rect(103, 400, 140, 70), 100],
    ['center X', 'x', rect(83, 400, 140, 70), 150],
    ['right', 'x', rect(63, 400, 140, 70), 200],
    ['top', 'y', rect(400, 103, 120, 90), 100],
    ['center Y', 'y', rect(400, 83, 120, 90), 125],
    ['bottom', 'y', rect(400, 63, 120, 90), 150],
  ] as const)('aligns %s to the matching feature', (_name, axis, input, at) => {
    const result = snapMove(input, candidates(rect(100, 100)), options);
    expect(result.box[axis]).toBe(input[axis] - 3);
    const across = axis === 'x' ? 'y' : 'x';
    expect(result.guides).toEqual([{ axis, at, from: 100, to: 400 + (across === 'x' ? input.w : input.h) }]);
  });

  it('includes the six-screen-pixel boundary at every zoom, and rejects anything farther', () => {
    const c = candidates(rect(100, 100));
    for (const scale of [0.5, 1, 2, 4]) {
      const threshold = SNAP_PIXELS / scale;
      const input = rect(100 + threshold, 400);
      expect(snapMove(input, c, { ...options, threshold }).box.x).toBe(100);
      expect(snapMove({ ...input, x: input.x + 0.1 }, c, { ...options, threshold }).guides).toEqual([]);
    }
  });

  it('matches consecutive gaps in a horizontal row and marks every matching distance', () => {
    const c = candidates(rect(0, 20), rect(140, 10), rect(280, 15), rect(420, 0));
    const result = snapMove(rect(563, 25), c, options);
    expect(result.box.x).toBe(560);
    expect(result.gaps.map(({ axis, from, to }) => [axis, from, to])).toEqual([
      ['y', 100, 140],
      ['y', 240, 280],
      ['y', 380, 420],
      ['y', 520, 560],
    ]);
  });

  it('matches gaps in a vertical column, including both sides of an inserted object', () => {
    const c = candidates(rect(20, 0), rect(26, 70), rect(30, 210), rect(22, 280));
    const result = snapMove(rect(31, 141), c, options);
    expect(result.box.y).toBe(140);
    expect(result.gaps.map(({ axis, from, to }) => [axis, from, to])).toEqual([
      ['x', 50, 70],
      ['x', 260, 280],
      ['x', 120, 140],
      ['x', 190, 210],
    ]);
    expect(snapMove(rect(330, 141), c, options).gaps).toEqual([]);
  });

  it('filters hidden items, self, strokes and objects outside the expanded viewport; uses rotated bounds', () => {
    const tilesInScene = [
      ...tiles([rect(106, 100), rect(102, 100), rect(103, 100), rect(104, 100)]),
      { ...tiles([rect(150, 20, 70, 50)])[0], id: 'rotated', rotation: 90 },
    ];
    tilesInScene[1].hidden = true;
    const c = snapCandidates(
      [...tilesInScene, { ...tilesInScene[0], id: 'mark', kind: 'stroke' }],
      '2',
      rect(0, 0, 270, 94),
    );
    expect(c.boxes).toHaveLength(1);
    expect(c.boxes[0].x).toBeCloseTo(100);
    expect(c.boxes[0].w).toBeCloseTo(50);
    expect(snapMove(rect(103, 400, 180), c, options).box.x).toBeCloseTo(100);
  });

  it('uses the active world grid spacing and the rotated object origin when supplied', () => {
    const zoom = 0.2,
      spacing = gridSpacing(zoom) / zoom;
    expect(spacing).toBe(88);
    const grid = { ...options, guides: false, grid: true, spacing, threshold: SNAP_PIXELS / zoom };
    expect(snapMove(rect(86, 174), candidates(), grid).box).toEqual(rect(88, 176));
    expect(snapMove(rect(20, 174), candidates(), grid, { x: 86, y: 174 }).box).toEqual(rect(22, 176));
  });

  it('prefers an object even when a grid point is closer, with grid fallback on the other axis', () => {
    const result = snapMove(rect(23, 43, 170), candidates(rect(27, 200)), { ...options, grid: true });
    expect(result.box).toEqual(rect(27, 44, 170));
    expect(result.guides).toHaveLength(1);
  });
});

describe('snapResize', () => {
  it('only snaps the dragged edge and leaves the other edge and fixed corner in place', () => {
    const r = { ...rect(3, 21, 95, 72), rotation: 0 };
    const c = candidates(rect(0, 320), rect(0, 20));
    const result = snapResize(r, c, options, { x: 1, y: 0 }, false);
    expect(result.box).toEqual({ ...r, w: 97 });
    expect(result.guides).toEqual([{ axis: 'x', at: 100, from: 20, to: 370 }]);
  });

  it('keeps the aspect ratio from a snapped corner; free resize (Shift) leaves the other dimension alone', () => {
    const r = { ...rect(10, 10, 88, 44), rotation: 0 };
    const c = candidates(rect(0, 200));
    expect(snapResize(r, c, options, bottomRight, true).box).toEqual({ ...r, w: 90, h: 45 });
    expect(snapResize(r, c, options, bottomRight, false).box).toEqual({ ...r, w: 90 });
  });

  it('snaps the pulled top-left corner to the grid, fixing the opposite corner', () => {
    const r = { ...rect(23, 42, 89, 55), rotation: 0 };
    const result = snapResize(r, candidates(), { ...options, grid: true }, { x: -1, y: -1 }, false);
    expect(result.box).toEqual({ ...rect(22, 44, 90, 53), rotation: 0 });
  });

  it('snaps a rotated box by its moving bounding edge without rotating it further', () => {
    const r = { ...rect(100, 100, 76, 48), rotation: 90 };
    const result = snapResize(r, candidates(rect(50, 500)), options, bottomRight, false);
    expect(result.box.h).toBeCloseTo(50);
    expect(result.box.w).toBeCloseTo(76);
    expect(result.box.rotation).toBe(90);
    expect(result.guides.find((g) => g.axis === 'x')?.at).toBeCloseTo(50);
  });

  it('resizes to match an adjacent gap without moving the opposite edge', () => {
    const r = { ...rect(280, 15, 98, 42), rotation: 0 };
    const result = snapResize(r, candidates(rect(0, 20), rect(140, 10), rect(420, 0)), options, { x: 1, y: 0 }, false);
    expect(result.box).toEqual({ ...r, w: 100 });
    expect(result.gaps.map(({ from, to }) => [from, to])).toEqual([
      [100, 140],
      [380, 420],
    ]);
  });
});
