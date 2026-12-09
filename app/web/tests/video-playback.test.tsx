import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { item, version } from '../src/api/fixtures';
import { MediaControls } from '../src/canvas/media/MediaControls';
import { MediaOverlay } from '../src/canvas/media/MediaOverlay';
import { mediaKey, MediaSession } from '../src/canvas/media/session';
import { videoMedia } from '../src/canvas/media/VideoPicture';

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (effect: () => void | (() => void)) => effects.push(effect),
}));
vi.mock('react-konva', () => ({ Circle: () => null, Group: () => null, Line: () => null }));
vi.mock('zustand', async (importOriginal) => ({
  ...(await importOriginal<typeof import('zustand')>()),
  // Static rendering would otherwise read Zustand's initial snapshot, not the mounted overlay state.
  useStore: <T, S>(store: { getState: () => T }, selector?: (state: T) => S) =>
    selector ? selector(store.getState()) : store.getState(),
}));
vi.mock('../src/canvas/layerAssets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/canvas/layerAssets')>()),
  useImage: () => ({ src: 'poster.png' }),
}));
vi.mock('../src/ui/components', () => ({ token: () => '', IconButton: () => null }));
vi.mock('../src/canvas/media/Picture', () => ({
  Picture: ({ image }: { image?: HTMLImageElement }) => <img src={image?.src} />,
  Pill: ({ text }: { text: string }) => <span data-pill>{text}</span>,
}));

class FakeVideo extends EventTarget {
  currentTime = 0;
  duration = NaN;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  paused = true;
  play = vi.fn(() => {
    this.paused = false;
    return Promise.resolve();
  });
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  load = vi.fn();
  removeAttribute = vi.fn();
  requestVideoFrameCallback = vi.fn(() => 1);
  cancelVideoFrameCallback = vi.fn();
  loadFrame(duration: number) {
    this.duration = duration;
    this.readyState = 2;
    this.videoWidth = 832;
    this.videoHeight = 468;
    this.dispatchEvent(new Event('loadedmetadata'));
    this.dispatchEvent(new Event('loadeddata'));
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  effects.length = 0;
  vi.unstubAllGlobals();
});
function fixture(duration_sec: number | null = 10) {
  const row = { ...item('work', 'a0'), kind: 'video' as const, new_at: new Date().toISOString() };
  const v = { ...version(row, 'a'.repeat(64), 'video/mp4'), poster_sha: 'b'.repeat(64), media_json: { duration_sec } };
  const t = { ...row, current_version_id: v.id, current_version: v };
  const session = new MediaSession();
  const video = new FakeVideo();
  const canvas = { getContext: () => ({ drawImage: vi.fn(), clearRect: vi.fn() }) };
  vi.stubGlobal('document', { createElement: (name: string) => (name === 'video' ? video : canvas) });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const renderPicture = () =>
    renderToStaticMarkup(
      <videoMedia.Picture id={row.work_id} t={t} quality={1600} scale={1} visible animated={false} session={session} />,
    );
  const transport = () => session.state.getState().videos.get(mediaKey(t))!;
  return { t, session, video, canvas, renderPicture, transport };
}
function mountEffects() {
  for (const effect of effects.splice(0)) {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  }
}

it('plays on the first center double-click of a new video and keeps the poster until a frame is ready', () => {
  const { t, session, video, canvas, renderPicture, transport } = fixture();
  type Handler = (e: { evt: { button: number; detail: number }; target: { name: () => string } }) => void;
  const handlers = new Map<string, Handler>();
  const group = { current: { on: (name: string, fn: Handler) => handlers.set(name, fn), off: vi.fn() } };
  expect(renderPicture()).toContain('src="poster.png"');
  renderToStaticMarkup(
    <MediaControls t={t} session={session} group={group as unknown as ComponentProps<typeof MediaControls>['group']} />,
  );
  mountEffects();
  expect(t.new_at).toBeTruthy();
  const click = (detail: number) => ({ evt: { button: 0, detail }, target: { name: () => 'media-play' } });
  handlers.get('click.media')!(click(1));
  handlers.get('click.media')!(click(2));
  handlers.get('dblclick.media')!(click(2));
  expect(video.play).toHaveBeenCalledOnce();
  expect(video.pause).not.toHaveBeenCalled();
  expect(video.readyState).toBe(0);
  expect(session.frames.has(mediaKey(t))).toBe(false);
  expect(renderPicture()).toContain('src="poster.png"');
  video.loadFrame(10);
  video.dispatchEvent(new Event('playing'));
  expect(transport().playing).toBe(true);
  expect(session.frames.get(mediaKey(t))).toEqual({ image: canvas, context: { time_sec: 0 } });
  expect(renderPicture()).not.toContain('src="poster.png"');
});

it('omits the unknown-duration pill and shows a total on the timeline only when the video reports one', () => {
  const { t, session, video, renderPicture, transport } = fixture(null);
  expect(renderPicture()).not.toContain('data-pill');
  mountEffects();
  const timeline = () =>
    renderToStaticMarkup(
      <MediaOverlay id="work" tiles={[t]} view={{ x: 0, y: 0, scale: 1 }} selected={t.id} session={session} />,
    );
  video.currentTime = 2;
  video.loadFrame(Infinity);
  expect(timeline()).toContain('<span>0:02</span>');
  expect(timeline()).toContain('disabled=""');
  video.duration = 15;
  video.dispatchEvent(new Event('durationchange'));
  expect(transport().duration).toBe(15);
  expect(timeline()).toMatch(/<span>0:02\s*\/\s*0:15<\/span>/);
  video.duration = NaN;
  video.dispatchEvent(new Event('durationchange'));
  expect(timeline()).toContain('<span>0:02</span>');
});
