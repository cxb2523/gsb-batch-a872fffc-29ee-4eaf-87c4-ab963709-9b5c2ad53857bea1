import { expect, test } from 'vitest';
import * as geometry from '../selection-geometry.js';

const tile = { x: 100, y: -40, w: 80, h: 50, rotation: 90 };

test('worldToItem and itemToWorld round-trip rotated coordinates outside the item', () => {
  const norm = { u: 1.5, v: -0.5 };
  const point = geometry.itemToWorld(tile, norm);
  expect(point.x).toBeCloseTo(125);
  expect(point.y).toBeCloseTo(80);
  const local = geometry.worldToItem(tile, point)!;
  expect(local.u).toBeCloseTo(norm.u);
  expect(local.v).toBeCloseTo(norm.v);
  expect(geometry.itemToWorld(tile, geometry.worldToItem(tile, { x: 112, y: 22 })!)).toEqual({ x: 112, y: 22 });
});

test('intersection retains the rotated bounds, contained region and clipped region', () => {
  const area = { x: 60, y: -30, w: 20, h: 20 };
  const hit = geometry.intersection(tile, area)!;
  expect(hit.world).toEqual(area);
  expect(hit.whole).toBe(false);
  expect(hit.outer.x).toBeCloseTo(50);
  expect(hit.outer.h).toBeCloseTo(80);
  expect(hit.norm?.x).toBeCloseTo(0.125);
  expect(hit.norm?.y).toBeCloseTo(0.4);
  expect(hit.norm?.w).toBeCloseTo(0.25);
  expect(hit.norm?.h).toBeCloseTo(0.4);
  expect(hit.clipped).toEqual(hit.norm);
  const clipped = geometry.intersection(tile, { ...area, x: 40 })!;
  expect(clipped.norm).toBeNull();
  expect(clipped.world).toEqual({ ...area, x: 50, w: 10 });
  expect(clipped.clipped.y).toBeCloseTo(0.8);
  expect(clipped.clipped.h).toBeCloseTo(0.2);
});
