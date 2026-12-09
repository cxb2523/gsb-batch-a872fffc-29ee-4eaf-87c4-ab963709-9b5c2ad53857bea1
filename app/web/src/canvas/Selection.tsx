import { useLayoutEffect, useRef, type RefObject } from 'react';
import Konva from 'konva';
import { Transformer } from 'react-konva';
import { useSpace } from '../api/workspace';
import { Rect } from 'react-konva';
import { type Tile, world } from './geometry';
import { noteLimits } from '@sakkan/shared';
import { clampResize, type Handle } from './snap';
import type { CanvasSnap } from './useCanvasSnap';

export function SelectionOutline({ t, accent }: { t: Tile; accent: string }) {
  const scale = useSpace((s) => s.view.scale);
  const padding = 4 / scale;
  return (
    <Rect
      name="selection-outline"
      x={-padding}
      y={-padding}
      width={t.w + 2 * padding}
      height={t.h + 2 * padding}
      stroke={accent}
      strokeWidth={1.5}
      strokeScaleEnabled={false}
      listening={false}
    />
  );
}

export function Selection({
  shape,
  t,
  scale,
  accent,
  white,
  snap,
  handles = true,
  rotateEnabled = false,
}: {
  shape: RefObject<Konva.Rect | null>;
  t: Tile;
  scale: number;
  accent: string;
  white: string;
  snap?: CanvasSnap;
  handles?: boolean;
  rotateEnabled?: boolean;
}) {
  const note = t.kind === 'note';
  const tr = useRef<Konva.Transformer>(null);
  const event = useRef<MouseEvent | TouchEvent>(null);
  useLayoutEffect(() => {
    if (tr.current && shape.current) {
      tr.current.nodes([shape.current]);
      tr.current.forceUpdate();
    }
  }, [shape, t.w, t.h, t.x, t.y, t.rotation, scale]);
  useLayoutEffect(() => () => snap?.end(t.id), [snap, t.id]);
  return (
    <Transformer
      ref={tr}
      listening={handles}
      resizeEnabled={handles && !t.locked}
      rotateEnabled={rotateEnabled && handles && !t.locked}
      rotateAnchorOffset={24}
      flipEnabled={false}
      ignoreStroke
      padding={4}
      enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
      anchorSize={8}
      anchorCornerRadius={2}
      anchorFill={white}
      anchorStroke={accent}
      anchorStrokeWidth={1.5}
      borderStroke={accent}
      borderStrokeWidth={1.5}
      keepRatio={!note}
      shiftBehavior="inverted"
      onTransformStart={() => snap?.begin(t.id)}
      onTransformEnd={() => {
        event.current = null;
        snap?.end(t.id);
      }}
      anchorDragBoundFunc={(_old, next, e) => {
        event.current = e;
        return next;
      }}
      boundBoxFunc={(old, b) => {
        const view = useSpace.getState().view;
        const mediaMin = Math.max(8, 8 / view.scale);
        const min = note ? { w: noteLimits.minWidth, h: noteLimits.minHeight } : { w: mediaMin, h: mediaMin };
        const anchor = tr.current?.getActiveAnchor();
        if (anchor === 'rotater') return b;
        if (!anchor) return old;
        const handle: Handle = {
          x: anchor.endsWith('left') ? -1 : anchor.endsWith('right') ? 1 : 0,
          y: anchor.startsWith('top') ? -1 : anchor.startsWith('bottom') ? 1 : 0,
        };
        const eventNow = event.current;
        const proposed = {
          ...world(b, view),
          w: b.width / view.scale,
          h: b.height / view.scale,
          rotation: (b.rotation * 180) / Math.PI,
        };
        const valid = proposed.w >= min.w && proposed.h >= min.h;
        if (!note && !valid) return old;
        const clamped = valid ? proposed : clampResize(proposed, handle, min, eventNow?.altKey);
        const box =
          eventNow && snap ? snap.apply(t.id, clamped, eventNow, handle, min, !note && !eventNow.shiftKey) : clamped;
        return {
          x: box.x * view.scale + view.x,
          y: box.y * view.scale + view.y,
          width: box.w * view.scale,
          height: box.h * view.scale,
          rotation: b.rotation,
        };
      }}
    />
  );
}
