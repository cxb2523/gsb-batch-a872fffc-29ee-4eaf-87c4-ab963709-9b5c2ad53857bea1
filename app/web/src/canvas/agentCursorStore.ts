import { create } from 'zustand';
import { itemToWorld, strokeDataSchema, type AgentCursorPayload, type StrokeData } from '@sakkan/shared';
import { useDisplay } from '../api/agentView';
import { easeOut, type Point, type Scene, type Tile } from './geometry';

export type CursorEntry = {
  key: string;
  agent_id: string;
  author?: string;
  thread_id?: string;
  from: Point;
  to: Point;
  moveStartedAt: number;
  moveDuration: number;
  label: string;
  item_id?: string;
  updatedAt: number;
  hidingAt?: number;
  pendingHide?: boolean;
  drawing?: {
    item_id: string;
    stroke_ids: string[];
    note_id?: string;
    startedAt: number;
    durationPerStroke: number;
  };
};

type CursorStore = {
  workId: string | null;
  cursors: Record<string, CursorEntry>;
  revealing: Record<string, number>;
};

export const useAgentCursors = create<CursorStore>(() => ({
  workId: null,
  cursors: {},
  revealing: {},
}));

export const CURSOR_IDLE_MS = 8000;
export const CURSOR_HIDE_MS = 280;
const STROKE_REVEAL_MS = 380;

export function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function threadWorldAnchor(
  scene: Scene | null,
  threadId?: string,
  tiles?: Map<string, Tile>,
): Point | undefined {
  if (!scene || !threadId) return undefined;
  const t = scene.threads.find((row) => row.id === threadId);
  if (!t) return undefined;
  if (t.anchor_item_id && t.anchor_u != null && t.anchor_v != null) {
    const tile = tiles?.get(t.anchor_item_id) ?? scene.items.find((item) => item.id === t.anchor_item_id);
    if (tile) return itemToWorld(tile, { u: t.anchor_u, v: t.anchor_v });
  }
  return { x: t.anchor_x, y: t.anchor_y };
}

export function interpolatedCursorPosition(entry: CursorEntry, now: number): Point {
  if (entry.moveDuration <= 0) return entry.to;
  const p = Math.max(0, Math.min(1, (now - entry.moveStartedAt) / entry.moveDuration));
  const k = easeOut(p);
  return {
    x: entry.from.x + (entry.to.x - entry.from.x) * k,
    y: entry.from.y + (entry.to.y - entry.from.y) * k,
  };
}

export function resolveCursorWorld(
  entry: CursorEntry,
  now: number,
  scene: Scene | null,
  tiles?: Map<string, Tile>,
): Point {
  const d = entry.drawing;
  if (d && d.stroke_ids.length > 0 && scene) {
    const elapsed = Math.max(0, now - d.startedAt);
    const item = tiles?.get(d.item_id) ?? scene.items.find((row) => row.id === d.item_id);
    if (item) {
      const idx = Math.min(d.stroke_ids.length - 1, Math.floor(elapsed / d.durationPerStroke));
      const strokeId = d.stroke_ids[idx]!;
      const localProgress = Math.max(0, Math.min(1, (elapsed - idx * d.durationPerStroke) / d.durationPerStroke));
      const strokeItem = scene.items.find((row) => row.id === strokeId && row.kind === 'stroke');
      const parsed = strokeItem ? strokeDataSchema.safeParse(strokeItem.data_json) : undefined;
      if (parsed?.success) {
        return itemToWorld(item, strokeTipAt(parsed.data, localProgress));
      }
    }
  }
  return interpolatedCursorPosition(entry, now);
}

export function clearAgentCursors(workId: string | null = useAgentCursors.getState().workId) {
  const cur = useAgentCursors.getState();
  if (cur.workId === workId && !Object.keys(cur.cursors).length && !Object.keys(cur.revealing).length) return;
  useAgentCursors.setState({ workId, cursors: {}, revealing: {} });
}

