import { useRef, type ReactNode, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { GripHorizontal } from 'lucide-react';
import type { Point } from '../canvas/geometry';

export const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

// The positioned panel can move independently of siblings (e.g. the image editor).
export function PanelHandle({
  children,
  move,
  finish,
  cancel,
}: {
  children: ReactNode;
  move: (position: Point) => void;
  finish?: (position: Point) => void;
  cancel: () => void;
}) {
  const drag = useRef<{
    id: number;
    start: Point;
    from: Point;
    width: number;
    headerBottom: number;
    next?: Point;
  } | null>(null);
  function down(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0 || (e.target as Element).closest('.agent-picker')) return;
    const element = e.currentTarget.closest<HTMLElement>('.panel')!;
    element.getAnimations().forEach((animation) => animation.finish());
    const panel = element.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      from: { x: panel.x, y: panel.y },
      width: panel.width,
      headerBottom: e.currentTarget.getBoundingClientRect().bottom - panel.y,
    };
  }
  return (
    <header
      className="panel-handle"
      onPointerDown={down}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        d.next = {
          x: clamp(d.from.x + e.clientX - d.start.x, innerWidth - d.width),
          y: clamp(d.from.y + e.clientY - d.start.y, innerHeight - d.headerBottom),
        };
        const at = d.next;
        flushSync(() => move(at));
      }}
      onPointerCancel={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        cancel();
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        drag.current = null;
        if (d.next) finish?.(d.next);
      }}
    >
      {children}
      <GripHorizontal size={14} />
    </header>
  );
}
