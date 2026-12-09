import type { Background } from '@sakkan/shared';
import { gridStyle } from '../ui/gridStyle';
import { memo, useState } from 'react';
import type { View } from './geometry';
import { gridLevel, gridSpacing } from './grid';

const overscan = 180;
const GridLayer = memo(function GridLayer({
  setting,
  gap,
  x,
  y,
  active,
  onExit,
}: {
  setting: Background;
  gap: number;
  x: number;
  y: number;
  active: boolean;
  onExit: () => void;
}) {
  // Move one repeating pattern by a compositor transform instead of repainting the viewport on each pan step.
  const { backgroundSize, ...pattern } = gridStyle(setting, gap, { x: overscan, y: overscan });
  return (
    <div
      aria-hidden="true"
      className={'dot-grid' + (active ? ' active' : '')}
      style={{
        ...pattern,
        backgroundSize,
        inset: -overscan,
        transform: `translate3d(${x}px, ${y}px, 0)`,
        display: setting.grid ? undefined : 'none',
      }}
      onTransitionEnd={active ? undefined : onExit}
    />
  );
});

export function DotGrid({ view, setting }: { view: View; setting: Background }) {
  const level = gridLevel(view.scale);
  const [layers, setLayers] = useState([level]);
  if (!layers.includes(level)) setLayers([...layers, level]);
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'clip',
        pointerEvents: 'none',
        transform: view.mirrorWidth === undefined ? undefined : 'scaleX(-1)',
      }}
    >
      {layers.map((layer) => {
        const gap = gridSpacing(view.scale, layer);
        // A common period works for all layers of each pattern (including paper's 5/22 and 7/22 repeats).
        const periodX = gap * (setting.pattern === 'major' ? 4 : setting.pattern === 'paper' ? 35 / 22 : 1);
        const periodY = setting.pattern === 'iso' ? (periodX * Math.sqrt(3)) / 2 : periodX;
        if (Math.max(periodX, periodY) > overscan)
          return (
            <div
              key={layer}
              aria-hidden="true"
              className={'dot-grid' + (layer === level ? ' active' : '')}
              style={{ ...gridStyle(setting, gap, view), display: setting.grid ? undefined : 'none' }}
              onTransitionEnd={() => {
                if (layer !== level) setLayers((old) => old.filter((n) => n !== layer));
              }}
            />
          );
        return (
          <GridLayer
            key={layer}
            setting={setting}
            gap={gap}
            x={view.x % periodX}
            y={view.y % periodY}
            active={layer === level}
            onExit={() => setLayers((old) => old.filter((n) => n !== layer))}
          />
        );
      })}
    </div>
  );
}
