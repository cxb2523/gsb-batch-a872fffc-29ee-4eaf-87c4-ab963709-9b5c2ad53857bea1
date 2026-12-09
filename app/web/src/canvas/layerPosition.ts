import { useLayoutEffect, useRef } from 'react';
import { useSpace } from '../api/workspace';
import { useUiScale } from '../ui/scale';
import type { Size } from '../comments/model';
import { useCanvasInspect } from './artist/useCanvasInspect';
import type { Point } from './geometry';

const gap = 12;
const TOP_HUD_SAFE_PX = 60;
const TOP_HUD_SELECTOR = '.view-controls,.work-switch';
const LAYER_BLOCKERS = '.editor,.composer,.context-agent-menu,.agent-sub,.view-controls,.artist-tray';
const PANEL_BLOCKERS =
  '.editor,.composer,.thread-card,.work-switch,.view-controls,.artist-tray,.context-agent-menu,.agent-sub,.selection-toolbar';

export type LayerPositionOptions = {
  edge?: number;
  topEdge?: number;
  /** Secondary obstacles (e.g. artwork bounds) avoided after UI blockers in `avoid`. */
  softAvoid?: DOMRect[];
};

export function topHudMargin(zoom = 1, edge = 8 * zoom) {
  let top = Math.max(edge, TOP_HUD_SAFE_PX * zoom);
  if (typeof document === 'undefined') return top;
  for (const el of document.querySelectorAll(TOP_HUD_SELECTOR)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) top = Math.max(top, r.bottom + edge);
  }
  return top;
}

export function layerPosition(
  at: Point,
  size: Size,
  panel: Size,
  avoid: DOMRect[],
  edgeOrOptions: number | LayerPositionOptions = 8,
) {
  const opts: LayerPositionOptions = typeof edgeOrOptions === 'number' ? { edge: edgeOrOptions } : edgeOrOptions;
  const edge = opts.edge ?? 8;
  const topEdge = Math.max(edge, opts.topEdge ?? edge);
  const softAvoid = opts.softAvoid ?? [];
  const clampX = (v: number) => {
    const max = size.width - panel.width - edge;
    return max < edge ? edge : Math.max(edge, Math.min(v, max));
  };
  const clampY = (v: number) => {
    const max = size.height - panel.height - edge;
    const min = Math.min(topEdge, Math.max(edge, max));
    return max < min ? min : Math.max(min, Math.min(v, max));
  };
  const preferred = {
    x: at.x + gap + panel.width <= size.width - edge ? at.x + gap : at.x - panel.width - gap,
    y: at.y + gap + panel.height <= size.height - edge ? at.y + gap : at.y - panel.height - gap,
  };
  const obstacles = [...avoid, ...softAvoid];
  const xs = [
    preferred.x,
    at.x - panel.width - gap,
    edge,
    size.width - edge - panel.width,
    ...obstacles.flatMap((r) => [r.right + gap, r.left - gap - panel.width]),
  ];
  const ys = [
    preferred.y,
    at.y - panel.height - gap,
    topEdge,
    size.height - edge - panel.height,
    ...obstacles.flatMap((r) => [r.bottom + gap, r.top - gap - panel.height]),
  ];
  const area = (rects: DOMRect[], x: number, y: number) =>
    rects.reduce(
      (n, r) =>
        n +
        Math.max(0, Math.min(x + panel.width, r.right) - Math.max(x, r.left)) *
          Math.max(0, Math.min(y + panel.height, r.bottom) - Math.max(y, r.top)),
      0,
    );
  let best = { ...preferred, uiOverlap: Infinity, softOverlap: Infinity, distance: Infinity };
  for (const xx of xs)
    for (const yy of ys) {
      const x = clampX(xx),
        y = clampY(yy);
      const uiOverlap = area(avoid, x, y),
        softOverlap = area(softAvoid, x, y),
        distance = Math.hypot(x - preferred.x, y - preferred.y);
      if (
        uiOverlap < best.uiOverlap ||
        (uiOverlap === best.uiOverlap &&
          (softOverlap < best.softOverlap || (softOverlap === best.softOverlap && distance < best.distance)))
      )
        best = { x, y, uiOverlap, softOverlap, distance };
    }
  return { x: best.x, y: best.y };
}

