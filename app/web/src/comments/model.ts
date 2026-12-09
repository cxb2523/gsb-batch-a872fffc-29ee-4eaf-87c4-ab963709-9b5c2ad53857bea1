import { intersection } from '@sakkan/shared';
import type { Agent, Selection, Session, ThreadSummary } from '@sakkan/shared';
import { byUpperLeft } from '../canvas/groupGeometry';
import { mediaTile } from '../canvas/media/session';
import { resolution, titleOf, type Point, type Tile, type View } from '../canvas/geometry';

export type Rect = Selection['world_rect_json'];
export type Mark = {
  kind: 'area' | 'element';
  item_id?: string;
  world_rect_json: Rect;
  group?: { id: string; name: string };
};
export type Target = { agentId: string | null; sessionId: string | null };
export type Size = { width: number; height: number };
export const remainingText = (current: string, sent: string) =>
  current.startsWith(sent) ? current.slice(sent.length) : current;
export const deletedMark = (m: Mark, items: Tile[]) => !!m.item_id && !items.some((t) => t.id === m.item_id);
export const screen = (p: Point, v: View) => {
  const x = v.x + p.x * v.scale;
  return { x: v.mirrorWidth === undefined ? x : v.mirrorWidth - x, y: v.y + p.y * v.scale };
};
export const screenRect = (r: Rect, v: View): Rect => ({
  ...screen(v.mirrorWidth === undefined ? r : { ...r, x: r.x + r.w }, v),
  w: r.w * v.scale,
  h: r.h * v.scale,
});
export function box(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
export { bounds } from '@sakkan/shared';
export function splitArea(area: Rect, tiles: Tile[]): Mark[] {
  const hits = tiles.flatMap((t) => {
    const hit = mediaTile(t) && intersection(t, area);
    return hit ? [{ hit, box: hit.outer, t }] : [];
  });
  return hits.length
    ? hits
        .sort((a, b) => byUpperLeft(a, b) || a.t.id.localeCompare(b.t.id))
        .map(({ hit, t }) => ({ kind: hit.whole ? 'element' : 'area', item_id: t.id, world_rect_json: hit.world }))
    : [{ kind: 'area', world_rect_json: area }];
}
const EDGE = 8;
export function popupPosition(at: Point, size: Size, width: number, height: number) {
  const maxX = Math.max(EDGE, size.width - EDGE - width);
  const maxY = Math.max(EDGE, size.height - EDGE - height);
  return {
    left: Math.max(EDGE, Math.min(at.x + 6, maxX)),
    top: Math.max(EDGE, Math.min(at.y + 6, maxY)),
    width,
  };
}
export function connector(p: Point, r: Rect) {
  const cx = r.x + r.w / 2,
    cy = r.y + r.h / 2,
    dx = p.x - cx,
    dy = p.y - cy;
  const ratio = Math.max(Math.abs(dx) / (r.w / 2), Math.abs(dy) / (r.h / 2));
  // The bubble overlaps the card: no exposed segment.
  return ratio > 1 ? { x: cx + dx / ratio, y: cy + dy / ratio } : p;
}
export function panelPosition(r: Rect, size: Size, height: number) {
  const margin = 12;
  const width = Math.min(300, Math.max(120, size.width - margin * 2)),
    right = r.x + r.w + 12,
    left = r.x - width - 12;
  const useRight = right + width <= size.width - margin,
    useLeft = left >= margin;
  const x = useRight ? right : useLeft ? left : r.x;
  const y = useRight || useLeft ? r.y : r.y + r.h + 12;
  return {
    left: Math.max(margin, Math.min(size.width - width - margin, x)),
    top: Math.max(margin, Math.min(size.height - height - margin, y)),
    width,
  };
}
export function editorPosition(r: Rect, size: Size, width: number, height: number) {
  const gap = 8;
  const clampX = (x: number) => Math.max(EDGE, Math.min(size.width - EDGE - width, x));
  const clampY = (y: number) => Math.max(EDGE, Math.min(size.height - EDGE - height, y));
  const overlapArea = (x: number, y: number) =>
    Math.max(0, Math.min(x + width, r.x + r.w) - Math.max(x, r.x)) *
    Math.max(0, Math.min(y + height, r.y + r.h) - Math.max(y, r.y));

  // Preferred order: below (left-aligned) -> above -> right -> left. Never overlap when any side fits.
  const candidates = [
    { left: clampX(r.x), top: r.y + r.h + gap, fits: r.y + r.h + gap + height <= size.height - EDGE },
    { left: clampX(r.x), top: r.y - gap - height, fits: r.y - gap - height >= EDGE },
    { left: r.x + r.w + gap, top: clampY(r.y), fits: r.x + r.w + gap + width <= size.width - EDGE },
    { left: r.x - gap - width, top: clampY(r.y), fits: r.x - gap - width >= EDGE },
  ];
  for (const c of candidates) {
    if (c.fits) return { left: clampX(c.left), top: clampY(c.top), width };
  }
  // Fallback when item fills almost the whole viewport: pick clamped side with minimum overlap.
  let best = { left: clampX(candidates[0].left), top: clampY(candidates[0].top), overlap: Infinity };
  for (const c of candidates) {
    const left = clampX(c.left);
    const top = clampY(c.top);
    const overlap = overlapArea(left, top);
    if (overlap < best.overlap) best = { left, top, overlap };
  }
  return { left: best.left, top: best.top, width };
}
export function selectionLabel(
  n: number,
  kind: Selection['kind'],
  tile?: Tile | string,
  version = typeof tile === 'object' ? tile.current_version?.num : undefined,
) {
  if (tile === undefined) return `#${n} 畫布的區域`;
  const chars = Array.from(typeof tile === 'string' ? tile : titleOf(tile));
  const name = chars.length > 10 ? chars.slice(0, 10).join('') + '…' : chars.join('');
  return `#${n} ${name}${version ? ` v${version}` : ''}${kind === 'area' ? ' 的區域' : ''}`;
}
export function owner(mark: Mark, items: Tile[]) {
  if (mark.item_id) return items.find((t) => t.id === mark.item_id);
  const r = mark.world_rect_json;
  const hits = items.flatMap((t) => {
    const hit = mediaTile(t) && intersection(t, r);
    return hit ? [{ t, hit }] : [];
  });
  return hits.length === 1 && hits[0].hit.norm ? hits[0].t : undefined;
}
export function agentSessions(rows: Session[], agentId: string | undefined) {
  return rows
    .filter((s) => s.agent_id === agentId)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id));
}
export function defaultTarget(
  agents: Agent[],
  sessions: Session[],
  threads: ThreadSummary[],
  recent?: string | null,
): Target {
  const used = [...threads].sort(
    (a, b) => b.last_user_message_at.localeCompare(a.last_user_message_at) || b.id.localeCompare(a.id),
  )[0];
  const session =
    sessions.find((s) => s.id === used?.session_id) ??
    sessions.find((s) => s.id === recent) ??
    agentSessions(sessions, agents[0]?.id)[0];
  return { agentId: session?.agent_id ?? agents[0]?.id ?? null, sessionId: session?.id ?? null };
}
export function captureSource(t: Tile, sx: number, sy: number) {
  const v = t.current_version;
  const w = v?.width || t.w,
    h = v?.height || t.h;
  const needed = Math.max(w, h) * Math.min(1, Math.max((t.w * sx) / w, (t.h * sy) / h));
  return resolution(needed, 1, 1, true);
}
export function captureSize(r: Rect, items: Tile[]): Size {
  const longest = Math.max(r.w, r.h);
  const lengths = items
    .filter((t) => t.current_version && intersection(t, r))
    .map((t) => {
      const v = t.current_version!;
      const sx = (v.width ?? t.w) / Math.max(t.w, 1),
        sy = (v.height ?? t.h) / Math.max(t.h, 1);
      const angle = (t.rotation * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
      return Math.max(r.w * Math.hypot(c * sx, s * sy), r.h * Math.hypot(s * sx, c * sy));
    });
  const density = Math.min(2048, lengths.length ? Math.max(...lengths) : longest) / (longest || 1);
  return { width: Math.max(1, Math.round(r.w * density)), height: Math.max(1, Math.round(r.h * density)) };
}
