import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useUiScale, layoutRect, layoutSize } from '../ui/scale';
import { PanelHandle, clamp } from './PanelHandle';
import type { Point } from '../canvas/geometry';
import { Panel } from '../ui/components';
import { connector, panelPosition, type Rect, type Size } from './model';

function readOffset(key: string): Point | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? p : null;
  } catch {
    return null;
  }
}
export function ThreadFrame({
  onPosition,
  session,
  bubble,
  size,
  title,
  children,
}: {
  session: string;
  bubble: Rect;
  onPosition?: (position: Point) => void;
  size: Size;
  title: ReactNode;
  children: ReactNode;
}) {
  const zoom = useUiScale();
  const key = `sakkan:thread-offset:${session}`;
  const [offset, setOffset] = useState(() => readOffset(key)),
    [height, setHeight] = useState(0),
    [headerBottom, setHeaderBottom] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!,
      handle = el.querySelector('header')!;
    const measure = () => {
      setHeight(el.getBoundingClientRect().height);
      setHeaderBottom(Math.ceil(handle.getBoundingClientRect().bottom - el.getBoundingClientRect().top));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(handle);
    return () => observer.disconnect();
  }, [zoom]);
  const home = panelPosition(layoutRect(bubble, zoom), layoutSize(size, zoom), height / zoom),
    width = home.width * zoom;
  const place = (p: Point | null) =>
    p
      ? { x: clamp(bubble.x + p.x, size.width - width), y: clamp(bubble.y + p.y, size.height - headerBottom) }
      : { x: home.left * zoom, y: home.top * zoom };
  const { x: left, y: top } = place(offset);
  useLayoutEffect(() => onPosition?.({ x: left, y: top }), [left, top, onPosition]);
  const center = { x: bubble.x + bubble.w / 2, y: bubble.y + bubble.h / 2 };
  const end = connector(center, { x: left, y: top, w: width, h: height });
  const relative = (p: Point) => ({ x: p.x - bubble.x, y: p.y - bubble.y });
  function finish(at: Point) {
    try {
      if (at.x === home.left * zoom && at.y === home.top * zoom) {
        localStorage.removeItem(key);
        setOffset(null);
      } else localStorage.setItem(key, JSON.stringify(relative(at)));
    } catch {
      setOffset(null);
    }
  }
  return (
    <>
      {offset && (
        <svg aria-hidden="true" className="thread-line">
          <line x1={center.x} y1={center.y} x2={end.x} y2={end.y} />
        </svg>
      )}
      <div
        ref={ref}
        className="comment-stack thread-stack"
        style={{ left: left / zoom, top: top / zoom, width: home.width, zoom }}
      >
        <Panel className="thread-card" aria-label="對話卡">
          <PanelHandle move={(p) => setOffset(relative(p))} finish={finish} cancel={() => setOffset(readOffset(key))}>
            {title}
          </PanelHandle>
          {children}
        </Panel>
      </div>
    </>
  );
}
