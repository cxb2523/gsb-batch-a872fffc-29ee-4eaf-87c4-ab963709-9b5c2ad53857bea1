import { useEffect, useRef, useState, type RefObject } from 'react';
import type Konva from 'konva';
import { Circle, Group, Line } from 'react-konva';
import type { InputResult } from '../../debugReport';
import { token } from '../../ui/components';
import { useImage } from '../layerAssets';
import { Picture, Pill } from './Picture';
import { copyFrame, pngBlob, type MediaModule, type PictureProps } from './frames';
import { original, posterFrame, posterUrl, putPoster } from './assets';
import { mediaKey } from './session';
import { posterTime, videoFrame, videoFrames } from './video';
import { durationLabel } from '../../ui/duration';

const storedDuration = (t: PictureProps['t']) => {
  const meta = t.current_version?.media_json;
  return meta && 'duration_sec' in meta ? meta.duration_sec : null;
};

function VideoPicture({ id, t, session, quality, scale, visible, sampling }: PictureProps) {
  const key = mediaKey(t),
    url = original(id, t);
  const duration = storedDuration(t);
  const poster = useImage(posterUrl(id, t, quality));
  const lastPoster = useRef<HTMLImageElement>(undefined);
  // Selection or zoom can request a different poster resolution. Keep the decoded one until it arrives.
  if (poster) lastPoster.current = poster;
  const [video] = useState(() => document.createElement('video'));
  const [playing, setPlaying] = useState(false);
  const picture = useRef<Konva.Image>(null);
  const cached = session.frames.get(key);
  const latest = useRef({ t, duration, visible });
  latest.current = { t, duration, visible };
  useEffect(() => bindVideo({ video, url, session, key, latest, picture, setPlaying }), [key, session, url, video]);
  useEffect(() => {
    if (!visible) video.pause();
  }, [visible, video]);
  useEffect(() => {
    if (!visible || t.current_version?.poster_sha || session.posterWork.has(key)) return;
    session.posterWork.add(key);
    return generatePoster(
      url,
      duration,
      (bytes) => putPoster(id, latest.current.t, bytes),
      () => session.posterWork.delete(key),
    );
  }, [duration, id, key, session, t.current_version?.poster_sha, url, visible]);
  return (
    <>
      <Picture ref={picture} t={t} image={cached?.image ?? lastPoster.current} />
      {!sampling && !playing && t.w * scale >= 120 && (
        <>
          <Group x={t.w / 2} y={t.h / 2} scaleX={1 / scale} scaleY={1 / scale}>
            <Circle name="media-play" radius={22} fill={token('glass')} stroke={token('line')} strokeWidth={1} />
            <Line points={[-5, -9, 9, 0, -5, 9]} closed fill={token('white')} listening={false} />
          </Group>
          {duration !== null && (
            <Pill x={8 / scale} y={t.h - 26 / scale} scale={scale} text={durationLabel(duration)} />
          )}
        </>
      )}
    </>
  );
}

type VideoBinding = {
  video: HTMLVideoElement;
  url: string;
  session: PictureProps['session'];
  key: string;
  latest: RefObject<{ duration: number | null; visible: boolean }>;
  picture: RefObject<Konva.Image | null>;
  setPlaying: (playing: boolean) => void;
};

