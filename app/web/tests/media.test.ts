import { afterEach, describe, expect, it, vi } from 'vitest';
import { item, version } from '../src/api/fixtures';
import { uploadFile } from '../src/api/client';
import { mediaFrame } from '../src/canvas/media/MediaPicture';
import { mediaKey, MediaSession } from '../src/canvas/media/session';
import type { Tile } from '../src/canvas/geometry';
import { uploadMime } from '../src/canvas/useImageDrop';
import { imagePixels, svgSize } from '../src/canvas/media/svg';
import { animationSlots, firstFrame, decodeFrame } from '../src/canvas/media/animated';
import { PlaybackLimit, posterTime, videoFrame } from '../src/canvas/media/video';
import { pageTransform, PageBridge, finishPage } from '../src/canvas/media/page';
import { selectionMedia, freezeFields } from '../src/canvas/media/frames';

const workId = '01J123456789ABCDEFGHJKMNPQ';
const png = 'data:image/png;base64,AA==';
afterEach(() => vi.unstubAllGlobals());

describe('canvas media', () => {
  it('accepts video, SVG and single-file HTML on either upload path', () => {
    expect(
      ['clip.MP4', 'clip.webm', 'art.svg', 'index.htm', 'site.zip'].map((name) => uploadMime({ name, type: '' })),
    ).toEqual(['video/mp4', 'video/webm', 'image/svg+xml', 'text/html', '']);
    expect(uploadMime({ name: 'screenshot', type: 'image/png' })).toBe('image/png');
  });
  it('loads the original SVG with bounded rasterization dimensions', async () => {
    expect(svgSize(5000, 1000)).toEqual({ width: 4096, height: 819 });
    const img = { decode: vi.fn() } as unknown as HTMLImageElement;
    expect(await imagePixels('/original.svg', 800, 500, () => img)).toBe(img);
    expect(img).toMatchObject({ src: '/original.svg', width: 800, height: 500 });
  });
  it('uses a static thumbnail without ImageDecoder, and decodes frame index and timing with it', async () => {
    const frame = { duration: 170000, close: vi.fn() } as unknown as VideoFrame;
    const decode = vi.fn(async () => ({ image: frame }));
    const paint = vi.fn();
    const fallback = vi.fn(async () => 'first');
    expect(await firstFrame(fallback)).toEqual({ image: 'first', context: { frame: 0 } });
    expect(await decodeFrame({ decode }, 2, paint)).toBe(170);
    expect(decode).toHaveBeenCalledWith({ frameIndex: 2 });
    expect(paint).toHaveBeenCalledWith(frame, { frame: 2 });
    expect(frame.close).toHaveBeenCalledOnce();
  });
  it('animates up to eight visible, large-enough objects', () => {
    const tiles = Array.from({ length: 12 }, (_, i) => ({
      id: String(i),
      visible: i !== 0,
      pixels: i === 1 ? 63 : 64,
    }));
    expect([...animationSlots(tiles)]).toEqual(['2', '3', '4', '5', '6', '7', '8', '9']);
  });
  it('pauses the oldest video on the third play and captures the presented frame', () => {
    const limit = new PlaybackLimit();
    const a = vi.fn(),
      b = vi.fn(),
      c = vi.fn();
    limit.start(a);
    limit.start(b);
    limit.start(c);
    expect(a).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
    expect(posterTime(6)).toBeCloseTo(0.6);
    expect(posterTime(50)).toBe(1);
    const video = { currentTime: 3, videoWidth: 480, videoHeight: 270 } as HTMLVideoElement;
    expect(videoFrame(video, 2.97)).toEqual({ image: video, context: { time_sec: 2.97 } });
  });
  it('follows object movement, canvas pan and zoom without changing the iframe design dimensions', () => {
    expect(pageTransform({ x: 10, y: 50, w: 320, h: 200, rotation: 0 }, { x: 5, y: -5, scale: 2 })).toEqual({
      left: 25,
      top: 95,
      width: 320,
      height: 200,
      transform: 'rotate(0deg) scale(2)',
    });
    expect(pageTransform({ x: 35, y: 25, w: 320, h: 200, rotation: 5 }, { x: -20, y: 110, scale: 0.5 })).toMatchObject({
      left: -2.5,
      top: 122.5,
      transform: 'rotate(5deg) scale(0.5)',
    });
  });
  it('accepts only the exact sandbox origin and iframe source for capture and Escape', async () => {
    const source = { postMessage: vi.fn() } as unknown as Window;
    const origin = 'http://localhost:8801';
    const escape = vi.fn();
    const bridge = new PageBridge(origin, () => source, escape);
    const pending = bridge.capture();
    const [msg, target] = (source.postMessage as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(target).toBe(origin);
    const result = { origin, source, data: { type: 'sakkan:captured', id: msg.id, png } };
    expect(bridge.receive({ ...result, origin: 'http://127.0.0.1:8801' })).toBe(false);
    expect(bridge.receive({ ...result, source: {} as Window })).toBe(false);
    expect(bridge.receive({ ...result, data: { ...result.data, id: 'wrong' } })).toBe(false);
    expect(bridge.receive(result)).toBe(true);
    expect(await pending).toBe(png);
    expect(bridge.receive({ origin, source, data: { type: 'sakkan:key', key: 'Escape' } })).toBe(true);
    expect(escape).toHaveBeenCalledOnce();
  });
  it('keeps the live page picture on exit and uploads it only when poster is absent', async () => {
    const img = {} as HTMLImageElement;
    const load = vi.fn(async () => img),
      save = vi.fn(),
      put = vi.fn();
    await finishPage(png, null, load, save, put);
    expect(save).toHaveBeenCalledWith({ image: img });
    expect(put).toHaveBeenCalledOnce();
    await finishPage(png, 'existing', load, save, put);
    expect(put).toHaveBeenCalledOnce();
    await finishPage(null, null, load, save, put);
    expect(save).toHaveBeenCalledTimes(2);
  });
  it('includes all versioned media in selection images and uses the targeted current frame context', () => {
    const rows = ['video', 'html', 'svg', 'animated'].map((id) => ({
      id,
      current_version_id: `v-${id}`,
      current_version: {} as NonNullable<Tile['current_version']>,
    }));
    const frames = new Map([
      ['video', { context: { time_sec: 2.97 } }],
      ['animated', { context: { frame: 3 } }],
    ]);
    expect(selectionMedia(rows, frames, { kind: 'element', item_id: 'video' })).toEqual({
      images: rows.map((r) => ({ item_id: r.id, version_id: r.current_version_id })),
      context: { time_sec: 2.97 },
    });
    expect(selectionMedia(rows, frames, { kind: 'area', item_id: 'animated' })).toEqual({
      images: [{ item_id: 'animated', version_id: 'v-animated' }],
      context: { frame: 3 },
    });
  });
  it('uses the current canvas frame for video and animation, SVG original, page image or first-frame thumb', async () => {
    const drawImage = vi.fn();
    class FakeCanvas {
      width = 40;
      height = 20;
      getContext = () => ({ drawImage, clearRect: vi.fn() });
    }
    class FakeImage {
      src = '';
      width = 40;
      height = 20;
      async decode() {}
    }
    vi.stubGlobal('ImageDecoder', undefined);
    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('HTMLCanvasElement', FakeCanvas);
    vi.stubGlobal('document', { createElement: () => new FakeCanvas() });
    const session = new MediaSession();
    const base = item(workId, 'a0');
    const sha = 'a'.repeat(64);
    const poster = 'b'.repeat(64);
    const v = version(base, sha);
    const t = { ...base, current_version_id: v.id, current_version: v };
    const capture = (mime: string, options: Partial<typeof v> = {}) =>
      mediaFrame(
        {
          id: workId,
          t: { ...t, current_version: { ...v, ...options, mime } },
          quality: 'original',
          width: 150,
          height: 90,
        },
        session,
      );
    expect(await capture('image/svg+xml')).toMatchObject({
      image: { src: `/api/works/${workId}/blobs/${sha}`, width: 150, height: 90 },
    });
    expect(await capture('image/gif', { media_json: { frames: 4 } })).toMatchObject({
      image: { src: `/api/works/${workId}/thumbs/${sha}/1600` },
      context: { frame: 0 },
    });
    expect(await capture('text/html', { poster_sha: poster })).toMatchObject({
      image: { src: `/api/works/${workId}/blobs/${poster}` },
    });
    const canvas = new FakeCanvas() as unknown as HTMLCanvasElement;
    session.frames.set(mediaKey(t), { image: canvas, context: { time_sec: 1.75 } });
    const current = await capture('video/mp4', { poster_sha: poster });
    expect(current?.context).toEqual({ time_sec: 1.75 });
    expect(current?.image).not.toBe(canvas);
    expect(drawImage).toHaveBeenLastCalledWith(canvas, 0, 0, 40, 20);
    session.frames.set(mediaKey(t), { image: canvas, context: { frame: 2 } });
    expect((await capture('image/gif', { media_json: { frames: 4 } }))?.context).toEqual({ frame: 2 });
  });
  it('sends source version and exact frame timestamp only for video freezes', async () => {
    const row = item(workId, 'a0');
    const v = version(row, 'a'.repeat(64));
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ item: row, version: v }));
    vi.stubGlobal('fetch', fetcher);
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'frame.png', { type: 'image/png' });
    await uploadFile(workId, file, false, freezeFields(v.id, { time_sec: 0 }));
    await uploadFile(workId, file, false, freezeFields(v.id, { frame: 2 }));
    const [video, animated] = fetcher.mock.calls.map(([, options]) => options.body as FormData);
    expect(video.get('source_version_id')).toBe(v.id);
    expect(video.get('at_sec')).toBe('0');
    const png = video.get('bytes') as File;
    expect(png).toMatchObject({ name: 'frame.png', type: 'image/png' });
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(new Uint8Array(await file.arrayBuffer()));
    expect(animated.get('source_version_id')).toBe(v.id);
    expect(animated.has('at_sec')).toBe(false);
  });
});
