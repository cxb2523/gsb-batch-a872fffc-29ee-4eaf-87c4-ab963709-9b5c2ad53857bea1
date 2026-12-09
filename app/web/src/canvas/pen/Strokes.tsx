import { memo } from 'react';
import { Arrow, Circle, Ellipse, Group, Line } from 'react-konva';
import type { StrokeData } from '@sakkan/shared';
import { useDisplay } from '../../api/agentView';
import { partialStrokeData, useAgentCursors } from '../agentCursorStore';
import type { Tile } from '../geometry';
import type { Stroke } from './drawing';
import { InkText } from './InkText';
import { arrowHead, naturalSize } from './geometry';

function Ink({
  id,
  data,
  width,
  height,
  font,
}: {
  id?: string;
  data: StrokeData;
  width: number;
  height: number;
  font: string;
}) {
  const points = data.points.map((p, i) => p * (i % 2 ? height : width));
  const [x, y, u = x, v = y] = points;
  const style = {
    id,
    name: id ? 'annotation' : undefined,
    stroke: data.color,
    strokeWidth: data.width,
    hitStrokeWidth: Math.max(10, data.width),
    perfectDrawEnabled: false,
  };
  if (data.tool === 'text') return <InkText id={id} data={data} x={x} y={y} height={height} font={font} />;
  if (data.tool === 'ellipse')
    return (
      <Ellipse
        {...style}
        x={(x + u) / 2}
        y={(y + v) / 2}
        radiusX={Math.max(0.01, Math.abs(u - x) / 2)}
        radiusY={Math.max(0.01, Math.abs(v - y) / 2)}
      />
    );
  if (data.tool === 'arrow')
    return (
      <Arrow
        {...style}
        fill={data.color}
        points={[x, y, u, v]}
        {...arrowHead(Math.hypot(u - x, v - y), data.width)}
        lineCap="round"
        lineJoin="round"
      />
    );
  if (points.length === 2)
    return <Circle id={id} name={style.name} x={x} y={y} radius={data.width / 2} fill={data.color} />;
  return <Line {...style} points={points} tension={0.35} lineCap="round" lineJoin="round" />;
}
function AnimatedStroke({
  id,
  data,
  width,
  height,
  font,
  sampling,
}: {
  id: string;
  data: StrokeData;
  width: number;
  height: number;
  font: string;
  sampling?: boolean;
}) {
  const enabled = useDisplay((s) => s.agent_cursor);
  const progress = useAgentCursors((s) => (!enabled || sampling ? undefined : s.revealing[id]));
  return (
    <Ink
      id={id}
      data={progress !== undefined ? partialStrokeData(data, progress) : data}
      width={width}
      height={height}
      font={font}
    />
  );
}
export const Strokes = memo(function Strokes({
  t,
  strokes,
  draft,
  font,
  sampling,
}: {
  t: Tile;
  strokes?: Stroke[];
  draft?: StrokeData;
  font: string;
  sampling?: boolean;
}) {
  const size = naturalSize(t);
  return (
    <Group clipX={0} clipY={0} clipWidth={t.w} clipHeight={t.h}>
      <Group scaleX={t.w / size.width} scaleY={t.h / size.height}>
        {strokes?.map((s) => (
          <AnimatedStroke key={s.id} {...s} {...size} font={font} sampling={sampling} />
        ))}
        {draft && (
          <Group listening={false}>
            <Ink data={draft} {...size} font={font} />
          </Group>
        )}
      </Group>
    </Group>
  );
});
