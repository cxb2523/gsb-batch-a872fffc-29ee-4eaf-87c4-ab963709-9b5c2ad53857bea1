import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { psdMime } from '@sakkan/shared';
import { item, work } from '../src/api/fixtures';
import type { Scene, Tile } from '../src/canvas/geometry';
import { layerPosition, topHudMargin } from '../src/canvas/layerPosition';
import {
  intervenesInMerge,
  noPreview,
  overlapIndex,
  overlapProjection,
  visibleOverlapLayers,
  type RenderTile,
} from '../src/canvas/overlapLayers';
import { layerTree } from '../src/canvas/overlapTree';
import { ExternalPrompt } from '../src/comments/ExternalPrompt';

const w = work('修正驗證');
const tile = (settings: Partial<Tile> = {}): Tile => ({
  ...item(w.id, 'a0'),
  current_version: null,
  ...settings,
});
const makeScene = (items: Tile[]): Scene => ({
  work: w,
  items,
  agents: [],
  sessions: [],
  threads: [],
  permissions: [],
  layers: [],
  seq: 0,
});
const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
const overlapArea = (a: { x: number; y: number; w: number; h: number }, b: DOMRect) =>
  Math.max(0, Math.min(a.x + a.w, b.right) - Math.max(a.x, b.left)) *
  Math.max(0, Math.min(a.y + a.h, b.bottom) - Math.max(a.y, b.top));

describe('layerPosition panel avoidance and top HUD safe margin', () => {
  it('repositions or flips OverlapLayerPanel away from .editor when .editor sits on the right side', () => {
    const viewport = { width: 1280, height: 800 };
    const panel = { width: 288, height: 350 };
    const artwork = rect(460, 173, 353, 441);
    const editor = rect(821, 184, 300, 188);
    const pos = layerPosition({ x: artwork.right + 2, y: artwork.top - 12 }, viewport, panel, [editor], {
      edge: 8,
      topEdge: 60,
      softAvoid: [artwork],
    });
    const placed = { x: pos.x, y: pos.y, w: panel.width, h: panel.height };
    expect(overlapArea(placed, editor)).toBe(0);
    expect(overlapArea(placed, artwork)).toBe(0);
    expect(pos.y).toBeGreaterThanOrEqual(60);

    // When .editor leaves no vertical room on the right either, the panel flips cleanly to the left of the artwork.
    const lowEditor = rect(821, 320, 300, 220);
    const flipped = layerPosition({ x: artwork.right + 2, y: artwork.top - 12 }, viewport, panel, [lowEditor], {
      edge: 8,
      topEdge: 60,
      softAvoid: [artwork],
    });
    const flippedBox = { x: flipped.x, y: flipped.y, w: panel.width, h: panel.height };
    expect(overlapArea(flippedBox, lowEditor)).toBe(0);
    expect(overlapArea(flippedBox, artwork)).toBe(0);
    expect(flipped.x + panel.width).toBeLessThanOrEqual(artwork.left);
    expect(flipped.y).toBeGreaterThanOrEqual(60);
  });

  it('keeps floating layer panels below the top HUD safe margin and clear of the swatch tray at 200% zoom', () => {
    const viewport = { width: 1280, height: 800 };
    const panel = { width: 288, height: 420 };
    // Giant 200%-zoomed artwork filling almost the whole viewport
    const artwork = rect(140, -60, 960, 980);
    const hud = rect(890, 12, 378, 34);
    const swatchTray = rect(1053, 58, 215, 200);
    const editor = rect(12, 580, 300, 200);
    const topEdge = topHudMargin(1, 8);
    expect(topEdge).toBeGreaterThanOrEqual(60);

    const pos = layerPosition(
      { x: artwork.right + 2, y: Math.max(topEdge - 12, artwork.top - 12) },
      viewport,
      panel,
      [hud, swatchTray, editor],
      { edge: 8, topEdge, softAvoid: [artwork] },
    );
    const placed = { x: pos.x, y: pos.y, w: panel.width, h: panel.height };
    expect(pos.y).toBeGreaterThanOrEqual(60);
    expect(pos.y + panel.height).toBeLessThanOrEqual(viewport.height - 8);
    expect(overlapArea(placed, hud)).toBe(0);
    expect(overlapArea(placed, swatchTray)).toBe(0);
    expect(overlapArea(placed, editor)).toBe(0);
  });
});

