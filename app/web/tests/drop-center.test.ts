import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeDropPositions,
  DROP_FALLBACK_STEP,
  DROP_MULTI_GAP,
  DROP_VIEWPORT_MARGIN,
  measureFile,
  useImageDrop,
} from '../src/canvas/useImageDrop';
import { uploadFile } from '../src/api/client';

const state = vi.hoisted(() => ({
  clean: undefined as (() => void) | undefined,
  pending: [] as Promise<unknown>[],
  view: { x: 0, y: 0, scale: 1 },
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (fn: () => () => void) => {
    state.clean = fn();
  },
}));
vi.mock('../src/api/client', () => ({ uploadFile: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/api/workspace', () => ({
  run: (fn: () => Promise<unknown>) => {
    state.pending.push(fn());
  },
  useSpace: { getState: () => ({ view: state.view }) },
}));

function makePngHeaderFile(width: number, height: number, name = 'art.png') {
  const buf = new ArrayBuffer(24);
  const bytes = new Uint8Array(buf);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(buf);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return new File([buf], name, { type: 'image/png' });
}

function makePsdHeaderFile(width: number, height: number, name = 'canvas.psd') {
  const buf = new ArrayBuffer(26);
  const bytes = new Uint8Array(buf);
  bytes.set([0x38, 0x42, 0x50, 0x53], 0); // 8BPS
  const view = new DataView(buf);
  view.setUint16(4, 1, false);
  view.setUint32(14, height, false);
  view.setUint32(18, width, false);
  return new File([buf], name, { type: 'image/vnd.adobe.photoshop' });
}

