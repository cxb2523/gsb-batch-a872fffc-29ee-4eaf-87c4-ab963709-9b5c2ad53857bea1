import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Point } from '../canvas/geometry';
import { VIEWPORT_EDGE, useUiScale, layoutSize, layoutPoint, layoutRect } from '../ui/scale';
import { editorPosition, popupPosition, panelPosition, type Rect, type Size } from './model';

export function Floating({
  rect,
  size,
  children,
  className = '',
  at,
  width = 300,
  mode = 'default',
}: {
  rect: Rect;
  size: Size;
  children: (position: ReturnType<typeof panelPosition>) => ReactNode;
  className?: string;
  at?: Point;
  width?: number;
  mode?: 'default' | 'editor';
}) {
  const ref = useRef<HTMLDivElement>(null),
    [height, setHeight] = useState(0);
  const zoom = useUiScale(),
    viewport = layoutSize(size, zoom);
  const clampedWidth = Math.min(width, Math.max(120, viewport.width - VIEWPORT_EDGE * 2));
  const compute = (measured: number) =>
    at
      ? popupPosition(layoutPoint(at, zoom), viewport, clampedWidth, measured)
      : mode === 'editor'
        ? editorPosition(layoutRect(rect, zoom), viewport, clampedWidth, measured)
        : panelPosition(layoutRect(rect, zoom), viewport, measured);
  const home = compute(height);
  const syncRef = useRef<() => void>(() => {});
  syncRef.current = () => {
    const el = ref.current;
    if (!el) return;
    const measured = el.offsetHeight;
    const next = compute(measured);
    const left = `${next.left}px`,
      top = `${next.top}px`,
      w = `${next.width}px`;
    if (el.style.left !== left) el.style.left = left;
    if (el.style.top !== top) el.style.top = top;
    if (el.style.width !== w) el.style.width = w;
    setHeight((prev) => (prev === measured ? prev : measured));
  };
  useLayoutEffect(() => {
    syncRef.current();
  }, [rect.x, rect.y, rect.w, rect.h, size.width, size.height, at?.x, at?.y, width, mode, zoom]);
  useLayoutEffect(() => {
    const el = ref.current!;
    const o = new ResizeObserver(() => syncRef.current());
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return (
    <div className={'comment-stack ' + className} ref={ref} style={{ ...home, zoom }}>
      {children(home)}
    </div>
  );
}