export function useLayerPosition(at: Point, size: Size) {
  const zoom = useUiScale();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => {
      const edge = 8 * zoom;
      const blocks = Array.from(document.querySelectorAll(LAYER_BLOCKERS));
      const { x, y } = layerPosition(
        at,
        size,
        { width: el.offsetWidth * zoom, height: el.offsetHeight * zoom },
        blocks.map((b) => b.getBoundingClientRect()),
        { edge, topEdge: topHudMargin(zoom, edge) },
      );
      const nextLeft = x / zoom + 'px',
        nextTop = y / zoom + 'px';
      if (el.style.left !== nextLeft) el.style.left = nextLeft;
      if (el.style.top !== nextTop) el.style.top = nextTop;
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.disconnect();
      resize.observe(el);
      document.querySelectorAll(LAYER_BLOCKERS).forEach((b) => resize.observe(b));
      measure();
    };
    let disposed = false,
      queued = false;
    const schedule = () => {
      if (queued || disposed) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!disposed) observe();
      });
    };
    const mutation = new MutationObserver((records) => {
      if (!disposed && records.some((r) => !el.contains(r.target) && !(r.target instanceof HTMLCanvasElement)))
        observe();
    });
    mutation.observe(el.parentElement!, { childList: true, attributes: true, subtree: true });
    document.addEventListener('animationend', schedule);
    observe();
    return () => {
      disposed = true;
      resize.disconnect();
      mutation.disconnect();
      document.removeEventListener('animationend', schedule);
    };
  }, [at.x, at.y, size.width, size.height, zoom]);
  return ref;
}

export type Box = { x: number; y: number; w: number; h: number };

/** Shared viewport/UI-avoiding placement for floating layer panels anchored to a world-space box. */
export function usePanelPlacement(box: Box, size: Size, key?: string) {
  const ref = useRef<HTMLElement>(null),
    zoom = useUiScale(),
    flip = useCanvasInspect((s) => s.flipX),
    view = useSpace((s) => s.view);
  useLayoutEffect(() => {
    const el = ref.current!;
    const rect = new DOMRect(
      flip ? size.width - (box.x + box.w) * view.scale - view.x : box.x * view.scale + view.x,
      box.y * view.scale + view.y,
      box.w * view.scale,
      box.h * view.scale,
    );
    const place = () => {
      const edge = 8 * zoom;
      const topEdge = topHudMargin(zoom, edge);
      const panel = { width: el.offsetWidth * zoom, height: el.offsetHeight * zoom };
      const blockers = Array.from(document.querySelectorAll(PANEL_BLOCKERS)).filter((b) => !el.contains(b));
      const at = {
        x: rect.right + 2,
        y: Math.max(topEdge - gap, Math.min(rect.top - gap, size.height - panel.height - edge - gap)),
      };
      const p = layerPosition(
        at,
        size,
        panel,
        blockers.map((n) => n.getBoundingClientRect()),
        { edge, topEdge, softAvoid: [rect] },
      );
      const nextLeft = `${p.x / zoom}px`,
        nextTop = `${p.y / zoom}px`;
      if (el.style.left !== nextLeft) el.style.left = nextLeft;
      if (el.style.top !== nextTop) el.style.top = nextTop;
    };
    const resize = new ResizeObserver(place);
    const observe = () => {
      resize.disconnect();
      resize.observe(el);
      document.querySelectorAll(PANEL_BLOCKERS).forEach((b) => {
        if (!el.contains(b)) resize.observe(b);
      });
      place();
    };
    let disposed = false,
      queued = false;
    const schedule = () => {
      if (queued || disposed) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!disposed) observe();
      });
    };
    const mutation = new MutationObserver((records) => {
      if (!disposed && records.some((r) => !el.contains(r.target) && !(r.target instanceof HTMLCanvasElement)))
        observe();
    });
    const root = el.parentElement ?? document.body;
    mutation.observe(root, { childList: true, attributes: true, attributeFilter: ['style', 'class'], subtree: true });
    document.addEventListener('animationend', schedule);
    observe();
    return () => {
      disposed = true;
      resize.disconnect();
      mutation.disconnect();
      document.removeEventListener('animationend', schedule);
    };
  }, [box.x, box.y, box.w, box.h, size.width, size.height, view, zoom, flip, key]);
  return ref;
}
