import { useLayoutEffect, useRef, useState } from 'react';
import type { ThreadSummary } from '@sakkan/shared';
import { run, select, useSpace } from '../api/workspace';
import { reflect } from '../canvas/artist/useCanvasInspect';
import type { Point } from '../canvas/geometry';
import { usePanTo } from '../canvas/usePanTo';
import { revealThread } from './collapse';
import { nextThreadSelection, viewThread } from './state';
export function useThreadList() {
  const [at, setAt] = useState<Point | null>(null),
    { pan, cancel } = usePanTo();
  const owned = useRef<(() => boolean) | null>(null);
  useLayoutEffect(
    () => () => {
      if (owned.current?.()) nextThreadSelection();
    },
    [],
  );
  function choose(t: ThreadSummary) {
    const selected = nextThreadSelection(cancel);
    owned.current = selected;
    const current = () => selected() && useSpace.getState().scene?.work.id === t.work_id;
    setAt(null);
    run(async () => {
      const bubble = await revealThread(t);
      if (!bubble || !current()) return;
      const r = bubble.getBoundingClientRect();
      // Bubbles are positioned in mirrored client coordinates when Flip X is active.
      pan(reflect({ x: r.x + r.width / 2, y: r.y + r.height / 2 }), () => {
        if (!current()) return;
        select(null);
        viewThread(t.id);
      });
    });
  }
  return {
    at,
    show: (at: Point) => {
      nextThreadSelection();
      setAt(at);
    },
    choose,
    close: () => setAt(null),
  };
}
