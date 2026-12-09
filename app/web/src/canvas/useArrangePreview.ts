import { useEffect, useMemo, useState } from 'react';
import { useArrangement, arrangeDuration } from './arrangement';
import { easeOut, type Tile } from './geometry';

export type Placement = Pick<Tile, 'x' | 'y' | 'w' | 'h'>;
export function useArrangePreview(work: string) {
  const arrangement = useArrangement((s) => (s.active?.work === work ? s.active : undefined));
  const [frame, setFrame] = useState(0);
  const started = arrangement?.started;
  useEffect(() => {
    if (started === undefined || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let handle = requestAnimationFrame(function tick(now) {
      setFrame(now);
      if (now < started + arrangeDuration) handle = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(handle);
  }, [started]);
  const progress =
    started === undefined
      ? 0
      : matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 1
        : easeOut(Math.min(1, Math.max(0, (frame - started) / arrangeDuration)));
  return useMemo(() => {
    if (!arrangement || progress === 1) return undefined;
    return (t: Tile): Tile => {
      const from = arrangement.from.get(t.id);
      if (!from || (from.x === t.x && from.y === t.y && from.w === t.w && from.h === t.h)) return t;
      // Keep the initial tile objects through the pending response, so their nodes stay memoized.
      if (progress === 0) return from;
      const lerp = (key: keyof Placement) => from[key] + (t[key] - from[key]) * progress;
      return { ...t, x: lerp('x'), y: lerp('y'), w: lerp('w'), h: lerp('h') };
    };
  }, [arrangement, progress]);
}
