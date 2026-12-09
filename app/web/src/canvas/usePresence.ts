import { useEffect, useRef } from 'react';
import type { RequestOf } from '@sakkan/shared';
import { api } from '../api/client';
import { run, useSpace } from '../api/workspace';
import type { Size } from '../comments/model';
import { visible, type Tile, type View } from './geometry';
import { useComments } from '../comments/state';
import { mediaTile } from './media/session';
export function operatingIds(
  items: Tile[],
  gesture: string | string[] | null,
  pen: string | null,
  work: string,
  comments: ReturnType<typeof useComments.getState>,
) {
  const ids = new Set([...(Array.isArray(gesture) ? gesture : [gesture]), pen].filter((s): s is string => !!s));
  const { draft, hidden, drawing, picking } = comments;
  const marks = draft?.workId === work && !hidden && !drawing && !picking ? draft.marks : [];
  for (const m of marks) {
    const t = items.find((t) => t.id === m.item_id);
    if (t && mediaTile(t)) ids.add(t.id);
    if (t?.kind === 'stroke' && t.parent_id) ids.add(t.parent_id);
  }
  return [...ids].sort();
}
type VisiblePresence = Omit<RequestOf<'putPresence'>['body'], 'item_ids'>;
export function visiblePresence(tiles: Tile[], groups: Tile[], v: View, { width, height }: Size): VisiblePresence {
  if (width <= 0 || height <= 0) return { visible_item_ids: [] };
  return {
    visible_item_ids: [...tiles, ...groups].filter((t) => visible(t, v, width, height, 0)).map((t) => t.id),
    viewport: { x: -v.x / v.scale, y: -v.y / v.scale, w: width / v.scale, h: height / v.scale },
  };
}
export function reportPresence(id: string, item_ids: string[], view?: () => VisiblePresence) {
  const send = () => run(() => api('putPresence', { params: { id }, body: { item_ids, ...view?.() } }));
  send();
  if (item_ids.length || view) {
    const timer = setInterval(send, 2000);
    return () => clearInterval(timer);
  }
}
export function usePresence(
  id: string,
  items: Tile[],
  gesture: string | string[] | null,
  pen: string | null,
  tiles: Tile[],
  groups: Tile[],
  size: Size,
) {
  const key = useComments((s) => operatingIds(items, gesture, pen, id, s).join(','));
  // Sample the rendered scene on the heartbeat, not on each frame of a drag or zoom.
  const current = useRef({ tiles, groups, size });
  current.current = { tiles, groups, size };
  useEffect(
    () =>
      reportPresence(id, key ? key.split(',') : [], () => {
        const { tiles, groups, size } = current.current;
        return visiblePresence(tiles, groups, useSpace.getState().view, size);
      }),
    [id, key],
  );
  useEffect(
    () => () => {
      run(() => api('putPresence', { params: { id }, body: { item_ids: [] } }, true));
    },
    [id],
  );
}
