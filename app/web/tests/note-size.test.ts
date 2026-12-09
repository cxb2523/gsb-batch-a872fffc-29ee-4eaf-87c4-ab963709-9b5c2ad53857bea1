import { expect, it } from 'vitest';
import { item, work } from '../src/api/fixtures';
import { noteBox, noteContentKey, noteLayout } from '../src/canvas/noteLayout';
import { noteOverflow } from '../src/canvas/noteRaster';
import { clampResize, snapCandidates, snapResize } from '../src/canvas/snap';
import type { Tile } from '../src/canvas/geometry';

const note: Tile = {
  ...item(work('備註').id, 'a'),
  kind: 'note',
  current_version: null,
  w: 400,
  h: 300,
  data_json: { text: '**test**' },
};

it('treats old notes as auto-sized, and a width-only note keeps eight scaled lines', () => {
  expect(noteLayout(note, 900)).toMatchObject({ w: 220, h: 140 });
  const wide = { ...note, data_json: { ...note.data_json, note_size: 'width', font_size: 24 } };
  expect(noteLayout(wide, 900)).toMatchObject({ w: 400, h: 268 });
  expect(noteLayout(wide, 56)).toMatchObject({ w: 400, h: 68 });
  expect(noteBox(wide, true)).toMatchObject({ fontSize: 24, lineHeight: 32, width: 356, maxHeight: 256 });
  expect(noteBox(note, false)).toMatchObject({ fontSize: 14, lineHeight: 14 });
});

it.each([true, false])('reflows and fades overflowing fixed cards; keys include size and font (agent=%s)', (agent) => {
  const fixed = { ...note, data_json: { ...note.data_json, note_size: 'fixed' } };
  const box = noteBox(fixed, agent);
  expect(noteLayout(fixed, 20)).toBe(fixed);
  expect(box.width).toBe(agent ? 356 : 376);
  expect(noteOverflow(1000, box)).toEqual({ fade: true, height: 300 - box.y * 2 });
  expect(noteOverflow(20, box)).toEqual({ fade: false, height: 20 });
  const key = (t: Tile) => noteContentKey(noteBox(t, agent));
  expect(
    new Set([
      key(fixed),
      key({ ...fixed, w: 401 }),
      key({ ...fixed, h: 301 }),
      key({ ...fixed, data_json: { ...fixed.data_json, font_size: 24 } }),
    ]).size,
  ).toBe(4);
});

it('clamps a note at the opposite corner and snaps its two dimensions independently', () => {
  const min = { w: 80, h: 32 };
  expect(clampResize({ x: 120, y: 100, w: 75, h: 17, rotation: 0 }, { x: -1, y: -1 }, min)).toEqual({
    x: 115,
    y: 85,
    w: 80,
    h: 32,
    rotation: 0,
  });
  const box = { x: 0, y: 0, w: 82, h: 65, rotation: 0 };
  const candidates = snapCandidates([], 'note', box);
  // 82 -> 80, 65 -> 64. No ratio lock and the 80x32 minimum applies independently.
  const snapped = snapResize(
    box,
    candidates,
    { grid: true, guides: false, spacing: 16, threshold: 6 },
    { x: 1, y: 1 },
    false,
    min,
  );
  expect(snapped.box).toMatchObject({ w: 80, h: 64 });
});
