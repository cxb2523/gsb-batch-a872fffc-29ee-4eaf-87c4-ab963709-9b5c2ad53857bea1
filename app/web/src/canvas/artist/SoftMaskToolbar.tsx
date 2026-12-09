import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Check, Eraser, Paintbrush, RotateCcw } from 'lucide-react';
import { toast, useSpace } from '../../api/workspace';
import { world, type Tile } from '../geometry';
import { localPoint, naturalSize } from '../pen/geometry';
import { artworkPoint, useCanvasInspect } from './useCanvasInspect';
import { finishTool } from './useArtistTools';
import { maskOf, type SoftMaskStroke } from './softMask';
import { inside, maskGesture } from './maskGesture';
import { previewGesture, commitGesture, useMaskDrafts } from './maskQueue';

export function SoftMaskToolbar({ t, work }: { t: Tile; work: string }) {
  const [mode, setMode] = useState<SoftMaskStroke['mode']>('erase'),
    [size, setSize] = useState(0.22),
    [softness, setSoftness] = useState(0.65);
  const ring = useRef<HTMLDivElement>(null),
    active = useRef<{ pointer: number; gesture: ReturnType<typeof maskGesture> } | null>(null);
  const queued = useMaskDrafts((m) => !!m.get(t.id)?.queue.length);
  const flip = useCanvasInspect((s) => s.flipX);
  const view = useSpace((s) => s.view),
    natural = naturalSize(t),
    min = Math.min(natural.width, natural.height),
    diameter = min * size * view.scale;
  const cancel = () => {
    active.current = null;
    previewGesture(t.id, []);
  };
  useEffect(() => {
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);
  function point(e: PointerEvent) {
    const p = localPoint(world(artworkPoint(e), view), t);
    return { x: p.x / t.w, y: p.y / t.h };
  }
  function track(e: PointerEvent) {
    const el = ring.current;
    if (el) {
      el.hidden = false;
      el.style.left = `${e.clientX}px`;
      el.style.top = `${e.clientY}px`;
    }
    const d = active.current;
    if (!d || d.pointer !== e.pointerId) return;
    d.gesture.move(point(e));
    previewGesture(t.id, d.gesture.strokes);
  }
  return (
    <>
      <div
        className="artist-pointer mask-paint"
        aria-label="軟邊遮罩畫布"
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || active.current) return;
          const p = point(e);
          if (!inside(p)) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          active.current = { pointer: e.pointerId, gesture: maskGesture(p, { mode, size, softness }) };
          track(e);
        }}
        onPointerMove={track}
        onPointerUp={(e) => {
          if (active.current?.pointer !== e.pointerId) return;
          track(e);
          const { gesture } = active.current;
          active.current = null;
          if (gesture.exceeded) {
            cancel();
            toast('遮罩筆畫已達上限');
          } else commitGesture(work, t.id, gesture.strokes);
        }}
        onLostPointerCapture={() => {
          if (active.current) cancel();
        }}
        onPointerCancel={cancel}
        onPointerLeave={() => {
          if (!active.current && ring.current) ring.current.hidden = true;
        }}
      >
        <div
          hidden
          ref={ring}
          className="brush-ring"
          style={{
            width: (diameter * t.w) / natural.width,
            height: (diameter * t.h) / natural.height,
            transform: `translate(-50%, -50%) rotate(${t.rotation * (flip ? -1 : 1)}deg)`,
          }}
        />
      </div>
      <div role="toolbar" aria-label="軟邊遮罩工具列" className="artist-float artist-mask-bar glass">
        <div className="artist-segments">
          <button aria-pressed={mode === 'erase'} onClick={() => setMode('erase')}>
            <Eraser size={14} />
            擦除
          </button>
          <button aria-pressed={mode === 'restore'} onClick={() => setMode('restore')}>
            <Paintbrush size={14} />
            還原
          </button>
        </div>
        <label>
          筆刷
          <input
            aria-label="筆刷"
            type="range"
            min="1"
            max="80"
            value={Math.round(size * 100)}
            onChange={(e) => setSize(+e.target.value / 100)}
          />
          <output>{Math.max(1, Math.round(size * min))} px</output>
        </label>
        <label>
          柔邊
          <input
            aria-label="柔邊"
            type="range"
            min="0"
            max="100"
            value={Math.round(softness * 100)}
            onChange={(e) => setSoftness(+e.target.value / 100)}
          />
          <output>{Math.round(softness * 100)}%</output>
        </label>
        <button disabled={!queued && !maskOf(t).strokes.length} onClick={() => commitGesture(work, t.id, null)}>
          <RotateCcw size={14} />
          重設遮罩
        </button>
        <button className="artist-primary" onClick={finishTool}>
          <Check size={14} />
          完成
        </button>
      </div>
    </>
  );
}
