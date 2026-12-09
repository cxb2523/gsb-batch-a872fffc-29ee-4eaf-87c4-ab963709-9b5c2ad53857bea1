import { bounds } from '@sakkan/shared';
import type { Point, Tile } from './geometry';

export type Box = Point & { w: number; h: number };
export type MinSize = Pick<Box, 'w' | 'h'>;
export type ResizeBox = Box & { rotation: number }; // degrees, around the object's origin
export type Handle = { x: -1 | 0 | 1; y: -1 | 0 | 1 }; // -1 = start edge, 0 = stationary axis
export type Axis = 'x' | 'y';
export type Mark = { axis: Axis; at: number; from: number; to: number };
export type SnapMarks = { guides: Mark[]; gaps: Mark[] };
export type SnapResult<T extends Box = Box> = SnapMarks & { box: T };
export type SnapOptions = { threshold: number; spacing: number; guides: boolean; grid: boolean };
export const SNAP_PIXELS = 6;
export const SNAP_MARGIN = 200;
const axes = ['x', 'y'] as const;
const cross = (axis: Axis) => (axis === 'x' ? 'y' : 'x');
const dim = (axis: Axis) => (axis === 'x' ? 'w' : 'h');
const end = (b: Box, axis: Axis) => b[axis] + b[dim(axis)];
const feature = (b: Box, axis: Axis, edge: Handle[Axis]) => b[axis] + (b[dim(axis)] * (1 + edge)) / 2;
const EPS = 1e-6;
const sizes = (r: Box) => ({ x: r.w, y: r.h });

type TileBox = Pick<Tile, 'id' | 'kind' | 'hidden' | 'x' | 'y' | 'w' | 'h' | 'rotation'>;
type Interval = { start: number; end: number };
type Gap = Interval & { distance: number };
type Lane = Interval & { occupied: Interval[]; gaps: Gap[] };

// A lane is a strip between orthogonal edges. Within it, overlapping boxes form a single
// occupied interval; only consecutive intervals can have a real gap. Build these once.
function lanes(boxes: Box[], axis: Axis): Lane[] {
  const other = cross(axis);
  const edges = Array.from(new Set(boxes.flatMap((b) => [b[other], end(b, other)]))).sort((a, b) => a - b);
  const sorted = [...boxes].sort((a, b) => a[axis] - b[axis]);
  const lanes: Lane[] = [];
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1],
      stop = edges[i];
    const occupied: Interval[] = [],
      gaps: Gap[] = [];
    for (const b of sorted) {
      if (b[other] >= stop || end(b, other) <= start) continue;
      const prev = occupied.at(-1),
        far = end(b, axis);
      if (prev && prev.end >= b[axis]) prev.end = Math.max(prev.end, far);
      else {
        if (prev) gaps.push({ start: prev.end, end: b[axis], distance: b[axis] - prev.end });
        occupied.push({ start: b[axis], end: far });
      }
    }
    if (gaps.length) lanes.push({ start, end: stop, occupied, gaps });
  }
  return lanes;
}

export function snapCandidates(tiles: readonly TileBox[], self: string, viewport: Box, exclude?: ReadonlySet<string>) {
  const boxes: Box[] = [];
  for (const t of tiles) {
    if (t.id === self || exclude?.has(t.id) || t.hidden || t.kind === 'stroke' || t.kind === 'group') continue;
    const b = bounds(t);
    if (axes.every((axis) => b[axis] <= end(viewport, axis) && end(b, axis) >= viewport[axis])) boxes.push(b);
  }
  return { boxes, lanes: { x: lanes(boxes, 'x'), y: lanes(boxes, 'y') } };
}
export type SnapCandidates = ReturnType<typeof snapCandidates>;

type Target = {
  kind: 'align' | 'gap' | 'grid';
  distance: number; // signed change to the measured position
  edge: Handle[Axis];
  gap?: number;
};
function nearest(a: Target | undefined, b: Target): Target {
  return !a || Math.abs(b.distance) < Math.abs(a.distance) - EPS ? b : a;
}
function alignment(b: Box, axis: Axis, edges: readonly Handle[Axis][], boxes: Box[], limit: number) {
  let best: Target | undefined;
  for (const edge of edges) {
    const at = feature(b, axis, edge);
    for (const t of boxes) {
      const distance = feature(t, axis, edge) - at;
      if (Math.abs(distance) <= limit) best = nearest(best, { kind: 'align', edge, distance });
    }
  }
  return best;
}
function neighboring(lane: Lane, b: Box, axis: Axis) {
  const middle = feature(b, axis, 0);
  let i = 0;
  while (i < lane.occupied.length && lane.occupied[i].start <= middle) i++;
  return [lane.occupied[i - 1]?.end, lane.occupied[i]?.start] as const;
}
function laneCross(lane: Lane, b: Box, axis: Axis) {
  const lo = Math.max(lane.start, b[cross(axis)]),
    hi = Math.min(lane.end, end(b, cross(axis)));
  return hi > lo ? (lo + hi) / 2 : undefined;
}
const outside = (gap: Gap, left: number, right: number) => gap.end <= left + EPS || gap.start >= right - EPS;