afterEach(() => {
  state.clean?.();
  state.clean = undefined;
  state.pending = [];
  state.view = { x: 0, y: 0, scale: 1 };
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('computeDropPositions', () => {
  const viewport = { width: 1280, height: 800 };
  const identity = { x: 0, y: 0, scale: 1 };

  it('centers a 640x800 image cleanly inside a 1280x800 viewport at 100%', () => {
    const [pos] = computeDropPositions([{ width: 640, height: 800 }], { x: 640, y: 400 }, identity, viewport);
    expect(pos).toEqual({ x: 320, y: 0 });
  });

  it('clamps a large image dropped near the bottom-right edge so it stays inside the viewport', () => {
    const [pos] = computeDropPositions([{ width: 640, height: 800 }], { x: 1200, y: 760 }, identity, viewport);
    expect(pos).toEqual({ x: viewport.width - DROP_VIEWPORT_MARGIN - 640, y: 0 });
    expect(pos.x + 640).toBeLessThanOrEqual(viewport.width);
    expect(pos.y + 800).toBeLessThanOrEqual(viewport.height);
  });

  it('clamps a large image dropped near the top-left edge inside the viewport margin', () => {
    const [pos] = computeDropPositions([{ width: 640, height: 800 }], { x: 20, y: 30 }, identity, viewport);
    expect(pos).toEqual({ x: DROP_VIEWPORT_MARGIN, y: 0 });
  });

  it('centers a smaller image directly on the drop point when it fits comfortably', () => {
    const [pos] = computeDropPositions([{ width: 200, height: 150 }], { x: 300, y: 250 }, identity, viewport);
    expect(pos).toEqual({ x: 200, y: 175 });
  });

  it('keeps an oversized image covering the viewport without leaving an empty corner gap', () => {
    const [centered] = computeDropPositions([{ width: 2000, height: 1500 }], { x: 640, y: 400 }, identity, viewport);
    expect(centered).toEqual({ x: -360, y: -350 });

    const [nudged] = computeDropPositions([{ width: 2000, height: 1500 }], { x: 1200, y: 760 }, identity, viewport);
    expect(nudged.x).toBeLessThanOrEqual(0);
    expect(nudged.x + 2000).toBeGreaterThanOrEqual(viewport.width);
    expect(nudged.y).toBeLessThanOrEqual(0);
    expect(nudged.y + 1500).toBeGreaterThanOrEqual(viewport.height);
  });

  it('handles panned and zoomed viewports in screen coordinates', () => {
    const view = { x: 200, y: -100, scale: 0.5 };
    const [pos] = computeDropPositions([{ width: 640, height: 800 }], { x: 1200, y: 750 }, view, viewport);
    const screenRight = (pos.x + 640) * view.scale + view.x;
    const screenBottom = (pos.y + 800) * view.scale + view.y;
    expect(screenRight).toBe(viewport.width - DROP_VIEWPORT_MARGIN);
    expect(screenBottom).toBe(viewport.height - DROP_VIEWPORT_MARGIN);
  });

  it('spaces multi-file drops horizontally without overlapping and clamps rows that fit in the viewport', () => {
    const sizes = [
      { width: 300, height: 400 },
      { width: 300, height: 400 },
      { width: 300, height: 400 },
    ];
    const positions = computeDropPositions(sizes, { x: 1200, y: 750 }, identity, viewport);
    expect(positions).toHaveLength(3);
    expect(positions[1].x - (positions[0].x + 300)).toBe(DROP_MULTI_GAP);
    expect(positions[2].x - (positions[1].x + 300)).toBe(DROP_MULTI_GAP);
    expect(positions[0].x).toBeGreaterThanOrEqual(DROP_VIEWPORT_MARGIN);
    expect(positions[2].x + 300).toBeLessThanOrEqual(viewport.width - DROP_VIEWPORT_MARGIN);
    expect(positions[0].y + 400).toBeLessThanOrEqual(viewport.height - DROP_VIEWPORT_MARGIN);
  });

  it('keeps wide multi-file drops anchored inside the viewport and spaced apart instead of piling up', () => {
    const sizes = [
      { width: 640, height: 800 },
      { width: 640, height: 800 },
      { width: 640, height: 800 },
    ];
    const positions = computeDropPositions(sizes, { x: 1100, y: 700 }, identity, viewport);
    expect(positions).toEqual([
      { x: DROP_VIEWPORT_MARGIN, y: 0 },
      { x: DROP_VIEWPORT_MARGIN + 640 + DROP_MULTI_GAP, y: 0 },
      { x: DROP_VIEWPORT_MARGIN + (640 + DROP_MULTI_GAP) * 2, y: 0 },
    ]);
  });

  it('keeps shorter items visible vertically when dropped alongside a tall item', () => {
    const positions = computeDropPositions(
      [
        { width: 400, height: 200 },
        { width: 400, height: 1600 },
      ],
      { x: 640, y: 750 },
      identity,
      viewport,
    );
    expect(positions[0].y).toBeGreaterThanOrEqual(DROP_VIEWPORT_MARGIN);
    expect(positions[0].y + 200).toBeLessThanOrEqual(viewport.height - DROP_VIEWPORT_MARGIN);
    expect(positions[1].x).toBe(positions[0].x + 400 + DROP_MULTI_GAP);
  });

  it('preserves world-origin stagger when sizes are unavailable', () => {
    const positions = computeDropPositions([null, null], { x: 100, y: 150 }, { x: 20, y: -10, scale: 2 }, null);
    expect(positions).toEqual([
      { x: 40, y: 80 },
      { x: 40 + DROP_FALLBACK_STEP, y: 80 + DROP_FALLBACK_STEP },
    ]);
  });
});

describe('measureFile', () => {
  it('reads PNG and PSD dimensions from binary headers when DOM image APIs are unavailable', async () => {
    expect(await measureFile(makePngHeaderFile(640, 800))).toEqual({ width: 640, height: 800 });
    expect(await measureFile(makePsdHeaderFile(1920, 1080))).toEqual({ width: 1920, height: 1080 });
  });
});

describe('useImageDrop', () => {
  it('centers and clamps a large dropped image using createImageBitmap dimensions', async () => {
    const close = vi.fn();
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 640, height: 800, close }));

    const onDrop = useImageDrop('work', { current: { x: 640, y: 400 } });
    const file = new File([new Uint8Array(8)], 'hero.png', { type: 'image/png' });
    const drop = { clientX: 1180, clientY: 740, dataTransfer: { files: [file] }, preventDefault: vi.fn() };
    onDrop(drop as unknown as Parameters<typeof onDrop>[0]);
    await Promise.all(state.pending);

    expect(drop.preventDefault).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(uploadFile).toHaveBeenCalledExactlyOnceWith('work', file, false, { x: 616, y: 0 });
  });

  it('places a pasted image centered in the viewport even when the mouse is in a corner', async () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 640, height: 800, close: vi.fn() }));

    useImageDrop('work', { current: { x: 1250, y: 780 } });
    const file = new File([new Uint8Array(8)], 'clip.png', { type: 'image/png' });
    const paste = Object.assign(new Event('paste', { cancelable: true }), { clipboardData: { files: [file] } });
    document.dispatchEvent(paste);
    await Promise.all(state.pending);

    expect(paste.defaultPrevented).toBe(true);
    expect(uploadFile).toHaveBeenCalledExactlyOnceWith('work', file, true, { x: 320, y: 0 });
  });

  it('spaces multi-file image drops without piling them on top of each other', async () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('HTMLInputElement', class {});
    vi.stubGlobal('HTMLTextAreaElement', class {});
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockImplementation(async (f: File) => ({
        width: f.name === 'a.png' ? 640 : 500,
        height: 800,
        close: vi.fn(),
      })),
    );

    const onDrop = useImageDrop('work', { current: { x: 640, y: 400 } });
    const files = [
      new File([new Uint8Array(8)], 'a.png', { type: 'image/png' }),
      new File([new Uint8Array(8)], 'b.png', { type: 'image/png' }),
    ];
    const drop = { clientX: 1180, clientY: 740, dataTransfer: { files }, preventDefault: vi.fn() };
    onDrop(drop as unknown as Parameters<typeof onDrop>[0]);
    await Promise.all(state.pending);

    expect(uploadFile).toHaveBeenCalledTimes(2);
    const first = vi.mocked(uploadFile).mock.calls[0][3] as { x: number; y: number };
    const second = vi.mocked(uploadFile).mock.calls[1][3] as { x: number; y: number };
    expect(first).toEqual({ x: 92, y: 0 });
    expect(second).toEqual({ x: 92 + 640 + DROP_MULTI_GAP, y: 0 });
    expect(second.x + 500).toBeLessThanOrEqual(1280 - DROP_VIEWPORT_MARGIN);
  });
});
