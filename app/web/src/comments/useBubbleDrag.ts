import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { itemToWorld, type Thread, type ThreadSummary } from '@sakkan/shared';
import type { TilePosition } from '../canvas/media/session';
import { api } from '../api/client';
import { run } from '../api/workspace';
import type { Point, View } from '../canvas/geometry';
import { movedEnough } from '../input/match';
import { screen } from './model';
import { useAnimatedAnchor } from './useAnimatedAnchor';

export function useBubbleDrag(t: ThreadSummary, view: View, toggle: () => void, tile?: TilePosition) {
  const [preview, setPreview] = useState<Point | null>(null),
    [pending, setPending] = useState<(Point & { ack?: Thread }) | null>(null);
  const target =
    tile && t.anchor_u != null && t.anchor_v != null
      ? itemToWorld(tile, { u: t.anchor_u, v: t.anchor_v })
      : { x: t.anchor_x, y: t.anchor_y };
  const anchor = useAnimatedAnchor(target, t.last_user_message_at, preview ?? pending);
  const drag = useRef<{ id: number; from: Point; at: Point; moved: boolean } | null>(null),
    writes = useRef(Promise.resolve());
  useLayoutEffect(() => {
    const saved = pending?.ack;
    if (!saved || t.updated_at < saved.updated_at) return;
    // An item move can change the saved canvas point before its acknowledgement arrives.
    const matches = saved.anchor_item_id
      ? t.anchor_item_id === saved.anchor_item_id && t.anchor_u === saved.anchor_u && t.anchor_v === saved.anchor_v
      : t.anchor_x === saved.anchor_x && t.anchor_y === saved.anchor_y;
    if (t.updated_at > saved.updated_at || matches) setPending(null);
  }, [pending, t.updated_at, t.anchor_item_id, t.anchor_u, t.anchor_v, t.anchor_x, t.anchor_y]);
  function position(e: PointerEvent, d: NonNullable<typeof drag.current>) {
    return {
      x: d.at.x + ((view.mirrorWidth === undefined ? 1 : -1) * (e.clientX - d.from.x)) / view.scale,
      y: d.at.y + (e.clientY - d.from.y) / view.scale,
    };
  }
  return {
    anchor: screen(anchor, view),
    dragging: preview !== null,
    handlers: {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, from: { x: e.clientX, y: e.clientY }, at: anchor, moved: false };
      },
      onPointerMove(e: PointerEvent) {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        if (movedEnough(d.from, e)) d.moved = true;
        if (d.moved) flushSync(() => setPreview(position(e, d)));
      },
      onPointerCancel(e: PointerEvent) {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        setPreview(null);
      },
      onPointerUp(e: PointerEvent) {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        drag.current = null;
        setPreview(null);
        if (!d.moved) {
          toggle();
          return;
        }
        const next = position(e, d);
        setPending(next);
        const save = writes.current.then(() =>
          api('patchThread', {
            params: { id: t.work_id, thread_id: t.id },
            body: { anchor_x: next.x, anchor_y: next.y },
          }),
        );
        writes.current = save.then(
          () => {},
          () => {},
        );
        run(async () => {
          try {
            const saved = await save;
            setPending((p) => (p === next ? { ...next, ack: saved } : p));
          } catch (error) {
            setPending((p) => (p === next ? null : p));
            throw error;
          }
        });
      },
    },
  };
}