function gapTarget(b: Box, axis: Axis, edges: readonly Handle[Axis][], lanes: Lane[], limit: number, move: boolean) {
  let best: Target | undefined;
  for (const lane of lanes) {
    if (laneCross(lane, b, axis) === undefined) continue;
    const [left, right] = neighboring(lane, b, axis);
    for (const edge of edges) {
      if (!edge || (edge < 0 ? left === undefined : right === undefined)) continue;
      const at = feature(b, axis, edge);
      for (const gap of lane.gaps) {
        const wanted = edge < 0 ? left! + gap.distance : right! - gap.distance;
        const distance = wanted - at;
        if (Math.abs(distance) > limit) continue;
        const lo = b[axis] + (move || edge < 0 ? distance : 0),
          hi = end(b, axis) + (move || edge > 0 ? distance : 0);
        if ((left !== undefined && lo < left - EPS) || (right !== undefined && hi > right + EPS)) continue;
        if (outside(gap, lo, hi)) best = nearest(best, { kind: 'gap', edge, distance, gap: gap.distance });
      }
    }
  }
  return best;
}
function gridTarget(at: number, spacing: number, limit: number): Target | undefined {
  const distance = Math.round(at / spacing) * spacing - at;
  if (Math.abs(distance) <= limit) return { kind: 'grid', edge: 0, distance };
}
function objectTarget(
  b: Box,
  axis: Axis,
  edges: readonly Handle[Axis][],
  c: SnapCandidates,
  limit: number,
  move: boolean,
) {
  const align = alignment(b, axis, edges, c.boxes, limit),
    gap = gapTarget(b, axis, edges, c.lanes[axis], limit, move);
  // Prefer the closest object target; an alignment wins if both targets are equally close.
  return gap && (!align || Math.abs(gap.distance) < Math.abs(align.distance) - EPS) ? gap : align;
}

function guideMarks(b: Box, axis: Axis, edges: readonly Handle[Axis][], boxes: Box[]): Mark[] {
  const other = cross(axis);
  return edges.flatMap((edge) => {
    const at = feature(b, axis, edge);
    let matched = false,
      from = b[other],
      to = end(b, other);
    for (const t of boxes) {
      if (Math.abs(at - feature(t, axis, edge)) > EPS) continue;
      matched = true;
      from = Math.min(from, t[other]);
      to = Math.max(to, end(t, other));
    }
    return matched ? [{ axis, at, from, to }] : [];
  });
}
function gapMarks(b: Box, axis: Axis, target: Target, lanes: Lane[], move: boolean) {
  const { edge, gap: distance } = target;
  if (distance === undefined) return [];
  const marks = new Map<string, Mark>();
  const add = (at: number, from: number, to: number) => {
    const key = `${from}:${to}`;
    if (!marks.has(key)) marks.set(key, { axis: cross(axis), at, from, to });
  };
  for (const lane of lanes) {
    const at = laneCross(lane, b, axis);
    if (at === undefined) continue;
    const [left, right] = neighboring(lane, b, axis),
      lo = b[axis],
      hi = end(b, axis);
    const actual = edge < 0 ? (left === undefined ? -1 : lo - left) : right === undefined ? -1 : right - hi;
    if (Math.abs(actual - distance) > EPS) continue;
    const matches = lane.gaps.filter((gap) => Math.abs(gap.distance - distance) <= EPS && outside(gap, lo, hi));
    if (!matches.length) continue;
    for (const gap of matches) add(at, gap.start, gap.end);
    if (left !== undefined && (edge < 0 || (move && Math.abs(lo - left - distance) <= EPS))) add(at, left, lo);
    if (right !== undefined && (edge > 0 || (move && Math.abs(right - hi - distance) <= EPS))) add(at, hi, right);
  }
  return [...marks.values()];
}
const moveEdges = [-1, 0, 1] as const;

export function snapMove(box: Box, candidates: SnapCandidates, options: SnapOptions, origin: Point = box): SnapResult {
  const { guides, grid, threshold, spacing } = options;
  const result: SnapResult = { box: { ...box }, guides: [], gaps: [] };
  const targets = axes.map(
    (axis) =>
      (guides ? objectTarget(box, axis, moveEdges, candidates, threshold, true) : undefined) ??
      (grid ? gridTarget(origin[axis], spacing, threshold) : undefined),
  );
  axes.forEach((axis, i) => {
    result.box[axis] += targets[i] ? targets[i].distance : 0;
  });
  if (guides)
    axes.forEach((axis, i) => {
      result.guides.push(...guideMarks(result.box, axis, moveEdges, candidates.boxes));
      const target = targets[i];
      if (target?.kind === 'gap') result.gaps.push(...gapMarks(result.box, axis, target, candidates.lanes[axis], true));
    });
  return result;
}

