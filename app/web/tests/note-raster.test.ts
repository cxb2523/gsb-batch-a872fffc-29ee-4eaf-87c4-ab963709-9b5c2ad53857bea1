import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { item, work } from '../src/api/fixtures';
import { noteBox, noteLayout } from '../src/canvas/noteLayout';
import { layoutAgentNote, noteOverflow, notePixels, rasterNote } from '../src/canvas/noteRaster';
import type { Tile } from '../src/canvas/geometry';

const fonts = vi.hoisted(() => ({ embed: vi.fn(async (_font: string, _text: string) => '') }));
vi.mock('../src/canvas/noteFonts', () => ({ embedNoteFonts: fonts.embed }));
const note = (text: string): Tile => ({
  ...item(work('Markdown').id, 'a'),
  current_version: null,
  kind: 'note',
  w: 220,
  h: 200,
  data_json: { text },
});
let layoutHeight = 0;
const load = vi.fn(async () => []);
const decode = vi.fn(async () => {});
const getBounds = vi.fn(() => ({ height: layoutHeight }));
function stubDocument(ready = Promise.resolve()) {
  vi.stubGlobal('document', {
    documentElement: {},
    fonts: { load, ready },
    createElementNS: () => {
      const style = { setProperty: vi.fn(), height: '', overflow: '', maskImage: '' };
      const node = {
        style,
        innerHTML: '',
        get textContent() {
          return this.innerHTML.replace(/<[^>]*>/g, '').trim();
        },
        getBoundingClientRect: getBounds,
        cloneNode: () => ({ ...node, style: { ...style } }),
      };
      return node;
    },
    createElement: () => ({ style: {}, append: vi.fn(), remove: vi.fn() }),
    body: { append: vi.fn() },
  });
}
function readSvg(image?: HTMLImageElement) {
  return decodeURIComponent(image!.src.split(',')[1]);
}
beforeEach(() => {
  vi.clearAllMocks();
  layoutHeight = 48;
  stubDocument();
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => 'sans-serif' }));
  vi.stubGlobal(
    'Image',
    class {
      decode = decode;
    },
  );
  vi.stubGlobal(
    'XMLSerializer',
    class {
      serializeToString(node: HTMLElement) {
        return `<div style="height:${node.style.height};${node.style.maskImage ? `mask-image:${node.style.maskImage}` : ''}">${node.innerHTML}</div>`;
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

it('caches one decode per text, width, and pixel resolution; text or width edits repaint', async () => {
  const t = note('**cache original**');
  const box = noteBox(t, true);
  const [first, concurrent] = await Promise.all([rasterNote(box, 1), rasterNote({ ...box }, 1)]);
  expect(first).toBe(concurrent);
  expect(readSvg(first?.image)).toContain('<strong>cache original</strong>');
  expect(decode).toHaveBeenCalledTimes(1);
  const zoomed = await rasterNote(box, 2);
  expect(readSvg(zoomed?.image)).toContain('width="352" height="96"');
  const narrower = await rasterNote(noteBox({ ...t, w: 180 }, true), 1);
  expect(readSvg(narrower?.image)).toContain('width="136" height="48"');
  const edited = await rasterNote(noteBox({ ...t, data_json: { text: '`cache edited`' } }, true), 1);
  expect(readSvg(edited?.image)).toContain('<code>cache edited</code>');
  expect(readSvg(edited?.image)).not.toContain('cache original');
  expect(decode).toHaveBeenCalledTimes(4);
  expect(getBounds).toHaveBeenCalledTimes(3);
  expect(notePixels(1000, 500, 12)).toEqual([4096, 2048]);
  expect(notePixels(100, 6000, 1)).toEqual([69, 4096]);
});

it('clips agent notes at eight lines and masks only the last 16px when they overflow', async () => {
  const t = note('**overflow**');
  const box = noteBox(t, true);
  layoutHeight = 144;
  expect(noteLayout(t).h).toBe(140);
  expect(noteOverflow(128, box)).toEqual({ height: 128, fade: false });
  expect(noteOverflow(144, box)).toEqual({ height: 128, fade: true });
  expect(noteOverflow(144, noteBox(t, false))).toEqual({ height: 144, fade: false });
  const [rendered, measured] = await Promise.all([rasterNote(box, 2), layoutAgentNote(t)]);
  expect(rendered?.height).toBe(128);
  expect(measured.h).toBe(140);
  expect(readSvg(rendered?.image)).toContain(
    'height:128px;mask-image:linear-gradient(to bottom, black calc(100% - 16px), transparent)',
  );
  expect(readSvg((await rasterNote(noteBox(t, false), 1))?.image)).not.toContain('mask-image:');
});

it('waits for the card glyphs and document fonts before measuring or decoding', async () => {
  let ready!: () => void;
  stubDocument(
    new Promise<void>((resolve) => {
      ready = resolve;
    }),
  );
  const t = note('**字型**');
  const pending = rasterNote(noteBox(t, true), 1);
  expect(load).toHaveBeenCalledWith('12px sans-serif', '字型');
  expect(getBounds).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
  ready();
  expect((await pending)?.height).toBe(48);
  expect(getBounds).toHaveBeenCalledOnce();
  expect(fonts.embed).toHaveBeenCalledWith('sans-serif', '字型');
  expect(decode).toHaveBeenCalledOnce();
});
