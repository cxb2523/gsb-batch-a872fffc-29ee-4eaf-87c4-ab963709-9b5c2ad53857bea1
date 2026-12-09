import { describe, it, expect } from 'vitest';
import {
  PSD_BLEND_MODES,
  PSD_BLEND_LABELS,
  PSD_SPECIAL_8_MODES,
  blendPixel,
  compositeLayerIntoBuffer,
  type PsdRgba,
} from '../index.js';
const gray = (v: number, a = 1): PsdRgba => [v, v, v, a];
// Independent opaque grayscale reference values for every transfer function (.6 overlaid by .8).
const expected = [
  0.8,
  0.8,
  0.6,
  0.48,
  0.5,
  0.4,
  0.6,
  0.8,
  0.92,
  1,
  1,
  0.8,
  0.84,
  0.4 * 0.6 + 0.6 * Math.sqrt(0.6),
  0.84,
  1,
  1,
  0.6,
  1,
  0.2,
  0.44,
  0,
  0.75,
  0.6,
  0.6,
  0.6,
  0.8,
];
describe('Photoshop straight RGBA', () => {
  it.each(PSD_BLEND_MODES.map((mode, i) => [mode, expected[i]] as const))(
    '%s matches the scalar reference',
    (blendMode, v) => {
      const pixel = blendPixel(gray(0.6), gray(0.8), { blendMode });
      expect(pixel[0]).toBeCloseTo(v, 10);
      expect(pixel[3]).toBe(1);
      expect(PSD_BLEND_LABELS[blendMode]).toBeTruthy();
    },
  );
  it('uses the Photoshop square-root shadow, not the W3C cubic', () =>
    expect(blendPixel(gray(5 / 255), gray(1), { blendMode: 'soft light' })[0] * 255).toBeCloseTo(35.707, 2));
  it('keeps source-over alpha on a translucent linear-dodge glow', () => {
    const p = blendPixel(gray(0.4, 0.6), [0.8, 0.6, 0.2, 0.6], { blendMode: 'linear dodge' });
    expect(p[3]).toBeCloseTo(0.84, 12);
    expect(p[0]).toBeCloseTo((0.4 * 0.24 + 0.8 * 0.24 + 0.36) / 0.84, 12);
  });
  it('distinguishes Fill from Opacity, and moves intrinsic alpha into Fill only when tsly is off', () => {
    const src = gray(0.8),
      b = gray(0.6),
      blendMode = 'linear dodge';
    const opacity = blendPixel(b, src, { blendMode, opacity: 0.5 })[0];
    const fill = blendPixel(b, src, { blendMode, fillOpacity: 0.5 })[0];
    expect((fill - opacity) * 255).toBeCloseTo(51, 10);
    expect(blendPixel(b, gray(0.8, 0.5), { blendMode })[0]).toBeCloseTo(opacity);
    expect(blendPixel(b, gray(0.8, 0.5), { blendMode, transparencyShapesLayer: false })[0]).toBeCloseTo(fill);
    for (const blendMode of PSD_SPECIAL_8_MODES) {
      expect(blendPixel(b, src, { blendMode, fillOpacity: 0 })).toEqual(b);
      expect(blendPixel(b, gray(0.8, 0.4), { blendMode, transparencyShapesLayer: false })[0]).toBeCloseTo(
        blendPixel(b, src, { blendMode, fillOpacity: 0.4 })[0],
      );
    }
  });
  it('preserves luminance and bounds saturated colors for the four non-separable modes', () => {
    const b: PsdRgba = [0.2, 0.5, 0.8, 1],
      s: PsdRgba = [1, 0.1, 0, 1];
    const lum = (p: PsdRgba) => 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2];
    for (const blendMode of ['hue', 'saturation', 'color', 'luminosity']) {
      const p = blendPixel(b, s, { blendMode });
      expect(lum(p)).toBeCloseTo(lum(blendMode === 'luminosity' ? s : b), 10);
      expect(p.every((x) => x >= 0 && x <= 1)).toBe(true);
    }
  });
  it('agrees with the RGBA8 tile entry point for every mode', () => {
    for (const blendMode of PSD_BLEND_MODES) {
      const s = new Uint8Array([44, 188, 110, 127]),
        b = new Uint8Array([166, 46, 210, 203]);
      const normalized = (v: Uint8Array) => Array.from(v, (x) => x / 255) as PsdRgba;
      const opts = { blendMode, fillOpacity: 0.72, opacity: 0.9 };
      const result = blendPixel(normalized(b), normalized(s), opts);
      expect(Array.from(compositeLayerIntoBuffer(b, s, opts))).toEqual(result.map((x) => Math.round(x * 255)));
    }
  });
});
