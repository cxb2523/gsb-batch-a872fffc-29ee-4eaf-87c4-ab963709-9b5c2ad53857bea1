import { noteLimits } from '@sakkan/shared';
import type { Tile } from './geometry';

export const agentNoteWidth = 220;
export const defaultNoteFont = (agent: boolean) => (agent ? 12 : 14);
export function noteFontSize(t: Tile, agent: boolean) {
  const n = t.data_json.font_size;
  return typeof n === 'number' && Number.isInteger(n) && n >= noteLimits.minFont && n <= noteLimits.maxFont
    ? n
    : defaultNoteFont(agent);
}

export function noteBox(t: Tile, agent: boolean) {
  const x = agent ? 34 : 12;
  const y = agent ? 6 : 12;
  const fixed = t.data_json.note_size === 'fixed';
  const autoHeight = agent && !fixed;
  const w = agent && !fixed && t.data_json.note_size !== 'width' ? Math.min(agentNoteWidth, t.w) : t.w;
  const fontSize = noteFontSize(t, agent);
  const lineHeight = agent ? (fontSize * 16) / 12 : fontSize;
  return {
    x,
    y,
    width: Math.max(1, w - x - (agent ? 10 : 12)),
    text: String(t.data_json.text ?? (agent ? '' : '備註')),
    maxHeight: autoHeight ? lineHeight * 8 : Math.max(0, t.h - 2 * y),
    agent,
    fixed,
    fontSize,
    lineHeight,
  };
}
export type NoteBox = ReturnType<typeof noteBox>;
export const noteContentKey = (note: NoteBox) =>
  JSON.stringify([note.text, note.width, note.agent, note.maxHeight, note.fontSize, note.fixed]);
export type NoteMeasure = (id: string, key: string, height: number) => void;
export type NoteMeasurements = ReadonlyMap<string, { key: string; height: number }>;

export function noteLayout(t: Tile, measuredHeight?: number): Tile {
  if (t.data_json.note_size === 'fixed') return t;
  const { y, lineHeight, maxHeight } = noteBox(t, true);
  return {
    ...t,
    w: t.data_json.note_size === 'width' ? t.w : Math.min(t.w, agentNoteWidth),
    h: 2 * y + Math.max(lineHeight, Math.min(maxHeight, measuredHeight ?? maxHeight)),
  };
}
