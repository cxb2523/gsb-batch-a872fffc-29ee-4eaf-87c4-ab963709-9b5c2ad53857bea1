import { useEffect, useRef, useState } from 'react';
import { createStore } from 'zustand/vanilla';
import { bounds } from '@sakkan/shared';
import { useSnapSettings } from '../api/snapState';
import { useSpace } from '../api/workspace';
import type { Size } from '../comments/model';
import { dragTrace, traceMouse, type DragTrace } from '../input/trace';
import { snapPaused } from '../input/actions';
import { gridSpacing } from './grid';
import { type Tile, world } from './geometry';
import {
  SNAP_MARGIN,
  SNAP_PIXELS,
  snapCandidates,
  snapMove,
  snapResize,
  type MinSize,
  type ResizeBox,
  type Handle,
  type SnapCandidates,
  type SnapMarks,
} from './snap';

const empty: SnapMarks = { guides: [], gaps: [] };
type Gesture = {
  id: string;
  candidates: SnapCandidates;
  pointer?: MouseEvent;
  paused: boolean;
  trace?: DragTrace;
  refresh?: (e: MouseEvent) => void;
};

export function useCanvasSnap(tiles: Tile[], size: Size) {
  const latest = useRef({ tiles, size });
  latest.current = { tiles, size };
  const [snap] = useState(() => {
    const marks = createStore(() => empty);
    let gesture: Gesture | undefined;
    const show = ({ guides, gaps }: SnapMarks) => {
      const old = marks.getState();
      if (guides.length || gaps.length || old.guides.length || old.gaps.length) marks.setState({ guides, gaps });
    };
    const end = (id?: string) => {
      if (id && gesture?.id !== id) return;
      gesture?.trace?.end();
      gesture = undefined;
      show(empty);
    };
    return {
      marks,
      begin(id: string, exclude?: ReadonlySet<string>, refresh?: Gesture['refresh']) {
        const view = useSpace.getState().view,
          { scale } = view;
        const { tiles, size } = latest.current;
        end();
        gesture = {
          id,
          paused: false,
          refresh,
          candidates: snapCandidates(
            tiles,
            id,
            {
              ...world({ x: -SNAP_MARGIN, y: -SNAP_MARGIN }, view),
              w: (size.width + SNAP_MARGIN * 2) / scale,
              h: (size.height + SNAP_MARGIN * 2) / scale,
            },
            exclude,
          ),
        };
      },
      apply(
        id: string,
        box: ResizeBox,
        event: MouseEvent | TouchEvent,
        handle?: Handle,
        min?: MinSize,
        keepRatio = !event.shiftKey,
      ): ResizeBox {
        if (gesture?.id !== id) return box;
        const paused = snapPaused(event);
        if (paused !== gesture.paused) {
          if (paused) {
            gesture.trace = dragTrace(traceMouse('pauseSnap', 'drag', event));
            gesture.trace?.start();
          } else {
            gesture.trace?.end();
            gesture.trace = undefined;
          }
          gesture.paused = paused;
        }
        if (event instanceof MouseEvent) gesture.pointer = event;
        const view = useSpace.getState().view;
        const options = {
          ...useSnapSettings.getState(),
          threshold: SNAP_PIXELS / view.scale,
          spacing: gridSpacing(view.scale) / view.scale,
        };
        if (gesture.paused || (!options.guides && !options.grid)) {
          show(empty);
          return box;
        }
        if (handle) {
          const result = snapResize(box, gesture.candidates, options, handle, keepRatio, min, event.altKey);
          show(result);
          return result.box;
        }
        const outer = bounds(box),
          result = snapMove(outer, gesture.candidates, options, box);
        show(result);
        return { ...box, x: box.x + (result.box.x - outer.x), y: box.y + (result.box.y - outer.y) };
      },
      end,
      modifierChanged(e: KeyboardEvent) {
        if (!gesture || gesture.paused === snapPaused(e)) return;
        const pointer = gesture.pointer;
        if (!pointer) return;
        const next = new MouseEvent('mousemove', {
          clientX: pointer.clientX,
          clientY: pointer.clientY,
          buttons: pointer.buttons,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
        });
        // Reuse the gesture's pointer-to-box calculation, even if the mouse has not moved.
        if (gesture.refresh) gesture.refresh(next);
        else window.dispatchEvent(next);
      },
    };
  });
  useEffect(() => {
    const cancel = () => snap.end();
    window.addEventListener('keydown', snap.modifierChanged);
    window.addEventListener('keyup', snap.modifierChanged);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', snap.modifierChanged);
      window.removeEventListener('keyup', snap.modifierChanged);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [snap]);
  return snap;
}
export type CanvasSnap = ReturnType<typeof useCanvasSnap>;
