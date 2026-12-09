import { Children, Fragment, createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { intersection, itemToWorld, messageByteLimit, type Selection } from '@sakkan/shared';
import { captureSelections } from '../src/comments/capture';
import { SelectionMark } from '../src/comments/SelectionMark';
import { type Tile } from '../src/canvas/geometry';
import { type Drawing } from '../src/canvas/pen/drawing';
import { item, work } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';
import { api } from '../src/api/client';
import { useSpace } from '../src/api/workspace';
import { beginDraft, editDraft, resetComments, useComments } from '../src/comments/state';
import { sendDraft } from '../src/comments/sendDraft';

vi.mock('../src/api/client', () => ({ api: vi.fn(), asset: vi.fn() }));

vi.mock('react-konva', () => ({ Stage: 'Stage', Image: 'Image', Shape: 'Shape', Layer: 'Layer', Group: 'Group' }));
vi.mock('../src/canvas/TileNode', () => ({ TileNode: 'TileNode' }));
vi.mock('../src/canvas/AgentNote', () => ({ NoteLinks: 'NoteLinks' }));
vi.mock('../src/canvas/media/MediaPicture', () => ({ mediaFrame: async () => undefined }));
vi.mock('../src/canvas/noteRaster', () => ({
  layoutAgentNote: async (t: Tile) => t,
  rasterNote: async () => undefined,
}));
const surfaces = vi.hoisted(() => ({ render: vi.fn(), unmount: vi.fn(), drawImage: vi.fn(), toDataURL: vi.fn() }));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: surfaces.render, unmount: surfaces.unmount }) }));
const png = 'data:image/png;base64,QQ==';
function drawing(tiles: Tile[]): Drawing {
  return { tiles, agents: [], groups: [], strokes: new Map(), badges: new Map(), stacks: new Map() };
}
function image(id: string, x: number): Tile {
  return {
    ...item('work', id),
    id,
    kind: 'image',
    x,
    y: 0,
    w: 20,
    h: 20,
    rotation: 0,
    current_version_id: 'v' + id,
    current_version: { width: 20, height: 20 } as Tile['current_version'],
  };
}
beforeEach(() => {
  surfaces.render.mockReset();
  surfaces.drawImage.mockReset();
  surfaces.unmount.mockClear();
  surfaces.toDataURL.mockReset().mockReturnValue(png);
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage: surfaces.drawImage }), toDataURL: surfaces.toDataURL }),
  });
  // Inspect the actual children given to the offscreen Konva stage. Tag its native canvas with
  // that draw pass, so we can observe which layers were composited into the output canvas.
  surfaces.render.mockImplementation((stage) => {
    const content = stage.props.children.props.children.props.children;
    const nodes = (children: ReactNode): string[] =>
      (Children.toArray(children) as ReactElement<{ children: ReactNode }>[]).flatMap((node) =>
        node.type === Fragment ? nodes(node.props.children) : node.type === 'Image' ? [] : [String(node.type)],
      );
    const name = nodes(content).join(',');
    stage.props.ref.current = { getLayers: () => [{ draw: () => {}, getNativeCanvasElement: () => name }] };
  });
});
afterEach(() => vi.unstubAllGlobals());

it('165: a links-only capture composites NoteLinks once with both endpoints, before encoding the PNG', async () => {
  const base = image('base', 0);
  const note = {
    ...image('note', 100),
    kind: 'note' as const,
    data_json: { target_item_id: base.id },
    owner: 'agent:agent' as const,
    current_version_id: null,
    current_version: null,
  };
  const scene = drawing([base, note]);
  scene.agents = [{ id: 'agent', kind: 'pi' } as Drawing['agents'][number]];
  const [s] = await captureSelections('work', [{ kind: 'area', world_rect_json: { x: 40, y: 5, w: 5, h: 10 } }], scene);
  expect(surfaces.drawImage.mock.calls.map((c) => c[0])).toEqual(['NoteLinks']);
  expect(surfaces.render.mock.calls[0][0].props.children.props.children.props.children[1].props.tiles).toEqual([
    base,
    note,
  ]);
  expect(surfaces.drawImage.mock.invocationCallOrder[0]).toBeLessThan(surfaces.toDataURL.mock.invocationCallOrder[0]);
  expect(s).toMatchObject({ screenshot: png, images: [], context: { capture: [] } });
});

it('066/165/219: emits the geometry used to draw all overlaps, including neighbours of a split bound area', async () => {
  const tiles = Array.from({ length: 6 }, (_, i) => image(String(i), 1));
  const [s] = await captureSelections(
    'work',
    [{ kind: 'area', item_id: tiles[0].id, world_rect_json: { x: 4, y: 4, w: 5, h: 5 } }],
    drawing([...tiles, image('outside', 200)]),
  );
  expect(s.context?.capture?.map((t) => [t.item_id, t.version_id, t.x, t.y, t.w, t.h, t.rotation])).toEqual(
    tiles.map((t) => [t.id, t.current_version_id, t.x, t.y, t.w, t.h, t.rotation]),
  );
  expect(s.images).toEqual([{ item_id: tiles[0].id, version_id: tiles[0].current_version_id }]);
  expect(surfaces.drawImage.mock.calls.map((c) => c[0])).toEqual([
    'NoteLinks',
    'TileNode,TileNode,TileNode,TileNode',
    'TileNode,TileNode',
  ]);
});

