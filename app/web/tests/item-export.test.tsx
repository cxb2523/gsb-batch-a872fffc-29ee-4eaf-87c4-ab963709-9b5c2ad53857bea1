import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { item, version, work } from '../src/api/fixtures';
import { Editor } from '../src/canvas/Editor';
import { copyOriginalImage } from '../src/canvas/itemExport';
import type { Scene, Tile } from '../src/canvas/geometry';

vi.mock('../src/canvas/pen/Brushes', () => ({ Brushes: () => null }));
vi.mock('../src/canvas/media/MediaControls', () => ({ FreezeButton: () => null }));
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['image', 'image/png', true, true],
  ['image', 'image/svg+xml', true, true],
  ['image', 'image/gif', true, true],
  ['video', 'video/mp4', true, false],
  ['html', 'text/html', true, false],
  ['html', 'text/html', false, false],
  ['note', null, false, false],
] as const)('shows the applicable 儲存 controls on %s %s (can download: %s)', (kind, mime, downloadable, clipboard) => {
  const w = work('工程圖');
  const base = { ...item(w.id, 'a0'), kind };
  const v = mime && { ...version(base, 'a'.repeat(64), mime), downloadable };
  const t: Tile = { ...base, current_version_id: v ? v.id : null, current_version: v || null };
  const scene: Scene = {
    work: w,
    items: [t],
    agents: [],
    sessions: [],
    permissions: [],
    threads: [],
    layers: [],
    seq: 0,
  };
  const html = renderToStaticMarkup(<Editor scene={scene} t={t} />);
  expect(html.includes('aria-label="儲存"')).toBe(!!v);
  expect(html.includes('<span>儲存</span>')).toBe(!!v);
  expect(html.includes('title="另存（Ctrl+Shift+S）"')).toBe(downloadable);
  expect(html.includes('title="複製到剪貼簿（Ctrl+C）"')).toBe(clipboard);
  expect(html.includes('title="在資料夾中顯示（Shift+Alt+R）"')).toBe(!!v);
  expect(html).toContain('title="複製一份（Ctrl+D）"');
  expect(html).toContain('<span class="editor-field-label">不透明度</span>');
  expect(html).toContain('aria-label="不透明度"');
  expect(html).not.toContain('>透明度<');
});

it('writes PNG from original JPEG, preserving the decoded image size', async () => {
  class SourceImage {
    naturalWidth = 640;
    naturalHeight = 480;
    decode = vi.fn().mockResolvedValue(undefined);
  }
  class ClipboardItem {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  const png = new Blob(['converted'], { type: 'image/png' });
  const drawImage = vi.fn();
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ clearRect: vi.fn(), drawImage }),
    toBlob: (done: (result: Blob) => void, mime: string) => {
      expect(mime).toBe('image/png');
      done(png);
    },
  };
  const write = vi.fn(async ([item]: ClipboardItem[]) => {
    expect(await item.items['image/png']).toBe(png);
  });
  const fetchOriginal = vi
    .fn()
    .mockResolvedValue(new Response('original jpeg', { headers: { 'Content-Type': 'image/jpeg' } }));
  vi.stubGlobal('navigator', { clipboard: { write } });
  vi.stubGlobal('ClipboardItem', ClipboardItem);
  vi.stubGlobal('Image', SourceImage);
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('fetch', fetchOriginal);
  const copy = copyOriginalImage('/original.jpeg');
  expect(write).toHaveBeenCalledOnce();
  await copy;
  expect(fetchOriginal).toHaveBeenCalledWith('/original.jpeg');
  expect(drawImage).toHaveBeenCalledWith(expect.any(SourceImage), 0, 0, 640, 480);
  expect([canvas.width, canvas.height]).toEqual([640, 480]);
});

it('clips APNG to the first animation frame and keeps a plain PNG byte-for-byte', async () => {
  const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const chunk = (name: string, length: number) => {
    const bytes = new Uint8Array(length + 12);
    new DataView(bytes.buffer).setUint32(0, length);
    bytes.set(new TextEncoder().encode(name), 4);
    return bytes;
  };
  const still = new Blob([pngSignature, chunk('IHDR', 13), chunk('IDAT', 1)], { type: 'image/png' });
  const animation = new Blob([pngSignature, chunk('IHDR', 13), chunk('acTL', 8), chunk('IDAT', 1)], {
    type: 'image/png',
  });
  const fetchOriginal = vi
    .fn()
    .mockResolvedValueOnce(new Response(still))
    .mockResolvedValueOnce(new Response(animation));
  const close = vi.fn();
  const image = { displayWidth: 30, displayHeight: 40, close };
  const decode = vi.fn().mockResolvedValue({ image });
  const closeDecoder = vi.fn();
  class Decoder {
    static isTypeSupported = async () => true;
    tracks = { ready: Promise.resolve() };
    decode = decode;
    close = closeDecoder;
  }
  const converted = new Blob(['png'], { type: 'image/png' });
  const drawImage = vi.fn();
  let current: Blob | undefined;
  class Item {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  const write = vi.fn(async ([item]: Item[]) => {
    current = await item.items['image/png'];
  });
  vi.stubGlobal('fetch', fetchOriginal);
  vi.stubGlobal('ClipboardItem', Item);
  vi.stubGlobal('navigator', { clipboard: { write } });
  vi.stubGlobal('ImageDecoder', Decoder);
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ clearRect: vi.fn(), drawImage }),
      toBlob: (done: (result: Blob) => void) => done(converted),
    }),
  });
  await copyOriginalImage('/still.png');
  expect(await current?.arrayBuffer()).toEqual(await still.arrayBuffer());
  expect(decode).not.toHaveBeenCalled();
  await copyOriginalImage('/animation.png');
  expect(decode).toHaveBeenCalledWith({ frameIndex: 0 });
  expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 30, 40);
  expect(close).toHaveBeenCalledOnce();
  expect(closeDecoder).toHaveBeenCalledOnce();
  expect(current).toBe(converted);
});
