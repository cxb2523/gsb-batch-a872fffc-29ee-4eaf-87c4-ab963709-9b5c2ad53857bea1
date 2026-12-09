import { useEffect, useRef, type RefObject } from 'react';
import type Konva from 'konva';
import { Rect } from 'react-konva';
import { Camera } from 'lucide-react';
import { whileInputDebugEnabled } from '../../debugReport';
import { observeInput, traceMouse } from '../../input/trace';
import { run, useSpace } from '../../api/workspace';
import { IconButton, token } from '../../ui/components';
import type { Tile } from '../geometry';
import { mediaKey, isRaster, tileMedia, useMediaSession, type MediaSession } from './session';
import { freeze } from './sources';

export function MediaControls({
  t,
  session,
  group,
  inking,
}: {
  t: Tile;
  session: MediaSession;
  group: RefObject<Konva.Group | null>;
  inking?: boolean;
}) {
  const key = mediaKey(t),
    kind = tileMedia(t);
  useEffect(() => {
    const node = group.current;
    if (!node) return;
    const page = kind === 'html' || kind === 'markdown';
    const action = page ? 'openPage' : kind === 'video' ? 'playVideo' : null;
    if (!t.current_version || inking) {
      // Konva doesn't arm media controls in these states. Observe a real double-click
      // only; do not enable playback, closing pages, or intercepting single clicks.
      if (!action) return;
      const blocked = (e: Konva.KonvaEventObject<MouseEvent>) => {
        if (e.evt.button === 0)
          traceMouse(action, 'double', e.evt)?.(inking ? '正在使用畫筆' : '選中的物件沒有目前版本');
      };
      return whileInputDebugEnabled(() => {
        node.on('dblclick.media', blocked);
        return () => {
          node.off('.media');
        };
      });
    }
    const start = (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button !== 0) return;
      if (e.target.name() === 'media-play') {
        traceMouse('playVideo', 'double', e.evt)?.('播放按鈕已處理第一下點擊');
      } else if (page) {
        void observeInput(() => session.openPage(key), traceMouse('openPage', 'double', e.evt));
      } else {
        session.closePage();
        const video = session.state.getState().videos.get(key);
        const result = kind === 'video' ? traceMouse('playVideo', 'double', e.evt) : undefined;
        if (video) video.toggle(result);
        else result?.('影片尚未載入');
      }
    };
    const click = (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button === 0 && e.target.name() === 'media-play') {
        e.cancelBubble = true;
        // A center double-click also fires two clicks on the play button.
        if (e.evt.detail > 1) return;
        session.closePage();
        session.state.getState().videos.get(key)?.toggle();
      }
    };
    node.on('dblclick.media', start);
    node.on('click.media', click);
    return () => {
      node.off('.media');
    };
  }, [group, inking, key, kind, session, t.current_version]);
  return null;
}
export function MediaFlash({ t }: { t: Tile }) {
  const scale = useSpace((s) => s.view.scale);
  const shape = useRef<Konva.Rect>(null);
  useEffect(() => {
    if (!shape.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const node = shape.current,
      start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const p = Math.min(1, (now - start) / 900);
      node.opacity((1 - p) * (0.6 + 0.4 * Math.cos(p * 2 * Math.PI)));
      if (p < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <Rect
      ref={shape}
      width={t.w}
      height={t.h}
      listening={false}
      cornerRadius={10}
      stroke={token('accent')}
      strokeWidth={2 / scale}
      shadowColor={token('accent')}
      shadowBlur={4 / scale}
    />
  );
}
export function FreezeButton({ id, t }: { id: string; t: Tile }) {
  const session = useMediaSession();
  if (!session || !t.current_version || !t.current_version_id || isRaster(t)) return null;
  return <IconButton icon={Camera} label="定格成圖" onClick={() => run(() => freeze(id, t, session))} />;
}
