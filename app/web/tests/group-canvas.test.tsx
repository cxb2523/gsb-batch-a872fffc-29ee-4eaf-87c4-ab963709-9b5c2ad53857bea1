import { bounds } from '@sakkan/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { item, uid, work } from '../src/api/fixtures';
import { select, selectMany, toggleSelected, useSpace } from '../src/api/workspace';
import { CanvasGroupFrames, GroupNames, SelectionToolbar, toolbarPosition } from '../src/canvas/CanvasGroups';
import { blendOf, noPreview, overlapIndex, overlapProjection, visibleOverlapLayers } from '../src/canvas/overlapLayers';
import { compStates, groupOf, layerTree } from '../src/canvas/overlapTree';
import { selectedIds } from '../src/api/workspace';
import { enclosedItems } from '../src/canvas/groupGeometry';
import { initialView, type Scene, type Tile } from '../src/canvas/geometry';
import { selectionMedia } from '../src/canvas/media/frames';
import { arrangeDrawing } from '../src/canvas/pen/drawing';
import { groupMarks, markTags } from '../src/comments/groupMarks';
import { actions, type Platform } from '../src/input/actions';
import { bindingHint, matchKey, matchPointer } from '../src/input/match';
import { resolveBindings } from '../src/input/store';

vi.mock('react-konva', () => ({
  Layer: 'konva-layer',
  Rect: ({ listening, cornerRadius, strokeWidth, ...box }: Record<string, unknown>) => (
    <i
      data-listening={String(listening)}
      data-radius={String(cornerRadius)}
      data-stroke-width={String(strokeWidth)}
      {...box}
    />
  ),
}));
const w = work('分組畫布');
const tile = (settings: Partial<Tile> = {}): Tile => ({ ...item(w.id, 'a0'), current_version: null, ...settings });
const scene = (items: Tile[]): Scene => ({
  work: w,
  items,
  agents: [],
  sessions: [],
  threads: [],
  permissions: [],
  layers: [],
  seq: 0,
});
afterEach(() => {
  select(null);
  useSpace.setState({ scene: null });
  vi.unstubAllGlobals();
});

it('encloses only whole rotated objects, then toggles items in and out of selection', () => {
  const a = tile({ x: 60, y: 40, w: 30, h: 20, rotation: 90 });
  const b = tile({ x: 10, y: 20, w: 10, h: 60 });
  const c = tile({ x: 1, y: 5, w: 10, h: 10 });
  const hidden = tile({ ...c, id: uid(), hidden: true });
  const items = [a, b, c, hidden];
  useSpace.setState({ scene: scene(items) });
  const drawn = arrangeDrawing(items, true);
  const area = { x: 0, y: 0, w: 61, h: 72 };
  selectMany(enclosedItems(area, drawn.tiles, items));
  expect(useSpace.getState().multi).toEqual([a.id, c.id]);
  toggleSelected(b.id, area);
  expect(useSpace.getState().multi).toEqual([a.id, c.id, b.id]);
  toggleSelected(c.id, area);
  toggleSelected(b.id, area);
  expect(useSpace.getState()).toMatchObject({ multi: [], selected: a.id });
  toggleSelected(a.id, area);
  expect(useSpace.getState().selected).toBeNull();
});

it('resolves MCP blend spellings and sparse comp fields without resurrecting hidden clip chains', () => {
  const parent = tile({ kind: 'group', hidden: true }),
    folder = { id: 'f', blend_mode: 'hard light' };
  const base = tile({
      parent_id: parent.id,
      data_json: { layer_group: folder, blend_mode: 'hard light', opacity: 0.5 },
    }),
    clip = tile({ data_json: { layer_group: folder, clipping: true, blend_mode: 'soft-light' } });
  const layers = [base, clip],
    all = [parent, ...layers],
    index = new Map(all.map((t) => [t.id, t]));
  expect(visibleOverlapLayers(layers, index).size).toBe(0);
  expect(blendOf(base)).toBe('hard-light');
  expect(groupOf(base)?.blend_mode).toBe('hard-light');
  const states = compStates(layers, layerTree(layers).folders, {
    id: 'c',
    name: 'c',
    overrides: { [clip.id]: { opacity: 0.4 } },
  });
  expect(states[base.id]).toMatchObject({ opacity: 0.5, blend_mode: 'hard-light' });
  expect(states[clip.id]).toMatchObject({ opacity: 0.4, clipping: true, blend_mode: 'soft-light' });
  // The compositor must not paint a child of a hidden canvas group into a sibling's offscreen buffer.
  const projected = overlapProjection(scene(all), overlapIndex(all), undefined, noPreview);
  expect(projected.items.find((t) => t.id === base.id)?.hidden).toBe(true);
  select(base.id);
  const epoch = useSpace.getState().selectionEpoch;
  select(base.id);
  expect(selectedIds()).toEqual([base.id]);
  expect(useSpace.getState().selectionEpoch).toBeGreaterThan(epoch);
});

