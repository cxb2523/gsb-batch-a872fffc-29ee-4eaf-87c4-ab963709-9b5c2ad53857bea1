import { useState } from 'react';
import { Group, Label, Layer, Line, Tag, Text } from 'react-konva';
import { useStore } from 'zustand';
import { token } from '../ui/components';
import type { View } from './geometry';
import type { Mark } from './snap';
import type { CanvasSnap } from './useCanvasSnap';

function segment({ axis, at, from, to }: Mark, v: View, extend = 0) {
  const other = axis === 'x' ? 'y' : 'x';
  const a = v[axis] + at * v.scale;
  const f = v[other] + from * v.scale - extend,
    t = v[other] + to * v.scale + extend;
  return axis === 'x' ? [a, f, a, t] : [f, a, t, a];
}
export function SnapGuides({ marks, view }: { marks: CanvasSnap['marks']; view: View }) {
  const { guides, gaps } = useStore(marks);
  const [style] = useState(() => ({ guide: token('guide'), white: token('white'), font: token('font-family') }));
  return (
    <Layer name="snap-guides" listening={false}>
      {guides.map((mark, i) => (
        <Line key={i} points={segment(mark, view, 8)} stroke={style.guide} strokeWidth={1} />
      ))}
      {gaps.map((mark, i) => {
        const [x, y, x2, y2] = segment(mark, view);
        const horizontal = mark.axis === 'y',
          dx = horizontal ? 0 : 3,
          dy = horizontal ? 3 : 0;
        return (
          <Group key={i}>
            <Line points={[x, y, x2, y2]} stroke={style.guide} strokeWidth={1} />
            <Line points={[x - dx, y - dy, x + dx, y + dy]} stroke={style.guide} strokeWidth={1} />
            <Line points={[x2 - dx, y2 - dy, x2 + dx, y2 + dy]} stroke={style.guide} strokeWidth={1} />
            <Label
              x={(x + x2) / 2}
              y={(y + y2) / 2}
              ref={(label) => {
                if (label) label.offset({ x: label.width() / 2, y: label.height() / 2 });
              }}
            >
              <Tag fill={style.guide} cornerRadius={999} />
              <Text
                text={String(Math.round(mark.to - mark.from))}
                fontSize={11}
                fontFamily={style.font}
                padding={6}
                fill={style.white}
              />
            </Label>
          </Group>
        );
      })}
    </Layer>
  );
}
