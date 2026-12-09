import { expect, it } from 'vitest';
import { layerPosition } from '../src/canvas/layerPosition';
import { versionLayers } from '../src/canvas/layerAssets';
import { visibleLayers, type ImageLayer } from '@sakkan/shared';
const panel = { width: 260, height: 242 },
  viewport = { width: 1280, height: 800 };
it('panel anchors beside the selection and flips at the viewport edge', () => {
  expect(layerPosition({ x: 200, y: 150 }, viewport, panel, [])).toEqual({ x: 212, y: 162 });
  expect(layerPosition({ x: 1260, y: 790 }, viewport, panel, [])).toEqual({ x: 988, y: 536 });
});
it('panel avoids both comment and editor rectangles', () => {
  const blocks = [
    { left: 210, top: 160, right: 510, bottom: 260 },
    { left: 210, top: 270, right: 510, bottom: 420 },
  ] as DOMRect[];
  const { x, y } = layerPosition({ x: 200, y: 150 }, viewport, panel, blocks);
  for (const r of blocks)
    expect(x + panel.width <= r.left || y + panel.height <= r.top || x >= r.right || y >= r.bottom).toBe(true);
});
it('drawing orders active version layers, ignores hidden and archived layers and keeps the old stack on switch', () => {
  const layer = (id: string, version: string, z: string, visible = true) =>
    ({ id, base_version_id: version, z, archived_at: null, visible, opacity: 1 }) as ImageLayer;
  const rows = [
    layer('top', 'v1', 'c'),
    layer('old', 'v2', 'a'),
    layer('hidden', 'v1', 'a', false),
    layer('bottom', 'v1', 'b'),
    { ...layer('deleted', 'v1', 'd'), archived_at: 'yesterday' },
  ];
  const stack = (v: string) => visibleLayers(versionLayers(rows, v)).map((l) => l.id);
  expect(stack('v1')).toEqual(['bottom', 'top']);
  expect(stack('v2')).toEqual(['old']);
  expect(stack('v1')).toEqual(['bottom', 'top']);
});