it('flips a clipped toolbar below the selection and clamps both sides', () => {
  const size = { width: 400, height: 250 };
  expect(toolbarPosition({ x: -15, y: 3, w: 50, h: 55 }, 160, 34, size)).toEqual({ left: 8, top: 66 });
  expect(toolbarPosition({ x: 396, y: 100, w: 25, h: 55 }, 160, 34, size)).toEqual({ left: 232, top: 58 });
});

it('renders the toolbar only for multiple items and shows the current group shortcut', () => {
  const a = tile(),
    b = tile({ x: 340 });
  const render = (items: Tile[]) =>
    renderToStaticMarkup(<SelectionToolbar items={items} scene={scene(items)} view={initialView} />);
  expect(render([])).toBe('');
  expect(render([a])).toBe('');
  expect(render([a, b])).toContain('role="toolbar"');
  expect(render([a, b])).toContain('已選 2 個');
  expect(render([a, b])).toContain('分組（Ctrl+G）');
  expect(render([a, b])).toContain('aria-label="刪除"');
});

it.each<Platform>(['other', 'mac'])('registers and matches all five object operations on %s', (platform) => {
  const options = { bindings: resolveBindings(undefined, platform), platform };
  const mods = { button: 0, shiftKey: true, ctrlKey: false, metaKey: false, altKey: false };
  expect(matchPointer(mods, 'blank', 'drag', options)).toBe('marquee');
  expect(matchPointer(mods, 'item', 'drag', options)).toBeNull();
  expect(matchPointer(mods, 'item', 'click', options)).toBe('toggleSelection');
  expect(matchPointer(mods, 'blank', 'click', options)).toBeNull();
  const key = { ...mods, code: 'KeyG', ctrlKey: platform === 'other', metaKey: platform === 'mac' };
  expect(matchKey({ ...key, shiftKey: false }, options)).toBe('createGroup');
  expect(matchKey(key, options)).toBe('ungroup');
  expect(bindingHint('arrangeGroup', options.bindings, platform)).toBe('');
  for (const action of ['marquee', 'toggleSelection', 'createGroup', 'ungroup', 'arrangeGroup'] as const)
    expect(actions[action].group).toBe('物件');
});

function nested() {
  const outer = tile({ kind: 'group', w: 400, h: 350, data_json: { name: '山海草案' }, owner: `agent:${uid()}` });
  const inner = tile({ kind: 'group', parent_id: outer.id, w: 310, h: 230, data_json: { name: '配色研究' } });
  const a = tile({ x: 150, y: 22, parent_id: outer.id });
  const b = tile({ x: 50, y: 98, parent_id: inner.id });
  const c = tile({ x: 200, y: 22, rotation: 90, parent_id: inner.id });
  const hidden = tile({ parent_id: outer.id, hidden: true });
  const hiddenGroup = tile({ kind: 'group', parent_id: outer.id, hidden: true });
  const hiddenByAncestor = tile({ x: 3, y: 2, parent_id: hiddenGroup.id });
  return { outer, inner, a, b, c, rows: [outer, inner, b, c, a, hidden, hiddenGroup, hiddenByAncestor] };
}

it('draws agent and nested group frames independently and leaves the frame chrome in screen pixels', () => {
  const { outer, inner, rows } = nested();
  const current = scene(rows),
    view = { x: 0, y: 0, scale: 0.5 },
    ids = new Set([outer.id]);
  const { groups } = arrangeDrawing(rows, true);
  expect(groups.map((g) => g.id)).toEqual([outer.id, inner.id]);
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '#7fb2ff' }));
  const markup = renderToStaticMarkup(<CanvasGroupFrames groups={groups} view={view} ids={ids} target={inner.id} />);
  expect(markup.match(/data-radius="12"/g)).toHaveLength(2);
  expect(markup).toContain('width="200"');
  expect(markup).toContain('data-stroke-width="1.5"');
  expect(markup).toContain('data-stroke-width="1"');
  expect(markup.match(/stroke="#7fb2ff"/g)).toHaveLength(2);
  const names = renderToStaticMarkup(
    <GroupNames
      groups={groups}
      view={view}
      ids={ids}
      scene={current}
      size={{ width: 800, height: 600 }}
      movement={{} as never}
      closeMedia={() => {}}
    />,
  );
  expect(names).toContain('山海草案');
  expect(names).toContain('配色研究');
  expect(names).toContain('<small>· 4</small>');
  expect(names).toContain('aria-label="排整齊"');
  expect(names).toContain('aria-label="解散"');
});

it('flattens and orders whole group marks by upper-left bounds, skips hidden subtrees, and combines group and media context', () => {
  const { outer, a, b, c, rows } = nested();
  const marks = groupMarks(outer, rows);
  expect(marks.map((m) => m.item_id)).toEqual([c.id, a.id, b.id]);
  expect(marks.every((m) => m.kind === 'element')).toBe(true);
  expect(marks[0].world_rect_json).toEqual(bounds(c));
  expect(markTags(marks).map((t) => t.label)).toEqual(['#1–#3 山海草案']);
  expect(markTags(marks.slice(0, 1))[0].label).toBe('#1 山海草案');
  expect(selectionMedia([], new Map([[c.id, { context: { frame: 5 } }]]), marks[0]).context).toEqual({
    frame: 5,
    group: { id: outer.id, name: '山海草案' },
  });
});
