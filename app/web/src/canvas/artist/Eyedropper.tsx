import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type Konva from 'konva';
import { Pipette, Plus, X } from 'lucide-react';
import { run, toast } from '../../api/workspace';
import { useUiScale } from '../../ui/scale';
import type { Point } from '../geometry';
import { rgbOf, pastePalette } from './paletteCard';
import { closeSwatchTray, keepColor, useArtistTools } from './useArtistTools';
import { useCanvasInspect } from './useCanvasInspect';

async function copy(hex: string) {
  try {
    await navigator.clipboard.writeText(hex);
  } catch {
    const el = document.createElement('textarea');
    el.value = hex;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.append(el);
    el.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      /* clipboard is unavailable */
    } finally {
      el.remove();
    }
    if (!copied) {
      toast(`無法存取剪貼簿：${hex}`);
      return;
    }
  }
  toast(`已複製 ${hex}`);
}
type Sample = Point & { hex: string | null };
export function Eyedropper({ stage, work }: { stage: RefObject<Konva.Stage | null>; work: string }) {
  const colors = useArtistTools((s) => s.colors),
    active = useArtistTools((s) => s.tool?.kind === 'eye'),
    showTray = useArtistTools((s) => s.trayOpen && (s.tool?.kind === 'eye' || s.colors.length > 0));
  const [sample, set] = useState<Sample | null>(null),
    [busy, saving] = useState(false);
  const zoom = useUiScale(),
    loupe = useRef<HTMLCanvasElement>(null),
    last = useRef<Point | null>(null),
    pointer = useRef<Point | null>(null),
    readRef = useRef<(x: number, y: number) => string | null | undefined>(() => undefined);
  function read(clientX: number, clientY: number) {
    // Artwork is drawn to the first Konva layer. Guides and the CSS background are UI,
    // and should not turn a transparent pixel into a made-up RGB value.
    const c = stage.current?.getLayers()[0]?.getNativeCanvasElement(),
      out = loupe.current;
    if (!c || !out) return;
    const r = c.getBoundingClientRect(),
      flip = useCanvasInspect.getState().flipX;
    const x = Math.min(
        c.width - 1,
        Math.max(0, Math.floor(((flip ? r.right - clientX : clientX - r.left) * c.width) / r.width)),
      ),
      y = Math.min(c.height - 1, Math.max(0, Math.floor(((clientY - r.top) * c.height) / r.height)));
    const ctx = out.getContext('2d', { willReadFrequently: true })!;
    ctx.clearRect(0, 0, 11, 11);
    ctx.save();
    if (flip) {
      ctx.translate(11, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(c, x - 5, y - 5, 11, 11, 0, 0, 11, 11);
    ctx.restore();
    const rgb = ctx.getImageData(5, 5, 1, 1).data,
      hex = rgb[3]
        ? '#' +
          [...rgb]
            .slice(0, 3)
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase()
        : null;
    set((prev) =>
      prev && prev.x === clientX && prev.y === clientY && prev.hex === hex ? prev : { x: clientX, y: clientY, hex },
    );
    return hex;
  }
  readRef.current = read;
  useLayoutEffect(() => {
    if (!active) {
      pointer.current = null;
      return;
    }
    // Entering sampling mode clears opaque tile backdrops on Konva's next draw; refresh any hovered sample then.
    const layer = stage.current?.getLayers()[0];
    const refresh = () => {
      if (pointer.current) readRef.current(pointer.current.x, pointer.current.y);
    };
    layer?.on('draw.eyedropper', refresh);
    const frame = requestAnimationFrame(refresh);
    return () => {
      cancelAnimationFrame(frame);
      layer?.off('draw.eyedropper');
    };
  }, [active, stage]);
  return (
    <>
      {active && (
        <div
          className="artist-pointer eye-area"
          aria-label="吸色畫布"
          onPointerMove={(e) => {
            pointer.current = { x: e.clientX, y: e.clientY };
            read(e.clientX, e.clientY);
          }}
          onPointerLeave={() => {
            pointer.current = null;
            set(null);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            const hex = read(e.clientX, e.clientY);
            if (hex) {
              keepColor(hex);
              last.current = { x: e.clientX, y: e.clientY };
              run(() => copy(hex));
            } else toast('透明區域');
          }}
        >
          <div
            className="eye-preview"
            aria-hidden="true"
            style={{
              visibility: sample ? 'visible' : 'hidden',
              left: Math.max(6, Math.min(innerWidth - 104, (sample?.x ?? 0) + 16)),
              top: Math.max(6, Math.min(innerHeight - 130, (sample?.y ?? 0) - 128)),
            }}
          >
            <span className="glass">{sample?.hex ?? '透明區域'}</span>
            <div className="eye-lens">
              <canvas width="11" height="11" ref={loupe} />
              <i />
            </div>
          </div>
        </div>
      )}
      {showTray && (
        <aside className="artist-tray artist-float glass" aria-label="吸色色票暫存">
          <header>
            <Pipette size={15} />
            <b>吸色色票暫存</b>
            <small>{colors.length} / 8</small>
            <button type="button" title="關閉色票暫存" aria-label="關閉色票暫存" onClick={closeSwatchTray}>
              <X size={13} />
            </button>
          </header>
          {colors.length ? (
            <>
              {colors.map((v, i) => (
                <div className="swatch-row" key={v}>
                  <button onClick={() => run(() => copy(v))}>
                    <i style={{ background: v }} />
                    {v}
                    <small>{rgbOf(v).join(' · ')}</small>
                  </button>
                  <button
                    title="移除色票"
                    aria-label={`移除 ${v}`}
                    onClick={() =>
                      useArtistTools.setState((s) => {
                        const next = s.colors.filter((_, j) => j !== i);
                        return {
                          colors: next,
                          trayOpen: s.tool?.kind === 'eye' || next.length > 0 ? s.trayOpen : false,
                        };
                      })
                    }
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              <footer>
                <button
                  onClick={() =>
                    useArtistTools.setState((s) => ({
                      colors: [],
                      trayOpen: s.tool?.kind === 'eye' ? s.trayOpen : false,
                    }))
                  }
                >
                  清空
                </button>
                <button
                  className="artist-primary"
                  disabled={busy}
                  onClick={() => {
                    const p = last.current ?? { x: innerWidth * 0.45, y: innerHeight * 0.45 };
                    saving(true);
                    run(async () => {
                      try {
                        await pastePalette(work, colors, {
                          x: Math.max(12, Math.min(p.x + 38, innerWidth * 0.55)),
                          y: Math.max(72 * zoom, Math.min(p.y + 38, innerHeight * 0.56)),
                        });
                        closeSwatchTray();
                      } finally {
                        saving(false);
                      }
                    });
                  }}
                >
                  <Plus size={13} />
                  貼成畫布色票卡
                </button>
              </footer>
            </>
          ) : (
            <p>點選畫布上的顏色，按 Esc 結束吸色。</p>
          )}
        </aside>
      )}
    </>
  );
}