function rotated(p: Point, angle: number): Point {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}
function resizeGeometry(box: ResizeBox, handle: Handle, centered: boolean) {
  const a = (box.rotation * Math.PI) / 180;
  const pivot = (axis: Axis) => (centered ? 0.5 : (1 - handle[axis]) / 2);
  const corner = (b: ResizeBox): Point => {
    const p = rotated({ x: (b.w * (1 + handle.x)) / 2, y: (b.h * (1 + handle.y)) / 2 }, a);
    return { x: b.x + p.x, y: b.y + p.y };
  };
  const direction = rotated({ x: handle.x * box.w, y: handle.y * box.h }, a);
  const edge = (axis: Axis) => (Math.abs(direction[axis]) < EPS ? 0 : direction[axis] < 0 ? -1 : 1);
  return {
    edge,
    corner,
    by(dw: number, dh: number): ResizeBox {
      const shift = rotated({ x: dw * pivot('x'), y: dh * pivot('y') }, a);
      return { x: box.x - shift.x, y: box.y - shift.y, w: box.w + dw, h: box.h + dh, rotation: box.rotation };
    },
  };
}
export function clampResize(box: ResizeBox, handle: Handle, min: MinSize, centered = false) {
  return resizeGeometry(box, handle, centered).by(Math.max(0, min.w - box.w), Math.max(0, min.h - box.h));
}

type Constraint = Target & { dw: number; dh: number; axis: Axis };
function resizeTarget(
  box: ResizeBox,
  axis: Axis,
  g: ReturnType<typeof resizeGeometry>,
  c: SnapCandidates,
  o: SnapOptions,
) {
  const edge = g.edge(axis);
  if (!edge) return;
  const target =
    (o.guides && objectTarget(bounds(box), axis, [edge], c, o.threshold, false)) ||
    (o.grid && gridTarget(g.corner(box)[axis], o.spacing, o.threshold));
  if (!target) return;
  const measure = (b: ResizeBox) => (target.kind === 'grid' ? g.corner(b)[axis] : feature(bounds(b), axis, edge));
  const base = measure(box);
  return { ...target, axis, dw: measure(g.by(1, 0)) - base, dh: measure(g.by(0, 1)) - base };
}
function dimensionsFor(box: ResizeBox, constraints: Constraint[], handle: Handle, ratio: boolean, min: MinSize): Point {
  const { x, y } = sizes(box);
  const valid = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y) && x + p.x >= min.w && y + p.y >= min.h;
  const [a, b] = constraints;
  if (a && b && !ratio && handle.x && handle.y) {
    const det = a.dw * b.dh - a.dh * b.dw;
    if (Math.abs(det) > EPS) {
      const p = { x: (a.distance * b.dh - b.distance * a.dh) / det, y: (b.distance * a.dw - a.distance * b.dw) / det };
      if (valid(p)) return p;
    }
  }
  const choices = constraints
    .flatMap((c) => {
      if (ratio) {
        const k = c.distance / (c.dw * x + c.dh * y);
        return [{ c, p: { x: k * x, y: k * y } }];
      }
      const dw = handle.x ? c.dw : 0,
        dh = handle.y ? c.dh : 0;
      const k = c.distance / (dw ** 2 + dh ** 2);
      return [{ c, p: { x: k * dw, y: k * dh } }];
    })
    .filter(({ p }) => valid(p));
  const priority = ({ c }: (typeof choices)[number]) => (c.kind === 'grid' ? 1 : 0);
  choices.sort((a, b) => priority(a) - priority(b) || Math.hypot(a.p.x, a.p.y) - Math.hypot(b.p.x, b.p.y));
  return choices[0]?.p ?? { x: 0, y: 0 };
}

export function snapResize(
  box: ResizeBox,
  candidates: SnapCandidates,
  options: SnapOptions,
  handle: Handle,
  keepRatio: boolean,
  min: number | MinSize = 0,
  centered = false,
): SnapResult<ResizeBox> {
  const g = resizeGeometry(box, handle, centered);
  const targets = axes.flatMap((axis) => resizeTarget(box, axis, g, candidates, options) ?? []);
  const change = dimensionsFor(box, targets, handle, keepRatio, typeof min === 'number' ? { w: min, h: min } : min);
  const result: SnapResult<ResizeBox> = { box: g.by(change.x, change.y), guides: [], gaps: [] };
  if (options.guides) {
    const b = bounds(result.box);
    for (const axis of axes) {
      const edge = g.edge(axis);
      if (!edge) continue;
      result.guides.push(...guideMarks(b, axis, [edge], candidates.boxes));
      const t = targets.find((t) => t.axis === axis && t.kind === 'gap');
      if (t && Math.abs(t.dw * change.x + t.dh * change.y - t.distance) <= EPS)
        result.gaps.push(...gapMarks(b, axis, t, candidates.lanes[axis], false));
    }
  }
  return result;
}
