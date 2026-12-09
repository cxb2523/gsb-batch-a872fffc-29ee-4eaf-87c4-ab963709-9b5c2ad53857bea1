import { expect, it } from 'vitest';
import {
  assertMessageFits,
  intersection,
  itemToWorld,
  messageByteLimit,
  selectionBytes,
  type RequestOf,
} from '../index.js';

type Body = RequestOf<'createMessage'>['body'];
const makeSelection = (bytes: number): Body['selections'][number] => ({
  kind: 'area',
  world_rect_json: { x: 0, y: 0, w: 1, h: 1 },
  context: { group: { id: 'x', name: '四角🌷\n"' } },
  images: [],
  screenshot: 'data:image/png;base64,' + 'A'.repeat(bytes),
});

it('162: counts escaped JSON and UTF-8, including all metadata, separators, message text and both data URLs', () => {
  const body: Body = {
    client_key: 'a',
    session_id: 's',
    anchor_x: 0,
    anchor_y: -3.14,
    text: '正文🌷\n"',
    selections: [makeSelection(16), makeSelection(16)],
  };
  const jsonLength = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength;
  expect(selectionBytes(body.selections[0])).toBe(jsonLength(body.selections[0]));
  const remaining = messageByteLimit - jsonLength(body);
  const left = Math.floor(remaining / 2);
  body.selections[0].screenshot += 'A'.repeat(left);
  body.selections[1].screenshot += 'A'.repeat(remaining - left);
  expect(() => assertMessageFits(body)).not.toThrow();
  expect(() => assertMessageFits({ ...body, text: body.text + '!' })).toThrow('移除或縮小選區');
  expect(() => assertMessageFits({ ...body, selections: [body.selections[0]] })).not.toThrow();
});

it('163: four ordered corners preserve the full screenshot on partial overlap, unlike a clipped crop box', () => {
  const tile = { x: 0, y: 0, w: 100, h: 60, rotation: 45 };
  const r = { x: -15, y: -5, w: 45, h: 40 };
  const hit = intersection(tile, r)!;
  expect(hit.norm).toBeNull();
  expect(hit.areaCorners.some(({ u, v }) => u < 0 || v < 0)).toBe(true);
  const world = hit.areaCorners.map((p) => itemToWorld(tile, p));
  for (const [i, [x, y]] of [
    [-15, -5],
    [30, -5],
    [30, 35],
    [-15, 35],
  ].entries()) {
    expect(world[i].x).toBeCloseTo(x);
    expect(world[i].y).toBeCloseTo(y);
  }
});
