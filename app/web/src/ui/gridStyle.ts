import type { CSSProperties } from 'react';
import { DEFAULT_BACKGROUND, type Background } from '@sakkan/shared';
import type { Point } from '../canvas/geometry';
import { gridSpacing } from '../canvas/grid';

type Pattern = Background['pattern'];
export const patternNames: Record<Pattern, string> = {
  dots: '點',
  lines: '方格線',
  major: '細格加粗格',
  cross: '十字',
  iso: '三角點陣',
  diag: '斜線',
  paper: '紙紋',
};
const origin = { x: 0, y: 0 };
export function gridStyle(
  { grid, pattern }: Pick<Background, 'grid' | 'pattern'> = DEFAULT_BACKGROUND,
  gap = gridSpacing(1),
  at: Point = origin,
): CSSProperties {
  if (!grid) return { backgroundImage: 'none' };
  const color = (factor: number) => `rgba(255,255,255,${grid * factor})`;
  const dot = (factor: number, r = 1) => `radial-gradient(circle,${color(factor)} ${r}px,transparent ${r + 0.25}px)`;
  const layers: { image: string; size: string; position: string }[] = [];
  function tile(image: string, w = gap, h = w, dx = 0, dy = 0) {
    layers.push({ image, size: `${w}px ${h}px`, position: `${at.x + dx}px ${at.y + dy}px` });
  }
  switch (pattern) {
    case 'dots':
      tile(dot(0.3), gap, gap, -gap / 2, -gap / 2);
      break;
    case 'lines':
    case 'major': {
      // Each fourth line replaces the fine line, so their alpha values do not add.
      const lines = pattern === 'major' ? 4 : 1;
      for (const deg of [0, 90]) {
        const stops = Array.from(
          { length: lines },
          (_, i) =>
            `${color(lines === 4 && i === 0 ? 0.24 : 0.12)} ${i * gap}px ${i * gap + 1}px,transparent ${i * gap + 1}px ${(i + 1) * gap}px`,
        );
        tile(`linear-gradient(${deg}deg,${stops.join(',')})`, gap * lines);
      }
      break;
    }
    case 'cross': {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${gap}" height="${gap}" viewBox="0 0 22 22"><path d="M11 7v8M7 11h8" stroke="white" stroke-opacity="${grid * 0.3}" vector-effect="non-scaling-stroke"/></svg>`;
      tile(`url("data:image/svg+xml,${encodeURIComponent(svg)}")`, gap, gap, -gap / 2, -gap / 2);
      break;
    }
    case 'iso': {
      const h = (gap * Math.sqrt(3)) / 2;
      tile(dot(0.3), gap, h, -gap / 2, -h / 2);
      tile(dot(0.3), gap, h);
      break;
    }
    case 'diag':
      tile(
        `linear-gradient(45deg, transparent calc(50% - .5px), ${color(0.12)} calc(50% - .5px) calc(50% + .5px), transparent calc(50% + .5px))`,
      );
      break;
    case 'paper':
      tile(dot(0.2, 0.6), (gap * 5) / 22);
      tile(dot(0.2, 0.45), (gap * 7) / 22, (gap * 7) / 22, (gap * 2) / 22, (gap * 3) / 22);
      break;
  }
  return {
    backgroundImage: layers.map((l) => l.image).join(','),
    backgroundSize: layers.map((l) => l.size).join(','),
    backgroundPosition: layers.map((l) => l.position).join(','),
  };
}
