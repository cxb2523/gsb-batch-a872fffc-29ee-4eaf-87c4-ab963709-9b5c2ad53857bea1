import { expect, it } from 'vitest';
import type { Agent, Session, ThreadSummary } from '@sakkan/shared';
import type { Tile } from '../src/canvas/geometry';
import { matchPointer } from '../src/input/match';
import { platformOf } from '../src/input/actions';
import {
  connector,
  splitArea,
  captureSource,
  remainingText,
  captureSize,
  defaultTarget,
  owner,
  panelPosition,
  selectionLabel,
  type Rect,
} from '../src/comments/model';
const screen = { width: 1000, height: 800 },
  r: Rect = { x: 200, y: 100, w: 100, h: 200 };
const tile = {
  ...r,
  id: 'a',
  rotation: 0,
  kind: 'image',
  data_json: { name: '山稜' },
  current_version: { num: 2, width: 400, height: 800 },
} as Tile;
it('slides the endpoint across adjacent edges on the ray between centers with no corner jump', () => {
  const p = { x: 0, y: 0 };
  let previous;
  for (let y = -320; y <= 320; y++) {
    const r = { x: 200, y, w: 300, h: 160 },
      end = connector(p, r);
    expect(end.x * (y + 80) - end.y * 350).toBeCloseTo(0);
    expect(Math.min(Math.abs(end.x - r.x), Math.abs(end.y - y), Math.abs(end.y - y - 160))).toBeLessThan(0.00001);
    if (previous) expect(Math.hypot(end.x - previous.x, end.y - previous.y)).toBeLessThanOrEqual(2);
    previous = end;
  }
});
it('anchors right, then left, then below and clamps the stack to the viewport', () => {
  expect(panelPosition(r, screen, 200)).toEqual({ left: 312, top: 100, width: 300 });
  expect(panelPosition({ ...r, x: 700 }, screen, 200)).toEqual({ left: 388, top: 100, width: 300 });
  expect(panelPosition({ ...r, w: 750 }, screen, 200)).toEqual({ left: 200, top: 312, width: 300 });
  expect(panelPosition({ ...r, y: 790 }, screen, 200).top).toBe(588);
});
it('labels whole tiles, one-image regions and regions crossing multiple tiles or empty space', () => {
  const mark = { kind: 'area' as const, world_rect_json: r };
  expect(selectionLabel(1, 'element', tile)).toBe('#1 山稜 v2');
  expect(selectionLabel(2, 'area', owner(mark, [tile]))).toBe('#2 山稜 v2 的區域');
  for (const tiles of [[], [tile, { ...tile, x: 230 }], [{ ...tile, x: 210 }]])
    expect(selectionLabel(2, 'area', owner(mark, tiles))).toBe('#2 畫布的區域');
  expect(selectionLabel(1, 'element', { ...tile, data_json: { name: '一二三四五六七八九十🎨' } })).toBe(
    '#1 一二三四五六七八九十… v2',
  );
});
it('caps capture at native size or 2048 independent of zoom', () => {
  expect(captureSize(r, [tile])).toEqual({ width: 400, height: 800 });
  expect(captureSize({ ...r, w: 1000, h: 750 }, [tile])).toEqual({ width: 2048, height: 1536 });
  expect(captureSize({ ...r, w: 4, h: 8 }, [])).toEqual({ width: 4, height: 8 });
});
it('selects previous conversation, then latest session of the first agent, then the first agent alone', () => {
  const agents = [{ id: 'a' }, { id: 'b' }] as Agent[],
    sessions = [
      { id: '1', agent_id: 'a', updated_at: '01' },
      { id: '2', agent_id: 'a', updated_at: '03' },
      { id: '3', agent_id: 'b', updated_at: '04' },
    ] as Session[],
    threads = [{ session_id: '3' }] as ThreadSummary[];
  expect(defaultTarget(agents, sessions, threads).sessionId).toBe('3');
  expect(defaultTarget(agents, sessions, threads, '1').sessionId).toBe('3');
  expect(defaultTarget(agents, sessions, []).sessionId).toBe('2');
  expect(defaultTarget(agents, [], [])).toEqual({ agentId: 'a', sessionId: null });
  expect(defaultTarget([], [], [])).toEqual({ agentId: null, sessionId: null });
});
it('uses the smallest sufficient source for each tile in a capture', () => {
  expect(captureSource(tile, 0.5, 0.5)).toBe(320);
  expect(captureSource(tile, 4, 4)).toBe(1600);
  expect(captureSource(tile, 10, 10)).toBe(1600);
  expect(
    captureSource({ ...tile, current_version: { ...tile.current_version!, width: 3000, height: 6000 } }, 10, 10),
  ).toBe('original');
});
it('an empty corner of a rotated image does not steal a region', () => {
  const other = { ...tile, x: 0, y: 0, w: 100, h: 100, rotation: 45 },
    small = { ...tile, x: 55, y: 5, w: 10, h: 10 };
  expect(owner({ kind: 'area', world_rect_json: small }, [small, other])).toBe(small);
});
it('splits by rotated outline, orders whole and partial images, discards empty space', () => {
  const first = { ...tile, x: 10, y: 10, w: 40, h: 40 },
    second = { ...first, id: 'b', x: 60 },
    rotated = { ...first, id: 'c', x: 500, y: 100, rotation: 45 };
  expect(splitArea({ x: 0, y: 0, w: 80, h: 55 }, [second, rotated, first])).toEqual([
    { kind: 'element', item_id: 'a', world_rect_json: { x: 10, y: 10, w: 40, h: 40 } },
    { kind: 'area', item_id: 'b', world_rect_json: { x: 60, y: 10, w: 20, h: 40 } },
  ]);
  const blank = { x: 520, y: 101, w: 4, h: 5 };
  expect(splitArea(blank, [rotated])).toEqual([{ kind: 'area', world_rect_json: blank }]);
  const touching = splitArea({ x: 515, y: 101, w: 10, h: 30 }, [rotated])[0];
  expect(touching.item_id).toBe('c');
  expect(touching.world_rect_json.y).toBeCloseTo(115);
});
it('preserves appended or replacement reply text', () => {
  expect(remainingText('送出新字', '送出')).toBe('新字');
  expect(remainingText('取代', '送出')).toBe('取代');
});
it('history labels use the stored title and version without a live tile', () =>
  expect(selectionLabel(1, 'element', '山稜', 3)).toBe('#1 山稜 v3'));
it('chooses the latest user message even if a different agent replied later', () => {
  const sessions = [
    { id: 'a', updated_at: '09' },
    { id: 'b', updated_at: '03' },
  ] as Session[];
  const threads = [
    { session_id: 'a', last_user_message_at: '01' },
    { session_id: 'b', last_user_message_at: '03' },
  ] as ThreadSummary[];
  expect(defaultTarget([], sessions, threads, 'a').sessionId).toBe('b');
});
it.each(['MacIntel', 'Linux', 'Win32'])('uses platform modifiers for additive selection on %s', (platform) => {
  const options = { platform: platformOf(platform) },
    mac = platform === 'MacIntel';
  const plain = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  const match = (e: Partial<typeof plain> & { button: number }) =>
    matchPointer({ ...plain, ...e }, 'blank', 'click', options);
  expect(match({ button: 2, ctrlKey: !mac, metaKey: mac }) === 'addComment').toBe(true);
  expect(match({ button: 2, ctrlKey: mac, metaKey: !mac }) === 'addComment').toBe(false);
  expect(match({ button: 0, ctrlKey: true }) === 'comment').toBe(mac);
  expect(match({ button: 2, ctrlKey: false }) === 'comment').toBe(true);
});
