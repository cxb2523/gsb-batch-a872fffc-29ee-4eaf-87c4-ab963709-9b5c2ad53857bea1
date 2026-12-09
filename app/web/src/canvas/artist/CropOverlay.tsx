import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Crop } from 'lucide-react';
import { api } from '../../api/client';
import { applyItems, run, select, toast, useSpace } from '../../api/workspace';
import { useUiScale, clampEdge } from '../../ui/scale';
import { imagePoint, screenPoint } from '../pen/geometry';
import { imageUrl, useImage } from '../layerAssets';
import { tileMedia } from '../media/session';
import type { Tile, Point } from '../geometry';
import { artworkPoint, useDisplayView } from './useCanvasInspect';
import { finishTool, useArtistTools } from './useArtistTools';
import { aspects, clamp, cropSourceSize, fitAspect, initialCrop, resizeCrop, type Corner } from './cropGeometry';
import type { Rect, Size } from '../../comments/model';

export function CropOverlay({ t, work, size }: { t: Tile; work: string; size: Size }) {
  const [rect, set] = useState(initialCrop),
    [ratio, choose] = useState<keyof typeof aspects>('自由'),
    [busy, setBusy] = useState(false);
  const bar = useRef<HTMLDivElement>(null),
    drag = useRef<{ pointer: number; origin: Point; rect: Rect; type: Corner | 'draw' | 'move' } | null>(null),
    pending = useRef(false);
  const view = useSpace((s) => s.view),
    display = useDisplayView(view, size.width),
    ui = useUiScale(),
    version = t.current_version!,
    // The PSD's metadata already describes its composite. Never decode a raw PSD as a browser image.
    psd = tileMedia(t) === 'psd',
    image = useImage(psd ? '' : imageUrl(work, version.blob_sha, 'original')),
    n = cropSourceSize(t, image, psd);
  const k = (aspects[ratio] * n.height) / n.width,
    pos = screenPoint({ x: 0, y: 0 }, t, display);
  // Re-fit if the oriented original finished decoding after a ratio preset was picked.
  useLayoutEffect(() => {
    if (k) set((r) => fitAspect(r, k));
  }, [k]);
  const point = (e: PointerEvent) => imagePoint(artworkPoint(e), t, view);
  function begin(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary || busy) return;
    const type = ((e.target as HTMLElement).closest<HTMLElement>('[data-crop]')?.dataset.crop ?? 'draw') as NonNullable<
      typeof drag.current
    >['type'];
    drag.current = { pointer: e.pointerId, origin: point(e), rect, type };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const p = point(e),
      r = d.rect;
    if (d.type === 'move')
      set({ ...r, x: clamp(r.x + p.x - d.origin.x, 0, 1 - r.w), y: clamp(r.y + p.y - d.origin.y, 0, 1 - r.h) });
    else {
      const c = d.type === 'draw' ? undefined : d.type;
      const anchor = c ? { x: r.x + (c.endsWith('w') ? r.w : 0), y: r.y + (c.startsWith('n') ? r.h : 0) } : d.origin;
      const box = resizeCrop(anchor, p, k, { x: 1 / n.width, y: 1 / n.height }, c);
      if (box.w > 0 && box.h > 0) set(box);
    }
  }
  function save() {
    if (pending.current || !rect.w || !rect.h) return;
    pending.current = true;
    setBusy(true);
    const tool = useArtistTools.getState().tool;
    run(async () => {
      try {
        const res = await api('cropItem', { params: { id: work, item_id: t.id }, body: { rect } });
        if (useSpace.getState().scene?.work.id !== work || useArtistTools.getState().tool !== tool) return;
        applyItems([res.item]);
        select(res.item.id);
        finishTool();
        toast('已剪成新圖卡');
      } finally {
        pending.current = false;
        setBusy(false);
      }
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.isComposing && !e.repeat && !document.querySelector('dialog:modal')) {
        if (bar.current?.contains(document.activeElement)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        save();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  useLayoutEffect(() => {
    const el = bar.current!;
    const coords = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.w, y: rect.y },
      { x: rect.x, y: rect.y + rect.h },
      { x: rect.x + rect.w, y: rect.y + rect.h },
    ].map((p) => screenPoint(p, t, display));
    const xs = coords.map((p) => p.x),
      ys = coords.map((p) => p.y);
    const place = () => {
      el.style.left = `${clampEdge((Math.min(...xs) + Math.max(...xs)) / 2 / ui - el.offsetWidth / 2, el.offsetWidth, size.width / ui)}px`;
      el.style.top = `${clampEdge(Math.min(...ys) / ui - el.offsetHeight - 10, el.offsetHeight, size.height / ui)}px`;
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    place();
    return () => observer.disconnect();
  }, [rect, t, display, ui, size]);
  return (
    <>
      <div className="artist-pointer crop-area" aria-label="裁切範圍">
        <div
          className="crop-image"
          style={{
            left: pos.x,
            top: pos.y,
            width: t.w * view.scale,
            height: t.h * view.scale,
            transform: `${display.mirrorWidth !== undefined ? 'scaleX(-1) ' : ''}rotate(${t.rotation}deg)`,
          }}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={(e) => {
            if (drag.current?.pointer === e.pointerId) drag.current = null;
          }}
          onLostPointerCapture={() => (drag.current = null)}
        >
          <div
            data-crop="move"
            className="crop-box"
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.w * 100}%`,
              height: `${rect.h * 100}%`,
            }}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((c) => (
              <span key={c} data-crop={c} className={'crop-handle ' + c} />
            ))}
          </div>
        </div>
      </div>
      <div ref={bar} className="artist-float glass crop-hud" role="toolbar" aria-label="裁切工具列">
        <Crop size={15} />
        <output>
          {Math.max(1, Math.round(rect.w * n.width))} × {Math.max(1, Math.round(rect.h * n.height))} px
        </output>
        <div className="artist-segments">
          {(Object.keys(aspects) as (keyof typeof aspects)[]).map((a) => (
            <button key={a} aria-pressed={a === ratio} onClick={() => choose(a)}>
              {a}
            </button>
          ))}
        </div>
        <button className="artist-primary" disabled={busy} onClick={save}>
          剪成新圖卡
        </button>
        <button onClick={finishTool}>取消</button>
      </div>
    </>
  );
}
