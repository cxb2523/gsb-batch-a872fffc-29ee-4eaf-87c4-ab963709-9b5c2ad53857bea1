import { useLayoutEffect, useRef, useState } from 'react';
import { easeOut, type Point } from '../canvas/geometry';

const duration = 250;
const zero: Point = { x: 0, y: 0 };
export function useAnimatedAnchor(target: Point, messageAt: string, override: Point | null): Point {
  const [offset, setOffset] = useState(zero);
  const current = useRef(target);
  const lastMessage = useRef(messageAt);
  const point = override ?? { x: target.x + offset.x, y: target.y + offset.y };
  useLayoutEffect(() => {
    const from = current.current;
    const changed = lastMessage.current !== messageAt;
    lastMessage.current = messageAt;
    const delta = { x: from.x - target.x, y: from.y - target.y };
    if (
      !changed ||
      override ||
      Math.hypot(delta.x, delta.y) < 1e-9 ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setOffset(zero);
      return;
    }
    setOffset(delta);
    const start = performance.now();
    let frame = requestAnimationFrame(step);
    function step(time: number) {
      const progress = Math.max(0, Math.min(1, (time - start) / duration));
      const remaining = 1 - easeOut(progress);
      setOffset(progress === 1 ? zero : { x: delta.x * remaining, y: delta.y * remaining });
      if (progress < 1) frame = requestAnimationFrame(step);
    }
    return () => cancelAnimationFrame(frame);
    // Start a slide only for a new message. The live target can still move beneath the offset.
  }, [messageAt, override]);
  useLayoutEffect(() => {
    current.current = point;
  }, [point.x, point.y]);
  return point;
}
