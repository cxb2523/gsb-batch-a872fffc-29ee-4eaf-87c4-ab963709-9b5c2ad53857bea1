import sharp from 'sharp';
import { fail } from '../works/paths.js';

type SoftMaskStroke = { mode: 'erase' | 'restore'; size: number; softness: number; points: number[] };
export type SoftMask = { strokes: SoftMaskStroke[]; disabled?: boolean };
const overBudget = () => fail(413, '橡皮擦筆畫超過處理上限，請縮小素材或減少筆畫');
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const unit = (v: unknown): v is number => finite(v) && v >= 0 && v <= 1;

// Invalid strokes in old/hand-edited cards are ignored. Never quietly export a *partial* oversized mask.
export function readSoftMask(value: unknown): SoftMask | undefined {
  if (!object(value) || !Array.isArray(value.strokes)) return;
  if (value.strokes.length > 500) overBudget();
  const strokes: SoftMaskStroke[] = [];
  let coords = 0;
  for (const s of value.strokes) {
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
    if ((coords += s.points.length) > 20_000) overBudget();
    if (s.points.every(unit))
      strokes.push({ mode: s.mode, size: s.size, softness: Math.max(0, Math.min(1, s.softness)), points: s.points });
  }
  return strokes.length ? { strokes, disabled: value.disabled === true } : undefined;
}
// Counts alone don't bound a large brush footprint, or a long segment with a tiny brush.
export const maskBudget = () => ({ dabs: 100_000, pixels: 128_000_000 });
// Dabs are circular in the upright source, not in a stretched canvas card. Limit only the working
// resolution of a huge source; the aspect ratio and normalized stroke coordinates stay unchanged.
export async function tileSoftMask(
  mask: SoftMask,
  natural: { width: number; height: number },
  width: number,
  height: number,
  budget = maskBudget(),
) {
  const edge = Math.max(natural.width, natural.height);
  const scale = edge <= 4096 ? 1 : Math.min(4096, Math.max(width, height)) / edge;
  const baseW = Math.max(1, Math.round(natural.width * scale)),
    baseH = Math.max(1, Math.round(natural.height * scale));
  const pixels = rasterizeSoftMask(mask, baseW, baseH, budget);
  if (width === baseW && height === baseH) return pixels;
  return sharp(pixels, { raw: { width: baseW, height: baseH, channels: 1 } })
    .resize(width, height, { fit: 'fill' })
    .extractChannel(0)
    .raw()
    .toBuffer();
}
export function rasterizeSoftMask(mask: SoftMask, width: number, height: number, budget = maskBudget()): Uint8Array {
  const out = new Uint8Array(width * height).fill(255);
  for (const { mode, size, softness, points } of mask.strokes) {
    const radius = Math.max(1, (size * Math.min(width, height)) / 2),
      inner = radius * (1 - Math.max(0, Math.min(1, softness))),
      spacing = Math.max(1, radius * 0.25);
    function dab(cx: number, cy: number) {
      // A pixel covers [x,x+1) × [y,y+1); sample at its centre.
      const x0 = Math.max(0, Math.ceil(cx - radius - 0.5)),
        x1 = Math.min(width - 1, Math.floor(cx + radius - 0.5));
      const y0 = Math.max(0, Math.ceil(cy - radius - 0.5)),
        y1 = Math.min(height - 1, Math.floor(cy + radius - 0.5));
      if (--budget.dabs < 0 || (budget.pixels -= (x1 - x0 + 1) * (y1 - y0 + 1)) < 0) overBudget();
      for (let y = y0; y <= y1; y++) {
        const dy2 = (y + 0.5 - cy) ** 2;
        for (let x = x0, i = y * width + x0; x <= x1; x++, i++) {
          const d2 = (x + 0.5 - cx) ** 2 + dy2;
          if (d2 > radius * radius) continue;
          const falloff = d2 <= inner * inner ? 1 : (radius - Math.sqrt(d2)) / (radius - inner);
          const amount = falloff * 0.92;
          out[i] =
            mode === 'erase'
              ? Math.round(out[i] * (1 - amount))
              : Math.min(255, Math.round(out[i] + (255 - out[i]) * amount));
        }
      }
    }
    let x = points[0] * width,
      y = points[1] * height;
    dab(x, y);
    for (let i = 2; i < points.length; i += 2) {
      const nextX = points[i] * width,
        nextY = points[i + 1] * height;
      const dx = nextX - x,
        dy = nextY - y,
        steps = Math.ceil(Math.hypot(dx, dy) / spacing);
      for (let k = 1; k <= steps; k++) dab(x + dx * (k / steps), y + dy * (k / steps));
      x = nextX;
      y = nextY;
    }
  }
  return out;
}
