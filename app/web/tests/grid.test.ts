import { describe, expect, it } from 'vitest';
import { gridLevel, gridSpacing } from '../src/canvas/grid';

import { BACKGROUND_PATTERNS } from '@sakkan/shared';
import { gridStyle } from '../src/ui/gridStyle';
it.each(BACKGROUND_PATTERNS)('does not paint %s at zero and moves the pattern with the viewport', (pattern) => {
  expect(gridStyle({ pattern, grid: 0 }).backgroundImage).toBe('none');
  const style = (x: number) => gridStyle({ pattern, grid: 0.5 }, 22, { x, y: 7 });
  expect(style(0).backgroundImage).not.toBe('none');
  expect(style(0).backgroundPosition).not.toEqual(style(10).backgroundPosition);
});
describe('adaptive dots', () => {
  it('keeps a level until its screen spacing drops below 14px', () => {
    expect(gridLevel(14 / 22)).toBe(0);
    expect(gridLevel(14 / 22 - 0.00001)).toBe(1);
    expect(gridLevel(14 / 44)).toBe(1);
    expect(gridLevel(14 / 44 - 0.00001)).toBe(2);
  });
  it('stays within 14–28px throughout zoom-out', () => {
    for (let percent = 10; percent <= 100; percent++) {
      const gap = gridSpacing(percent / 100);
      expect(gap).toBeGreaterThanOrEqual(14);
      expect(gap).toBeLessThan(28);
    }
    expect(gridSpacing(0.3)).toBeCloseTo(26.4);
    expect(gridSpacing(0.1)).toBeCloseTo(17.6);
  });
  it('preserves the base world spacing while zooming in', () => {
    expect(gridSpacing(1)).toBe(22);
    expect(gridSpacing(4)).toBe(88);
  });
});
