import { useEffect, useRef } from 'react';
import { select } from '../../api/workspace';
import type { Tile } from '../geometry';
import { maskOf, renderMask } from './softMask';
import { naturalSize } from '../pen/geometry';
import { startTool } from './useArtistTools';
export function editMask(t: Tile) {
  select(t.id);
  startTool({ kind: 'mask', id: t.id });
}
export function MaskBadge({ t }: { t: Tile }) {
  const ref = useRef<HTMLCanvasElement>(null),
    m = maskOf(t);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(renderMask(c.width, c.height, m, naturalSize(t)), 0, 0);
  }, [m, t]);
  if (!m.strokes.length) return null;
  return (
    <button
      className="artist-mask-thumb"
      title={m.disabled ? '軟邊遮罩（已停用）' : '編輯軟邊遮罩'}
      aria-label="遮罩縮圖"
      disabled={t.locked}
      onClick={(e) => {
        e.stopPropagation();
        editMask(t);
      }}
    >
      <canvas
        ref={ref}
        width={Math.max(1, Math.round(48 * Math.min(1, t.w / t.h)))}
        height={Math.max(1, Math.round(48 * Math.min(1, t.h / t.w)))}
      />
    </button>
  );
}