export function applyAgentCursor(workId: string, payload: AgentCursorPayload, scene: Scene | null) {
  if (!useDisplay.getState().agent_cursor || prefersReducedMotion()) return;
  const now = performance.now();
  const state = useAgentCursors.getState();
  const cursors = state.workId === workId ? { ...state.cursors } : {};
  const revealing = state.workId === workId ? { ...state.revealing } : {};
  const key = `${payload.agent_id}:${payload.author ?? ''}`;
  const prev = cursors[key];

  if (payload.phase === 'hide') {
    if (!prev) return;
    if (prev.drawing) {
      const total = prev.drawing.stroke_ids.length * prev.drawing.durationPerStroke;
      if (now - prev.drawing.startedAt < total) {
        cursors[key] = {
          ...prev,
          ...(payload.thread_id && { thread_id: payload.thread_id }),
          pendingHide: true,
          updatedAt: now,
        };
        useAgentCursors.setState({ workId, cursors, revealing });
        return;
      }
      for (const sid of prev.drawing.stroke_ids) delete revealing[sid];
    }
    const current = resolveCursorWorld(prev, now, scene);
    const home = threadWorldAnchor(scene, payload.thread_id ?? prev.thread_id) ?? current;
    cursors[key] = {
      ...prev,
      from: current,
      to: home,
      moveStartedAt: now,
      moveDuration: CURSOR_HIDE_MS,
      hidingAt: now,
      pendingHide: undefined,
      drawing: undefined,
      updatedAt: now,
    };
    useAgentCursors.setState({ workId, cursors, revealing });
    return;
  }

  if (prev?.drawing) {
    for (const sid of prev.drawing.stroke_ids) delete revealing[sid];
  }

  const anchor = threadWorldAnchor(scene, payload.thread_id ?? prev?.thread_id);
  const target: Point | undefined =
    payload.x !== undefined && payload.y !== undefined ? { x: payload.x, y: payload.y } : (prev?.to ?? anchor);
  if (!target) return;

  const from = prev ? resolveCursorWorld(prev, now, scene) : (anchor ?? target);
  const dist = Math.hypot(target.x - from.x, target.y - from.y);
  const moveDuration = prev ? Math.min(460, Math.max(160, dist * 0.75)) : 260;

  let drawing: CursorEntry['drawing'];
  if (payload.drawing && payload.drawing.stroke_ids.length > 0) {
    drawing = {
      item_id: payload.drawing.item_id,
      stroke_ids: payload.drawing.stroke_ids,
      note_id: payload.drawing.note_id,
      startedAt: now,
      durationPerStroke: STROKE_REVEAL_MS,
    };
    for (const id of payload.drawing.stroke_ids) revealing[id] = 0.02;
  }

  cursors[key] = {
    key,
    agent_id: payload.agent_id,
    ...(payload.author && { author: payload.author }),
    ...((payload.thread_id ?? prev?.thread_id) && { thread_id: payload.thread_id ?? prev?.thread_id }),
    from,
    to: target,
    moveStartedAt: now,
    moveDuration,
    label: payload.label ?? prev?.label ?? '處理中',
    ...(payload.item_id && { item_id: payload.item_id }),
    updatedAt: now,
    drawing,
  };
  useAgentCursors.setState({ workId, cursors, revealing });
}

export function strokeTipAt(data: StrokeData, progress: number): { u: number; v: number } {
  const p = Math.max(0, Math.min(1, progress));
  const pts = data.points;
  const x0 = pts[0] ?? 0.5,
    y0 = pts[1] ?? 0.5;
  if (data.tool === 'text' || pts.length < 4) return { u: x0, v: y0 };
  const x1 = pts[2]!,
    y1 = pts[3]!;
  if (data.tool === 'ellipse') {
    const cx = (x0 + x1) / 2,
      cy = (y0 + y1) / 2;
    const rx = Math.abs(x1 - x0) / 2,
      ry = Math.abs(y1 - y0) / 2;
    const angle = -Math.PI * 0.5 + Math.PI * 2 * p;
    return { u: cx + Math.cos(angle) * rx, v: cy + Math.sin(angle) * ry };
  }
  if (data.tool === 'arrow') {
    return { u: x0 + (x1 - x0) * p, v: y0 + (y1 - y0) * p };
  }
  const pairs = Math.floor(pts.length / 2);
  const pos = p * (pairs - 1);
  const idx = Math.min(pairs - 2, Math.floor(pos));
  const frac = pos - idx;
  const ax = pts[idx * 2]!,
    ay = pts[idx * 2 + 1]!;
  const bx = pts[(idx + 1) * 2]!,
    by = pts[(idx + 1) * 2 + 1]!;
  return { u: ax + (bx - ax) * frac, v: ay + (by - ay) * frac };
}

export function partialStrokeData(data: StrokeData, progress: number): StrokeData {
  const p = Math.max(0.02, Math.min(1, progress));
  if (p >= 1 || data.tool === 'text' || data.points.length < 4) return data;
  const [x0, y0, x1, y1] = data.points as [number, number, number, number, ...number[]];
  if (data.tool === 'arrow') {
    return { ...data, points: [x0, y0, x0 + (x1 - x0) * p, y0 + (y1 - y0) * p] };
  }
  if (data.tool === 'ellipse') {
    const cx = (x0 + x1) / 2,
      cy = (y0 + y1) / 2;
    const rx = Math.max(0.002, Math.abs(x1 - x0) / 2),
      ry = Math.max(0.002, Math.abs(y1 - y0) / 2);
    const steps = Math.max(4, Math.ceil(28 * p));
    const points: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = -Math.PI * 0.5 + Math.PI * 2 * p * (i / steps);
      points.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry);
    }
    return { tool: 'pen', color: data.color, width: data.width, points };
  }
  const pairs = Math.floor(data.points.length / 2);
  const pos = p * (pairs - 1);
  const idx = Math.min(pairs - 2, Math.floor(pos));
  const frac = pos - idx;
  const sliced = data.points.slice(0, (idx + 1) * 2);
  const ax = data.points[idx * 2]!,
    ay = data.points[idx * 2 + 1]!;
  const bx = data.points[(idx + 1) * 2]!,
    by = data.points[(idx + 1) * 2 + 1]!;
  sliced.push(ax + (bx - ax) * frac, ay + (by - ay) * frac);
  return { ...data, points: sliced };
}