it('162: stops at the first over-budget screenshot before rendering the next mark', async () => {
  const mark = { kind: 'area' as const, world_rect_json: { x: 0, y: 0, w: 1, h: 1 } };
  surfaces.toDataURL.mockReturnValue('data:image/png;base64,' + 'A'.repeat(messageByteLimit / 2));
  await expect(captureSelections('work', [mark, mark, mark], drawing([]))).rejects.toThrow('移除或縮小選區');
  expect(surfaces.toDataURL).toHaveBeenCalledTimes(2);
  expect(surfaces.unmount).toHaveBeenCalledTimes(2);
});

it('162: an oversize capture leaves the same editable draft and never posts or records it as pending', async () => {
  resetComments();
  const scene: Scene = {
    work: work('測試'),
    items: [],
    agents: [],
    sessions: [],
    threads: [],
    permissions: [],
    layers: [],
    seq: 0,
  };
  useSpace.setState({ scene });
  const first = { kind: 'area' as const, world_rect_json: { x: 0, y: 0, w: 1, h: 1 } },
    second = { ...first, world_rect_json: { ...first.world_rect_json, x: 1 } };
  beginDraft(scene, { x: 0, y: 0 }, [first, second], false);
  editDraft({ text: '保留原文🌷', target: { agentId: 'agent', sessionId: 'session' } });
  const before = useComments.getState().draft!;
  surfaces.toDataURL.mockReturnValue('data:image/png;base64,' + 'A'.repeat(messageByteLimit / 2));
  await expect(sendDraft(before.marks, drawing([]))).rejects.toThrow('移除或縮小選區');
  expect(vi.mocked(api)).not.toHaveBeenCalled();
  expect(useComments.getState().sending).toBe(false);
  expect(useComments.getState().draft).toEqual(before);
  editDraft({ marks: [first], text: '已調整' });
  surfaces.toDataURL.mockReturnValue(png);
  await sendDraft([first], drawing([]));
  expect(vi.mocked(api)).toHaveBeenCalledWith(
    'createMessage',
    expect.objectContaining({
      body: expect.objectContaining({ text: '已調整', selections: [expect.objectContaining({ screenshot: png })] }),
    }),
  );
});

it('163: the history frame uses the four exact screenshot corners after a 45° capture and nonuniform resize', () => {
  const tile = { ...image('base', 0), w: 120, h: 100, rotation: 45 };
  const r = { x: -4, y: 38, w: 12, h: 8 },
    hit = intersection(tile, r)!;
  const view = { x: 7, y: -13, scale: 2 };
  const s = {
    kind: 'area',
    norm_rect_json: hit.clipped,
    world_rect_json: r,
    context_json: { area_corners: hit.areaCorners },
  } as Selection;
  for (const pos of [tile, { ...tile, x: 155, y: -200, w: 70, h: 125, rotation: 82 }]) {
    const html = renderToStaticMarkup(createElement(SelectionMark, { n: 1, selection: s, tile: pos, view }));
    const numbers = html
      .match(/points="([^"]+)"/)![1]
      .split(' ')
      .map((p) => p.split(',').map(Number));
    const [, left, top] = html.match(/left:([^;]+)px;top:([^;]+)px/)!;
    const expected = hit.areaCorners.map((p) => itemToWorld(pos, p));
    for (const [i, p] of numbers.entries()) {
      expect(+left + p[0]).toBeCloseTo(expected[i].x * 2 + 7);
      expect(+top + p[1]).toBeCloseTo(expected[i].y * 2 - 13);
    }
    if (pos === tile) {
      expect(numbers[1][0]).toBeCloseTo(2 * r.w);
      expect(numbers[1][1]).toBeCloseTo(0);
      expect(numbers[2][1]).toBeCloseTo(2 * r.h);
      expect(numbers[3][0]).toBeCloseTo(0);
    }
  }
});

it('164: archived strokes show their saved ink bounds; whole cards still use the archived transform', () => {
  const s = {
    kind: 'element',
    world_rect_json: { x: 53, y: 14, w: 8, h: 6 },
    context_json: { stroke: true },
  } as Selection;
  const archived = { x: 0, y: 0, w: 200, h: 150, rotation: 0 };
  const render = (selection: Selection) =>
    renderToStaticMarkup(createElement(SelectionMark, { selection, n: 1, archived, view: { x: 0, y: 0, scale: 1 } }));
  expect(render(s)).toContain('left:53px;top:14px;width:8px;height:6px');
  expect(render({ ...s, context_json: null })).toContain('left:0;top:0;width:200px;height:150px');
});
