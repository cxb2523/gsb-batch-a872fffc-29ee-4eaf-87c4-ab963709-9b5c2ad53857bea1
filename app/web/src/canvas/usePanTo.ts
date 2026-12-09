import { useEffect, useRef } from 'react';
import { useSpace, viewport } from '../api/workspace';
import { easeOut, type Point } from './geometry';
export function usePanTo() {
  const frame = useRef(0);
  const cancel = () => cancelAnimationFrame(frame.current);
  useEffect(() => cancel, []);
  function pan(point: Point, done?: () => void, targetScale?: number) {
    cancel();
    const start = performance.now(),
      origin = useSpace.getState().view;
    const scale = targetScale ?? origin.scale;
    const to = {
      x: innerWidth / 2 - ((point.x - origin.x) / origin.scale) * scale,
      y: innerHeight / 2 - ((point.y - origin.y) / origin.scale) * scale,
    };
    let previous = origin;
    function step(progress: number) {
      if (useSpace.getState().view !== previous) return;
      const eased = easeOut(progress);
      previous = {
        scale: origin.scale + (scale - origin.scale) * eased,
        x: origin.x + (to.x - origin.x) * eased,
        y: origin.y + (to.y - origin.y) * eased,
      };
      viewport(previous);
      if (progress === 1) done?.();
      else frame.current = requestAnimationFrame((time) => step(Math.min(1, Math.max(0, (time - start) / 300))));
    }
    step(matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 0);
  }
  return { pan, cancel };
}
