import { expect, it } from 'vitest';
import { item, version, work } from '../src/api/fixtures';
import type { Tile } from '../src/canvas/geometry';
import { tileCaption, tileCaptionText } from '../src/canvas/TileContent';

const w = work('標籤測試');
function makeTile(kind: Tile['kind'], name: string, num: number | null): Tile {
  const base = { ...item(w.id, 'a0'), kind, data_json: kind === 'note' ? { text: name } : { name } };
  const v = num ? { ...version(base, 'a'.repeat(64), kind === 'html' ? 'text/html' : 'image/png'), num } : null;
  return { ...base, current_version_id: v?.id ?? null, current_version: v };
}

it('appends version suffix once and avoids duplicate version tags on compare cards', () => {
  expect(tileCaptionText(makeTile('image', 'sunset.png', 1))).toBe('sunset.png  ·  v1');
  expect(tileCaptionText(makeTile('image', 'sunset.png', 2))).toBe('sunset.png  ·  v2');
  expect(tileCaptionText(makeTile('html', '對比 · sunset.png · v1 vs moonlight.png · v1', 1))).toBe(
    '對比 · sunset.png · v1 vs moonlight.png · v1',
  );
  expect(tileCaptionText(makeTile('html', '對比 · 山稜色稿 · v1 vs 山稜色稿 · v2', 1))).toBe(
    '對比 · 山稜色稿 · v1 vs 山稜色稿 · v2',
  );
  expect(tileCaptionText(makeTile('html', '對比 · 山稜色稿 · v2 vs 遠海藍調 · v1', 1))).toBe(
    '對比 · 山稜色稿 · v2 vs 遠海藍調 · v1',
  );
  expect(tileCaptionText(makeTile('html', '對比 · sunset.png · v1 vs moonlight.png · v1', 2))).toBe(
    '對比 · sunset.png · v1 vs moonlight.png · v1  ·  v2',
  );
  expect(tileCaptionText(makeTile('html', '暮色試稿', 1))).toBe('暮色試稿  ·  v1');
  expect(tileCaptionText(makeTile('image', '草稿 · v1', 1))).toBe('草稿 · v1');
  expect(tileCaptionText(makeTile('image', '草稿 · v1', 2))).toBe('草稿 · v1  ·  v2');
  expect(tileCaptionText(makeTile('note', '審稿備註', null))).toBe('審稿備註');
  expect(tileCaption(makeTile('html', '對比 · a.png · v1 vs b.png · v1', 1), 'sans-serif', '#fff').text).toBe(
    '對比 · a.png · v1 vs b.png · v1',
  );
});
