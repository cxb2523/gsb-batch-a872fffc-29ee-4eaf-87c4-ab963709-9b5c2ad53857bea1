import { useEffect, useRef, type CSSProperties } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { sandboxOrigin } from '@sakkan/shared';
import { useStore } from 'zustand';
import { observeInput, traceKey } from '../../input/trace';
import { run, select } from '../../api/workspace';
import { getSandboxPort } from '../../api/sandbox';
import { IconButton } from '../../ui/components';
import { bounds, screenRect } from '../../comments/model';
import { titleOf, type Tile, type View } from '../geometry';
import { createPageUrl, finishPage, PageBridge, pageTransform } from './page';
import { durationLabel } from '../../ui/duration';
import { mediaKey, type MediaSession, type TilePosition, type Transport } from './session';
import { loadImage } from '../layerAssets';
import { putPoster } from './assets';
import type { Frame } from './frames';
import './media.css';

function Timeline({
  t,
  position,
  transport: v,
  view,
}: {
  t: Tile;
  position: TilePosition;
  transport: Transport;
  view: View;
}) {
  const rect = screenRect(bounds(position), view);
  const width = Math.max(rect.w, 240);
  return (
    <div
      className="media-timeline glass"
      aria-label={`${titleOf(t)} 時間軸`}
      style={{ left: rect.x + (rect.w - width) / 2, top: rect.y + rect.h + 8, width }}
    >
      <IconButton
        icon={v.playing ? Pause : Play}
        label={v.playing ? '暫停' : '播放'}
        onClick={() => {
          select(t.id);
          v.toggle();
        }}
      />
      <IconButton icon={ChevronLeft} label="上一格" onClick={() => v.seek(v.time - 1 / 30)} />
      <IconButton icon={ChevronRight} label="下一格" onClick={() => v.seek(v.time + 1 / 30)} />
      <input
        aria-label="影片進度"
        type="range"
        min={0}
        max={v.duration ?? 0}
        step="any"
        disabled={v.duration === null}
        value={Math.min(v.time, v.duration ?? 0)}
        style={{ '--played': `${v.duration ? (100 * v.time) / v.duration : 0}%` } as CSSProperties}
        onChange={(e) => v.seek(e.currentTarget.valueAsNumber)}
      />
      <span>
        {durationLabel(v.time)}
        {v.duration !== null && ` / ${durationLabel(v.duration)}`}
      </span>
    </div>
  );
}
function LivePage({
  id,
  t,
  position,
  view,
  session,
}: {
  id: string;
  t: Tile;
  position: TilePosition;
  view: View;
  session: MediaSession;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const key = mediaKey(t);
  const latest = useRef(t);
  latest.current = t;
  useEffect(() => {
    let active = true;
    let pending: Promise<Frame | undefined> | undefined;
    let closing: Promise<void> | undefined;
    const bridge = new PageBridge(
      sandboxOrigin(location.hostname, getSandboxPort()),
      () => iframe.current?.contentWindow ?? null,
      () => void close(),
    );
    function capture() {
      return (pending ??= bridge
        .capture()
        .then(async (png) => {
          let result: Frame | undefined;
          if (!active) return result;
          await finishPage(
            png,
            latest.current.current_version?.poster_sha ?? null,
            loadImage,
            (frame) => {
              if (!active) return;
              result = frame;
              session.rememberPageFrame(key, frame);
            },
            async (bytes) => {
              if (!active || session.posterWork.has(key)) return;
              session.posterWork.add(key);
              void putPoster(id, latest.current, bytes).catch(() => session.posterWork.delete(key));
            },
          );
          return result;
        })
        .finally(() => {
          pending = undefined;
        }));
    }
    function close() {
      return (closing ??= capture()
        .catch(() => {})
        .then(() => {
          if (active && session.state.getState().page?.key === key) session.state.setState({ page: null });
        }));
    }
    session.state.setState({ page: { key, capture, close } });
    const receive = (e: MessageEvent) => bridge.receive(e);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog:modal')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const result = traceKey('escape', e);
      run(async () => observeInput(close, result));
    };
    window.addEventListener('message', receive);
    window.addEventListener('keydown', escape, true);
    return () => {
      active = false;
      bridge.dispose();
      window.removeEventListener('message', receive);
      window.removeEventListener('keydown', escape, true);
    };
  }, [id, key, session]);
  return (
    <div className="media-live-page" style={pageTransform(position, view)}>
      <iframe
        ref={iframe}
        title={titleOf(t)}
        src={createPageUrl(location.hostname, id, t.current_version_id!, getSandboxPort())}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="origin"
      />
      <span
        className="media-page-hint"
        style={{ transform: `scale(${1 / view.scale})`, bottom: `calc(100% + ${6 / view.scale}px)` }}
      >
        操作中 · Esc 離開
      </span>
      <span className="media-page-outline" style={{ inset: -3 / view.scale, borderWidth: 2 / view.scale }} />
    </div>
  );
}
export function MediaOverlay({
  id,
  tiles,
  view,
  selected,
  session,
}: {
  id: string;
  tiles: Tile[];
  view: View;
  selected: string | null;
  session: MediaSession;
}) {
  const { videos, page, positions } = useStore(
    session.state,
    useShallow((s) => ({
      videos: s.videos,
      page: s.page,
      positions: s.videos.size || s.page ? s.positions : undefined,
    })),
  );
  const live = page && tiles.find((t) => mediaKey(t) === page.key);
  useEffect(() => {
    if (page && !live) session.state.setState({ page: null });
  }, [live, page, session]);
  return (
    <div className="media-overlay" data-media-overlay>
      {videos.size > 0 &&
        tiles.map((t) => {
          const key = mediaKey(t),
            transport = videos.get(key);
          return (
            transport &&
            (transport.playing || selected === t.id) && (
              <Timeline key={key} t={t} transport={transport} position={positions?.get(t.id) ?? t} view={view} />
            )
          );
        })}
      {live && (
        <LivePage
          key={page.key}
          id={id}
          t={live}
          position={positions?.get(live.id) ?? live}
          view={view}
          session={session}
        />
      )}
    </div>
  );
}
