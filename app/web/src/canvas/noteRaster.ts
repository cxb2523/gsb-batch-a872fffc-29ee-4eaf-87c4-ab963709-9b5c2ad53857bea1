import { token } from '../ui/components';
import type { Tile } from './geometry';
import { renderNoteMarkdown } from './markdown';
import { defaultNoteFont, noteBox, noteContentKey, noteLayout, type NoteBox } from './noteLayout';
import { embedNoteFonts } from './noteFonts';
import css from './noteMarkdown.css?inline';
import './noteMarkdown.css';

export type NoteRaster = { image: HTMLImageElement; height: number };
const XHTML = 'http://www.w3.org/1999/xhtml';
export const noteZoomDelay = 300;

const layoutKey = (note: NoteBox) => JSON.stringify([note.text, note.width, note.agent, note.fontSize]);
const layouts = new Map<string, Promise<Layout>>();
const rasters = new Map<string, Promise<NoteRaster>>();
function cached<V>(map: Map<string, Promise<V>>, key: string, limit: number, make: () => Promise<V>) {
  const existing = map.get(key);
  const result =
    existing ??
    make().catch((error) => {
      if (map.get(key) === result) map.delete(key);
      throw error;
    });
  map.delete(key);
  map.set(key, result);
  if (map.size > limit) map.delete(map.keys().next().value!);
  return result;
}

type Layout = { node: HTMLElement; font: string; text: string; height: number };
function layout(note: NoteBox) {
  return cached(layouts, layoutKey(note), 256, async () => {
    const node = document.createElementNS(XHTML, 'div');
    const font = token('font-family') || 'sans-serif';
    node.className = 'note-markdown';
    node.innerHTML = renderNoteMarkdown(note.text);
    node.style.width = `${note.width}px`;
    node.style.setProperty('--note-font', font);
    node.style.setProperty('--note-ink', token(note.agent ? 'text' : 'text-soft'));
    node.style.setProperty('--note-soft', token('text-soft'));
    node.style.setProperty('--note-border', token('line'));
    node.style.setProperty('--note-size', `${note.fontSize}px`);
    node.style.setProperty('--note-scale', String(note.fontSize / defaultNoteFont(note.agent)));
    node.style.setProperty('--note-line-height', `${note.lineHeight}px`);
    const text = node.textContent ?? '';
    // Request the specific glyph subsets even if this is the only note using them.
    await document.fonts.load(`${note.fontSize}px ${font}`, text).catch(() => {});
    await document.fonts.ready;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed; top:0; left:0; width:0; height:0; overflow:hidden; visibility:hidden;';
    probe.append(node);
    document.body.append(probe);
    try {
      return { node, font, text, height: node.getBoundingClientRect().height };
    } finally {
      probe.remove();
    }
  });
}

export async function layoutAgentNote(t: Tile) {
  if (t.data_json.note_size === 'fixed') return t;
  const { height } = await layout(noteBox(t, true));
  return noteLayout(t, height);
}

export function notePixels(width: number, height: number, density: number) {
  const scale = Math.min(density, 4096 / Math.max(width, height));
  return [Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale))] as const;
}

export function noteOverflow(height: number, { agent, fixed, maxHeight }: NoteBox) {
  return { height: Math.min(height, maxHeight), fade: (agent || fixed) && height > maxHeight };
}

export async function rasterNote(note: NoteBox, density: number): Promise<NoteRaster | undefined> {
  if (!note.text || !note.maxHeight) return;
  const body = await layout(note);
  const { height, fade } = noteOverflow(body.height, note);
  if (!height) return;
  const [px, py] = notePixels(note.width, height, density);
  const key = JSON.stringify([noteContentKey(note), px, py]);
  return cached(rasters, key, 128, async () => {
    const node = body.node.cloneNode(true) as HTMLElement;
    node.style.height = `${height}px`;
    node.style.overflow = 'hidden';
    if (fade) node.style.maskImage = 'linear-gradient(to bottom, black calc(100% - 16px), transparent)';
    const fonts = await embedNoteFonts(body.font, body.text);
    const content = new XMLSerializer().serializeToString(node);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${py}" viewBox="0 0 ${note.width} ${height}" preserveAspectRatio="none"><style><![CDATA[${fonts}${css}]]></style><foreignObject width="100%" height="100%">${content}</foreignObject></svg>`;
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    return { image, height };
  });
}