describe('clipping mask above pass-through / radio folder', () => {
  const radioFolder = { id: 'fg-1', name: '群組 1', radio: true, blend_mode: 'pass through' as const, opacity: 1 };

  it('binds a top clipped layer to a pass-through radio folder and emits a PaintStack with folder clips', () => {
    const sunset = tile({
      id: 'sunset',
      z: 'a0',
      x: 100,
      y: 100,
      w: 200,
      h: 250,
      hidden: true,
      data_json: { layer_group: radioFolder },
    });
    const moonlight = tile({
      id: 'moonlight',
      z: 'a1',
      x: 100,
      y: 100,
      w: 200,
      h: 250,
      hidden: false,
      data_json: { layer_group: radioFolder },
    });
    const aura = tile({
      id: 'aura',
      z: 'a2',
      x: 100,
      y: 100,
      w: 200,
      h: 250,
      hidden: false,
      data_json: { clipping: true, blend_mode: 'screen', opacity: 0.8 },
    });
    const items = [sunset, moonlight, aura];
    const tree = layerTree(items);
    const folder = tree.folders[0];
    expect(folder).toBeDefined();
    expect(tree.lower.get(aura.id)).toBe(folder);
    expect(tree.clips.get(folder.key)?.map((t) => t.id)).toEqual([aura.id]);

    const byId = new Map(items.map((t) => [t.id, t]));
    expect([...visibleOverlapLayers(items, byId)]).toEqual([moonlight.id, aura.id]);

    const idx = overlapIndex(items);
    const cluster = idx.byId.get(moonlight.id)!;
    const projected = overlapProjection(makeScene(items), idx, cluster, noPreview);
    const pMoon = projected.items.find((t) => t.id === moonlight.id) as RenderTile;
    const pAura = projected.items.find((t) => t.id === aura.id) as RenderTile;

    expect(pAura.hidden).toBe(false);
    expect(pAura.stackOnlyHit).toBe(true);
    expect(pMoon.stackOnlyHit).toBe(true);
    expect(pMoon.paintStack?.group).toMatchObject({ id: 'fg-1', blend_mode: 'pass through', radio: true });
    expect(pMoon.paintStack?.units.map((u) => u.base.id)).toEqual([sunset.id, moonlight.id]);
    expect(pMoon.paintStack?.clips?.map((c) => c.id)).toEqual([aura.id]);

    // Soloing the folder-clipped layer keeps the visible folder member and clip visible.
    const soloed = overlapProjection(makeScene(items), idx, cluster, { solo: aura.id, opacity: null });
    expect(soloed.items.find((t) => t.id === sunset.id)?.hidden).toBe(true);
    expect(soloed.items.find((t) => t.id === moonlight.id)?.hidden).toBe(false);
    expect(soloed.items.find((t) => t.id === aura.id)?.hidden).toBe(false);
  });

  it('hides folder-clipped layers when the base folder is hidden or has no visible members', () => {
    const hiddenFolder = { ...radioFolder, hidden: true };
    const base = tile({ id: 'b', z: 'a0', x: 0, y: 0, w: 100, h: 100, data_json: { layer_group: hiddenFolder } });
    const clip = tile({ id: 'c', z: 'a1', x: 0, y: 0, w: 100, h: 100, data_json: { clipping: true } });
    const items = [base, clip];
    const byId = new Map(items.map((t) => [t.id, t]));
    expect(visibleOverlapLayers(items, byId).size).toBe(0);

    const idx = overlapIndex(items);
    const projected = overlapProjection(makeScene(items), idx, idx.byId.get(base.id), noPreview);
    expect(projected.items.find((t) => t.id === clip.id)?.hidden).toBe(true);
    expect(intervenesInMerge(items, [base, clip], visibleOverlapLayers(items, byId), layerTree(items), 'base')).toBe(
      false,
    );
  });
});

describe('overlapIndex PSD clustering priority', () => {
  const psdTile = (settings: Partial<Tile> = {}) =>
    tile({
      current_version: {
        id: 'v-psd',
        item_id: settings.id ?? 'psd',
        num: 1,
        blob_sha: 'a'.repeat(64),
        poster_sha: 'b'.repeat(64),
        mime: psdMime,
        width: 300,
        height: 400,
        created_by: 'human',
        created_at: new Date().toISOString(),
      },
      ...settings,
    });

  it('does not swallow a native PSD into an overlap cluster when it barely grazes an adjacent image', () => {
    const a = tile({ id: 'a', z: 'a0', x: 0, y: 0, w: 200, h: 200 });
    const b = tile({ id: 'b', z: 'a1', x: 100, y: 0, w: 200, h: 200 });
    // PSD grazes `b` by only 4px horizontally (4 * 200 / 40000 = 2% < 15%)
    const psd = psdTile({ id: 'psd', z: 'a2', x: 296, y: 0, w: 200, h: 200 });
    const idx = overlapIndex([a, b, psd]);
    expect(idx.byId.get(a.id)?.layers.map((t) => t.id)).toEqual([a.id, b.id]);
    expect(idx.byId.has(psd.id)).toBe(false);
    expect(idx.upper.has(psd.id)).toBe(false);
  });

  it('still clusters a PSD when substantially overlapped or explicitly styled, and keeps 1px contact for regular PNGs', () => {
    const p1 = tile({ id: 'p1', z: 'a0', x: 0, y: 0, w: 100, h: 100 });
    const p2 = tile({ id: 'p2', z: 'a1', x: 99, y: 99, w: 100, h: 100 });
    expect(
      overlapIndex([p1, p2])
        .byId.get(p1.id)
        ?.layers.map((t) => t.id),
    ).toEqual([p1.id, p2.id]);

    const psd = psdTile({ id: 'psd', z: 'a0', x: 0, y: 0, w: 200, h: 200 });
    const fx = tile({ id: 'fx', z: 'a1', x: 40, y: 40, w: 120, h: 120 });
    expect(
      overlapIndex([psd, fx])
        .byId.get(fx.id)
        ?.layers.map((t) => t.id),
    ).toEqual([psd.id, fx.id]);
  });
});

describe('ExternalPrompt copy', () => {
  it('uses clear, non-misleading copy about connecting external AI tools', () => {
    const html = renderToStaticMarkup(<ExternalPrompt work={w.id} />);
    expect(html).toContain('跟隨目前畫布');
    expect(html).toContain('只限這個作品');
    expect(html).toContain(
      '固定入口網址，設一次永久通用（Antigravity / Cursor / Claude Desktop 推薦），會自動跟隨你目前開啟的畫布。',
    );
    expect(html).not.toContain('Sakkan 沒有內建的 agent');
  });
});