function bindVideo({ video, url, session, key, latest, picture, setPlaying }: VideoBinding) {
  const cached = session.frames.get(key);
  let lastUi = 0,
    interacted = !!cached;
  let pending: number | undefined;
  let cancelFrames: (() => void) | undefined;
  const canvas = (cached?.image as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
  const pause = () => video.pause();
  const toggle = (result?: InputResult) => {
    interacted = true;
    if (!video.paused) {
      pause();
      result?.();
    } else {
      session.playback.start(pause);
      void video.play().then(
        () => result?.(),
        (error: unknown) => {
          session.playback.stop(pause);
          result?.(error instanceof Error ? `無法播放：${error.message}` : '無法播放影片');
        },
      );
    }
  };
  const total = () => {
    if (!video.readyState) return latest.current.duration;
    return Number.isFinite(video.duration) ? video.duration : null;
  };
  const seek = (time: number) => {
    interacted = true;
    pending = Math.max(0, Math.min(total() ?? Infinity, time));
    if (video.readyState) video.currentTime = pending;
    else {
      video.preload = 'auto';
      video.load();
    }
    update(pending);
  };
  const update = (time = pending ?? video.currentTime) =>
    session.video(key, {
      duration: total(),
      time,
      playing: !video.paused,
      toggle,
      seek,
    });
  const paint = (time: number) => {
    if (video.readyState < 2 || video.seeking || !video.videoWidth || !interacted) return;
    const { context } = videoFrame(video, time);
    session.frames.set(key, { image: copyFrame(video, video.videoWidth, video.videoHeight, canvas), context });
    picture.current?.image(canvas);
    picture.current?.getLayer()?.batchDraw();
    if (performance.now() - lastUi >= 80) {
      lastUi = performance.now();
      update(time);
    }
  };
  const start = () => {
    if (!latest.current.visible) return pause();
    setPlaying(true);
    update();
    cancelFrames?.();
    cancelFrames = videoFrames(video, paint);
  };
  const stop = () => {
    if (!video.paused && !video.ended) return;
    session.playback.stop(pause);
    setPlaying(false);
    cancelFrames?.();
    update();
  };
  const loaded = () => {
    const time = pending ?? cached?.context?.time_sec;
    if (time !== undefined) video.currentTime = time;
    update();
  };
  const sought = () => {
    if (video.seeking) return;
    pending = undefined;
    paint(video.currentTime);
    update();
  };
  const listeners = Object.entries({
    playing: start,
    pause: stop,
    ended: stop,
    loadedmetadata: loaded,
    durationchange: () => update(),
    seeked: sought,
    loadeddata: sought,
  });
  video.preload = 'none';
  video.playsInline = true;
  for (const [event, fn] of listeners) video.addEventListener(event, fn);
  video.src = url;
  update(cached?.context?.time_sec ?? 0);
  return () => {
    cancelFrames?.();
    for (const [event, fn] of listeners) video.removeEventListener(event, fn);
    pause();
    session.playback.stop(pause);
    session.video(key);
    video.removeAttribute('src');
    video.load();
  };
}

export const videoMedia: MediaModule = {
  Picture: VideoPicture,
  async frame(source) {
    const frame = await posterFrame(source);
    return frame && { ...frame, context: frame.context ?? { time_sec: posterTime(storedDuration(source.t)) } };
  },
};

function generatePoster(
  url: string,
  duration: number | null,
  upload: (bytes: Uint8Array) => Promise<unknown>,
  retry: () => void,
) {
  const video = document.createElement('video');
  let stopped = false,
    sent = false;
  const cleanup = () => {
    stopped = true;
    video.removeAttribute('src');
    video.load();
    if (!sent) retry();
  };
  video.preload = 'auto';
  video.muted = true;
  video.onloadedmetadata = () => {
    // Without stored duration, capture the first frame so its timestamp is known later.
    const time = posterTime(duration);
    if (time > 0) video.currentTime = time;
  };
  video.onerror = cleanup;
  const ready = () => {
    if (stopped || sent || !video.videoWidth) return;
    sent = true;
    const canvas = copyFrame(video, video.videoWidth, video.videoHeight);
    void pngBlob(canvas)
      .then(async (blob) => {
        if (!stopped) await upload(new Uint8Array(await blob.arrayBuffer()));
        else retry();
      })
      .catch(retry)
      .finally(cleanup);
  };
  video.onseeked = ready;
  video.onloadeddata = () => {
    if (!video.seeking) ready();
  };
  video.src = url;
  return cleanup;
}
