import { useLayoutEffect, useRef } from 'react';
import type Konva from 'konva';
import { Group, Rect, Text } from 'react-konva';
import type { StrokeData } from '@sakkan/shared';
import { fontPixels, textBox } from './textStyle';

type Props = {
  id?: string;
  data: Extract<StrokeData, { tool: 'text' }>;
  x: number;
  y: number;
  height: number;
  font: string;
};
export function InkText({ id, data, x, y, height, font }: Props) {
  const text = useRef<Konva.Text>(null),
    rect = useRef<Konva.Rect>(null);
  const size = fontPixels(data.font_size, height),
    px = data.background ? size * textBox.x : 0,
    py = data.background ? size * textBox.y : 0;
  useLayoutEffect(() => {
    if (rect.current && text.current)
      rect.current.size({ width: text.current.width() + 2 * px, height: text.current.height() + 2 * py });
  }, [data, font, size, px, py]);
  return (
    <Group id={id} name={id ? 'annotation' : undefined} x={x} y={y}>
      {data.background && <Rect ref={rect} fill={data.background} cornerRadius={size * textBox.radius} />}
      <Text
        ref={text}
        x={px}
        y={py}
        text={data.text}
        fontFamily={font}
        fontSize={size}
        fill={data.color}
        fontStyle={data.font_size === undefined && data.width > 3 ? 'bold' : 'normal'}
        wrap="none"
      />
    </Group>
  );
}
