import type { Ref } from 'react';
import { Group, Image, Rect, Text } from 'react-konva';
import type Konva from 'konva';
import { useLayoutEffect, useRef } from 'react';
import { token } from '../../ui/components';
import { compositeOp, cutout } from '../overlapLayers';
import type { Tile } from '../geometry';

export function Picture({
  t,
  image,
  ref,
  globalCompositeOperation = compositeOp(t),
}: {
  t: Tile;
  image?: CanvasImageSource;
  ref?: Ref<Konva.Image>;
  globalCompositeOperation?: GlobalCompositeOperation;
}) {
  return (
    <Image
      ref={ref}
      image={image}
      width={t.w}
      height={t.h}
      cornerRadius={cutout(t) ? 0 : 10}
      globalCompositeOperation={globalCompositeOperation}
      listening={false}
    />
  );
}
export function Pill({
  x,
  y,
  scale,
  text,
  right,
  color,
}: {
  x: number;
  y: number;
  scale: number;
  text: string;
  right?: boolean;
  color?: string;
}) {
  const font = token('font-family');
  const group = useRef<Konva.Group>(null);
  const label = useRef<Konva.Text>(null);
  const backdrop = useRef<Konva.Rect>(null);
  useLayoutEffect(() => {
    const width = (label.current?.width() ?? 0) + 14;
    backdrop.current?.width(width);
    group.current?.x(right ? x - width / scale : x);
  }, [right, scale, text, x]);
  return (
    <Group ref={group} y={y} scaleX={1 / scale} scaleY={1 / scale} listening={false}>
      <Rect ref={backdrop} height={18} fill={token('glass')} cornerRadius={999} />
      <Text
        ref={label}
        x={7}
        height={18}
        verticalAlign="middle"
        text={text}
        fontSize={11}
        fontFamily={font}
        fill={color ?? token('text')}
      />
    </Group>
  );
}
