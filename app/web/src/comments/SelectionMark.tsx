import { useLayoutEffect, useRef } from 'react';
import { itemToWorld, type Selection } from '@sakkan/shared';
import type { Tile, View } from '../canvas/geometry';
import { useTilePosition, type TilePosition } from '../canvas/media/session';
import { screen, screenRect, type Rect } from './model';

export function MarkBox({
  n,
  r,
  view,
  mode,
  rotation,
}: {
  n: number;
  r: Rect;
  view: View;
  mode: string;
  rotation?: number;
}) {
  const b = screenRect(r, view),
    pad = mode === 'element' ? 4 : 0;
  return (
    <div
      className={'comment-mark ' + mode}
      style={{
        left: b.x - pad,
        top: b.y - pad,
        width: b.w + 2 * pad,
        height: b.h + 2 * pad,
        ...(rotation ? { transformOrigin: 'top left', transform: `rotate(${rotation}deg)` } : {}),
      }}
    >
      <b>#{n}</b>
    </div>
  );
}

export function SelectionMark({
  n,
  selection,
  tile,
  archived,
  view,
}: {
  n: number;
  selection: Selection;
  tile?: Tile;
  archived?: TilePosition;
  view: View;
}) {
  const live = useTilePosition(tile);
  const last = useRef(tile);
  useLayoutEffect(() => {
    if (tile) last.current = tile;
  }, [tile]);
  const position = live ?? archived ?? last.current;
  const norm = selection.norm_rect_json;
  const element = selection.kind === 'element' && !selection.context_json?.stroke && tile?.kind !== 'stroke';
  const rect = element ? { x: 0, y: 0, w: 1, h: 1 } : norm;
  const areaCorners = selection.kind === 'area' ? selection.context_json?.area_corners : undefined;
  const corners =
    areaCorners ||
    (view.mirrorWidth !== undefined &&
      (element || selection.kind === 'area') &&
      rect && [
        { u: rect.x, v: rect.y },
        { u: rect.x + rect.w, v: rect.y },
        { u: rect.x + rect.w, v: rect.y + rect.h },
        { u: rect.x, v: rect.y + rect.h },
      ]);
  if (position && corners) {
    const points = corners.map((p) => screen(itemToWorld(position, p), view));
    const origin = points[0];
    return (
      <div
        className="comment-mark history-mark"
        style={{ left: origin.x, top: origin.y, width: 0, height: 0, border: 0 }}
      >
        <svg aria-hidden="true" width="1" height="1" style={{ position: 'absolute', overflow: 'visible' }}>
          <polygon
            points={points.map((p) => `${p.x - origin.x},${p.y - origin.y}`).join(' ')}
            fill="var(--accent-fill)"
            stroke="var(--accent)"
            strokeWidth="1.5"
            strokeDasharray="4.5 4.5"
          />
        </svg>
        <b>#{n}</b>
      </div>
    );
  }
  let worldRect = selection.world_rect_json,
    rotation: number | undefined;
  if (position && element) {
    worldRect = { x: position.x, y: position.y, w: position.w, h: position.h };
    rotation = position.rotation;
  } else if (position && norm && selection.kind === 'area') {
    worldRect = {
      ...itemToWorld(position, { u: norm.x, v: norm.y }),
      w: norm.w * position.w,
      h: norm.h * position.h,
    };
    rotation = position.rotation;
  }
  return <MarkBox n={n} r={worldRect} view={view} mode="history-mark" rotation={rotation} />;
}
