// Mode identifiers match ag-psd. Pass Through is group behaviour, not a pixel blend mode.
export const PSD_BLEND_MODES = [
  'normal',
  'dissolve',
  'darken',
  'multiply',
  'color burn',
  'linear burn',
  'darker color',
  'lighten',
  'screen',
  'color dodge',
  'linear dodge',
  'lighter color',
  'overlay',
  'soft light',
  'hard light',
  'vivid light',
  'linear light',
  'pin light',
  'hard mix',
  'difference',
  'exclusion',
  'subtract',
  'divide',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export type PsdBlendMode = (typeof PSD_BLEND_MODES)[number];
export const PSD_BLEND_LABELS: Record<PsdBlendMode | 'pass through', string> = {
  normal: '正常',
  dissolve: '溶解',
  darken: '變暗',
  multiply: '色彩增值',
  'color burn': '加深顏色',
  'linear burn': '線性加深',
  'darker color': '顏色較深',
  lighten: '變亮',
  screen: '濾色',
  'color dodge': '加亮顏色',
  'linear dodge': '線性加亮（增加）',
  'lighter color': '顏色較淺',
  overlay: '覆蓋',
  'soft light': '柔光',
  'hard light': '實光',
  'vivid light': '強烈光源',
  'linear light': '線性光源',
  'pin light': '小光源',
  'hard mix': '實體疊印',
  difference: '差異化',
  exclusion: '排除',
  subtract: '減去',
  divide: '分割',
  hue: '色相',
  saturation: '飽和度',
  color: '顏色',
  luminosity: '明度',
  'pass through': '穿透',
};
export const PSD_SPECIAL_8_MODES = [
  'color burn',
  'linear burn',
  'color dodge',
  'linear dodge',
  'vivid light',
  'linear light',
  'hard mix',
  'difference',
] as const;
const special = new Set<string>(PSD_SPECIAL_8_MODES);
export type PsdRgba = [number, number, number, number];
type Rgb = readonly [number, number, number];
type Pixel = readonly [number, number, number, number];
type Color = Pixel | Rgb;
export interface PsdBlendOptions {
  blendMode?: string;
  opacity?: number;
  fillOpacity?: number;
  transparencyShapesLayer?: boolean;
  // Mask/clip coverage stays independent of intrinsic transparency (important for tsly=false).
  coverage?: number;
  x?: number;
  y?: number;
  seed?: number;
}
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const lum = (c: Color) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: Color) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function setLum(c: Color, l: number): Rgb {
  const d = l - lum(c),
    r = c[0] + d,
    g = c[1] + d,
    b = c[2] + d,
    n = Math.min(r, g, b),
    x = Math.max(r, g, b);
  const clip = (v: number) => (n < 0 ? l + ((v - l) * l) / (l - n) : x > 1 ? l + ((v - l) * (1 - l)) / (x - l) : v);
  return [clip(r), clip(g), clip(b)];
}
function setSat(c: Color, s: number): Rgb {
  const lo = Math.min(c[0], c[1], c[2]),
    range = sat(c);
  return range ? [((c[0] - lo) * s) / range, ((c[1] - lo) * s) / range, ((c[2] - lo) * s) / range] : [0, 0, 0];
}
const burn = (a: number, b: number) => (a === 1 ? 1 : b === 0 ? 0 : Math.max(0, 1 - (1 - a) / b));
const dodge = (a: number, b: number) => (a === 0 ? 0 : b === 1 ? 1 : Math.min(1, a / (1 - b)));
function channel(mode: string, a: number, b: number, f: number) {
  switch (mode) {
    case 'darken':
      return Math.min(a, b);
    case 'multiply':
      return a * b;
    case 'color burn':
      return burn(a, 1 - (1 - b) * f);
    case 'linear burn':
      return Math.max(0, a - (1 - b) * f);
    case 'lighten':
      return Math.max(a, b);
    case 'screen':
      return a + b - a * b;
    case 'color dodge':
      return dodge(a, b * f);
    case 'linear dodge':
      return Math.min(1, a + b * f);
    case 'overlay':
      return a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'soft light':
      return b <= 0.5 ? 2 * a * b + a * a * (1 - 2 * b) : 2 * a * (1 - b) + Math.sqrt(a) * (2 * b - 1);
    case 'hard light':
      return b < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'vivid light':
      return b < 0.5 ? burn(a, 1 - (1 - 2 * b) * f) : dodge(a, (2 * b - 1) * f);
    case 'linear light':
      return clamp(a + (2 * b - 1) * f);
    case 'pin light':
      return b < 0.5 ? Math.min(a, 2 * b) : Math.max(a, 2 * b - 1);
    case 'hard mix':
      return f === 1 ? Number(a + b >= 1) : clamp((a - (1 - b) * f) / (1 - f));
    case 'difference':
      return Math.abs(a - b * f);
    case 'exclusion':
      return a + b - 2 * a * b;
    case 'subtract':
      return Math.max(0, a - b);
    case 'divide':
      return b === 0 ? 1 : Math.min(1, a / b);
    default:
      return b;
  }
}
function nonSeparable(mode: string, b: Pixel, s: Pixel): Color | undefined {
  switch (mode) {
    case 'hue':
      return setLum(setSat(s, sat(b)), lum(b));
    case 'saturation':
      return setLum(setSat(b, sat(s)), lum(b));
    case 'color':
      return setLum(s, lum(b));
    case 'luminosity':
      return setLum(b, lum(s));
    case 'darker color':
      return lum(b) <= lum(s) ? b : s;
    case 'lighter color':
      return lum(b) >= lum(s) ? b : s;
  }
}
// Deterministic document-space sampling; tile boundaries must never change Dissolve.
function noise(x: number, y: number, seed: number) {
  let v = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77) ^ seed;
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d);
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b);
  return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
}
/** Straight, normalized sRGB RGBA in/out. Opacity affects coverage; Special 8 Fill changes the transfer function inside the overlap. */
export function blendPixel(b: Pixel, s: Pixel, o: PsdBlendOptions = {}): PsdRgba {
  const mode = o.blendMode ?? 'normal',
    fill = clamp(o.fillOpacity ?? 1),
    opacity = clamp(o.opacity ?? 1) * clamp(o.coverage ?? 1);
  let as = s[3] * fill * opacity;
  if (mode === 'dissolve') as = Number(noise(o.x ?? 0, o.y ?? 0, o.seed ?? 0) < as);
  if (!as) return [...b];
  const ab = b[3],
    ao = ab + as * (1 - ab);
  if (!ab) return [s[0], s[1], s[2], ao];
  const inside = special.has(mode),
    intrinsic = inside && o.transparencyShapesLayer === false;
  const f = inside ? fill * (intrinsic ? s[3] : 1) : 1,
    weight = inside ? opacity * (intrinsic ? 1 : s[3]) : as;
  const rgb = nonSeparable(mode, b, s);
  const out: PsdRgba = [0, 0, 0, ao];
  const uncoveredSource = as * (1 - ab),
    backdrop = ab * (1 - weight),
    overlap = ab * weight;
  for (let i = 0; i < 3; i++)
    out[i] = clamp(
      (backdrop * b[i] + uncoveredSource * s[i] + overlap * (rgb?.[i] ?? channel(mode, b[i], s[i], f))) / ao,
    );
  return out;
}
export type PsdByteBuffer = Uint8Array | Uint8ClampedArray;
/** Mutates equally sized straight RGBA8 tiles. Coordinates are document coordinates for stable dissolve. */
export function compositeLayerIntoBuffer(
  dst: PsdByteBuffer,
  src: PsdByteBuffer,
  options: PsdBlendOptions & { width?: number; mask?: PsdByteBuffer } = {},
) {
  if (dst.length !== src.length || dst.length % 4 || (options.mask && options.mask.length !== dst.length / 4))
    throw new RangeError('RGBA 圖層尺寸不符');
  const b: PsdRgba = [0, 0, 0, 0],
    s: PsdRgba = [0, 0, 0, 0],
    o = { ...options };
  const width = options.width ?? dst.length / 4;
  for (let i = 0; i < src.length; i += 4) {
    if (!src[i + 3]) continue;
    if (options.blendMode === 'dissolve') {
      o.x = (options.x ?? 0) + ((i / 4) % width);
      o.y = (options.y ?? 0) + Math.floor(i / 4 / width);
    }
    if (options.mask) o.coverage = ((options.coverage ?? 1) * options.mask[i / 4]) / 255;
    for (let j = 0; j < 4; j++) {
      b[j] = dst[i + j] / 255;
      s[j] = src[i + j] / 255;
    }
    const r = blendPixel(b, s, o);
    for (let j = 0; j < 4; j++) dst[i + j] = Math.round(r[j] * 255);
  }
  return dst;
}
