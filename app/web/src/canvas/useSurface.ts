import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import type Konva from 'konva';
import { setCapture, useSpace, viewport } from '../api/workspace';
import type { DragTrace } from '../input/trace';
import { useInputs } from '../input/store';
import { captureCover } from './cover';
import { artworkPoint } from './artist/useCanvasInspect';
import { useImageDrop } from './useImageDrop';
import type { Point } from './geometry';

const dimensions = () => ({ width: window.innerWidth, height: window.innerHeight });
export const pointerPoint = artworkPoint;
export function useSurface(id: string) {
  const [size, setSize] = useState(dimensions),
    [dragging, setDragging] = useState(false);
  const stage = useRef<Konva.Stage>(null),
    pan = useRef<{ pointerId: number; pointer: Point; capture: Element; hold?: string; trace?: DragTrace } | null>(
      null,
    );
  const mouse = useRef<Point>({ x: size.width / 2, y: size.height / 2 });
  const drop = useImageDrop(id, mouse);
  useEffect(() => {
    const resize = () => setSize(dimensions());
    window.addEventListener('resize', resize);
    setCapture(() => captureCover(stage.current!));
    return () => {
      window.removeEventListener('resize', resize);
      setCapture(null);
    };
  }, [id]);
  const end = useCallback((pointerId?: number, reason?: string) => {
    if (pointerId !== undefined && pan.current?.pointerId !== pointerId) return;
    pan.current?.trace?.end(reason);
    pan.current = null;
    setDragging(false);
  }, []);
  useEffect(
    () =>
      useInputs.subscribe(({ held }) => {
        const current = pan.current;
        if (!current?.hold || held.includes(current.hold)) return;
        end(current.pointerId);
        if (current.capture.hasPointerCapture(current.pointerId))
          current.capture.releasePointerCapture(current.pointerId);
      }),
    [end],
  );
  function start(e: PointerEvent, hold?: string, trace?: DragTrace) {
    pan.current = { pointerId: e.pointerId, pointer: pointerPoint(e), capture: e.currentTarget, hold, trace };
  }
  function move(e: PointerEvent, dragged: boolean) {
    mouse.current = pointerPoint(e);
    const current = pan.current;
    if (current?.pointerId !== e.pointerId) return false;
    if (dragged) {
      // Move the current view by the pointer's step so a wheel zoom in the middle of a drag is kept.
      current.trace?.start();
      const { pointer } = current;
      const view = useSpace.getState().view;
      current.pointer = mouse.current;
      setDragging(true);
      viewport({ ...view, x: view.x + mouse.current.x - pointer.x, y: view.y + mouse.current.y - pointer.y });
    }
    return true;
  }
  return { size, dragging, stage, start, move, end, drop };
}
