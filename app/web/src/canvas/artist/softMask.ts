import type { Tile } from '../geometry';

export type SoftMaskStroke = { mode: 'erase' | 'restore'; size: number; softness: number; points: number[] };
export type SoftMask = { strokes: SoftMaskStroke[]; disabled?: boolean };
export const maskLimits = { strokes: 500, coords: 20_000 };
const empty: SoftMask = { strokes: [] };
const cache = new WeakMap<object, SoftMask>();
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const unit = (v: unknown): v is number => finite(v) && v >= 0 && v <= 1;
// Same admission and coordinate accounting as blobs/soft-mask.ts. Never render a truncated oversized mask.
export function readSoftMask(raw: unknown): SoftMask {
  if (!object(raw) || !Array.isArray(raw.strokes) || raw.strokes.length > maskLimits.strokes) return empty;
  let coords = 0;
  const strokes: SoftMaskStroke[] = [];
  for (const s of raw.strokes) {
    if (
      !object(s) ||
      (s.mode !== 'erase' && s.mode !== 'restore') ||
      !unit(s.size) ||
      !s.size ||
      !finite(s.softness) ||
      !Array.isArray(s.points) ||
      !s.points.length ||
      s.points.length % 2
    )
      continue;
    if ((coords += s.points.length) > maskLimits.coords) return empty;
    if (s.points.every(unit))
      strokes.push({ mode: s.mode, size: s.size, softness: Math.max(0, Math.min(1, s.softness)), points: s.points });
  }
  return strokes.length ? { strokes, disabled: raw.disabled === true } : empty;
}
export function maskOf(t: Tile): SoftMask {
  const raw = t.data_json.soft_mask;
  if (!object(raw)) return empty;
  const cached = cache.get(raw);
  if (cached) return cached;
  const parsed = readSoftMask(raw);
  cache.set(raw, parsed);
  return parsed;
}
export const hasMask = (t: Tile) => {
  const m = maskOf(t);
  return !m.disabled && !!m.strokes.length;
};
const surface = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
type Size = { width: number; height: number };
// Version dimensions can precede EXIF orientation. The decoded thumbnail tells us which axis is long.
export function maskSourceSize(t: Tile, decoded: Size): Size {
  const v = t.current_version;
  if (!v?.width || !v.height) return decoded;
  const swapped = (v.width - v.height) * (decoded.width - decoded.height) < 0;
  return swapped ? { width: v.height, height: v.width } : { width: v.width, height: v.height };
}
// Brush radius and distance between dabs are measured in SOURCE pixels, never stretched tile coordinates.
// Use a canvas at preview resolution; at original resolution sample pixel centres just as the PNG exporter does.
function paint(
  data: ImageData,
  s: SoftMaskStroke,
  from: number,
  source: Size,
  budget: { dabs: number; pixels: number },
) {
  const { width: w, height: h } = source,
    sx = data.width / w,
    sy = data.height / h;
  const r = Math.max(1, (Math.min(w, h) * s.size) / 2),
    inner = r * (1 - s.softness),
    spacing = Math.max(1, r * 0.25);
  const dab = (cx: number, cy: number) => {
    const x0 = Math.max(0, Math.ceil((cx - r) * sx - 0.5)),
      x1 = Math.min(data.width - 1, Math.floor((cx + r) * sx - 0.5));
    const y0 = Math.max(0, Math.ceil((cy - r) * sy - 0.5)),
      y1 = Math.min(data.height - 1, Math.floor((cy + r) * sy - 0.5));
    if (--budget.dabs < 0 || (budget.pixels -= (x1 - x0 + 1) * (y1 - y0 + 1)) < 0) return false;
    for (let y = y0; y <= y1; y++) {
      const dy2 = ((y + 0.5) / sy - cy) ** 2;
      for (let x = x0, i = (y * data.width + x0) * 4 + 3; x <= x1; x++, i += 4) {
        const d2 = ((x + 0.5) / sx - cx) ** 2 + dy2;
        if (d2 > r * r) continue;
        const a = 0.92 * (d2 <= inner * inner ? 1 : (r - Math.sqrt(d2)) / (r - inner));
        const v = data.data[i];
        data.data[i] = Math.round(s.mode === 'erase' ? v * (1 - a) : v + (255 - v) * a);
      }
    }
    return true;
  };
  const p = s.points;
  if (!from && !dab(p[0] * w, p[1] * h)) return false;
  for (let i = Math.max(2, from); i < p.length; i += 2) {
    const x = p[i - 2] * w,
      y = p[i - 1] * h,
      dx = p[i] * w - x,
      dy = p[i + 1] * h - y;
    const n = Math.ceil(Math.hypot(dx, dy) / spacing);
    for (let k = 1; k <= n; k++) if (!dab(x + dx * (k / n), y + dy * (k / n))) return false;
  }
  return true;
}
function raster(w: number, h: number, source: Size) {
  const canvas = surface(w, h),
    ctx = canvas.getContext('2d')!,
    data = ctx.createImageData(w, h);
  data.data.fill(255);
  return {
    canvas,
    ctx,
    data,
    source,
    budget: { dabs: 100_000, pixels: 128_000_000 },
    failed: false,
    done: [] as { stroke: SoftMaskStroke; count: number }[],
  };
}
function extend(state: ReturnType<typeof raster>, strokes: SoftMaskStroke[]) {
  for (let i = Math.max(0, state.done.length - 1); i < strokes.length && !state.failed; i++) {
    const s = strokes[i],
      from = state.done[i]?.count ?? 0;
    if (from < s.points.length) {
      if (!paint(state.data, s, from, state.source, state.budget)) {
        state.failed = true;
        break;
      }
      state.done[i] = { stroke: s, count: s.points.length };
    }
  }
  if (state.failed) {
    state.ctx.fillStyle = 'white';
    state.ctx.fillRect(0, 0, state.canvas.width, state.canvas.height);
  } else state.ctx.putImageData(state.data, 0, 0);
  return state.canvas;
}
export function renderMask(w: number, h: number, mask: SoftMask, source: Size = { width: w, height: h }) {
  return extend(raster(w, h, source), mask.strokes);
}
const textureCache = new WeakMap<
  HTMLImageElement | HTMLCanvasElement,
  ReturnType<typeof raster> & { result: HTMLCanvasElement }
>();
export function maskTexture(pixels: HTMLImageElement | HTMLCanvasElement, strokes: SoftMaskStroke[], source: Size) {
  const w = pixels.width,
    h = pixels.height;
  let state = textureCache.get(pixels);
  if (
    !state ||
    state.canvas.width !== w ||
    state.canvas.height !== h ||
    state.source.width !== source.width ||
    state.source.height !== source.height ||
    state.done.some((d, i) => d.stroke !== strokes[i])
  ) {
    state = { ...raster(w, h, source), result: surface(w, h) };
    textureCache.set(pixels, state);
  }
  const mask = extend(state, strokes),
    ctx = state.result.getContext('2d')!;
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(pixels, 0, 0, w, h);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return state.result;
}
