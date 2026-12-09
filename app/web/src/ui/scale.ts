import { useDisplay } from '../api/agentView';

export const VIEWPORT_EDGE = 8;

// DOM layout uses unzoomed CSS pixels; canvas geometry and pointer events use screen pixels.
export const useUiScale = () => useDisplay((s) => s.ui_scale / 100);
export const layoutSize = (s: { width: number; height: number }, zoom: number) => ({
  width: s.width / zoom,
  height: s.height / zoom,
});
export const layoutPoint = (p: { x: number; y: number }, zoom: number) => ({ x: p.x / zoom, y: p.y / zoom });
export const layoutRect = (r: { x: number; y: number; w: number; h: number }, zoom: number) => ({
  ...layoutPoint(r, zoom),
  w: r.w / zoom,
  h: r.h / zoom,
});
export const viewportLayoutSize = (zoom: number) => ({
  width: (document.documentElement.clientWidth || window.innerWidth) / zoom,
  height: (document.documentElement.clientHeight || window.innerHeight) / zoom,
});
export function clampEdge(value: number, size: number, limit: number, edge = VIEWPORT_EDGE) {
  const max = limit - edge - size;
  return max < edge ? Math.max(0, (limit - size) / 2) : Math.max(edge, Math.min(value, max));
}
