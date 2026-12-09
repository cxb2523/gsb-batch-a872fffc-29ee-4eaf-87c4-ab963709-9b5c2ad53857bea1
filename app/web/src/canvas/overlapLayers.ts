import { hasMask } from './artist/softMask';
import { bounds, PSD_BLEND_LABELS } from '@sakkan/shared';
import { byZ, isShown, opacityOf as opacityOfTile, type Scene, type Tile } from './geometry';
import { layerTree, groupOf, type CanvasLayerGroup, type Entry } from './overlapTree';
import { tileMedia, type TilePosition } from './media/session';

export const blendModes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export type BlendMode = (typeof blendModes)[number];
export const blendLabel = (mode: BlendMode) =>
  PSD_BLEND_LABELS[mode.replaceAll('-', ' ') as keyof typeof PSD_BLEND_LABELS];
export function normalizedBlend(value: unknown) {
  const mode = typeof value === 'string' ? (value.replaceAll(' ', '-') as BlendMode) : undefined;
  return mode && blendModes.includes(mode) ? mode : undefined;
}
export function blendOf(t: Tile): BlendMode {
  return (t.kind === 'image' && normalizedBlend(t.data_json.blend_mode)) || 'normal';
}
export function compositeOp(t: Tile): GlobalCompositeOperation {
  const mode = blendOf(t);
  return mode === 'normal' ? 'source-over' : mode;
}
// These flags belong only to the drawing projection; never copy them into data_json or a PATCH.
export type PaintUnit = { base: Tile; clips: Tile[] };
export type PaintStack = { units: PaintUnit[]; group?: CanvasLayerGroup; clips?: Tile[] };
export type RenderTile = Tile & { inOverlapUpper?: boolean; stackOnlyHit?: boolean; paintStack?: PaintStack };
export const cutout = (t: RenderTile) => !!t.stackOnlyHit || !!t.inOverlapUpper || blendOf(t) !== 'normal';
export type Cluster = { layers: Tile[]; box: ReturnType<typeof bounds> };
export type OverlapPreview = { solo: string | null; opacity: { id: string; value: number } | null };
export const noPreview: OverlapPreview = { solo: null, opacity: null };
const PSD_OVERLAP_RATIO = 0.15;
const hasOverlapStyle = (t: Tile) => t.data_json.clipping === true || !!groupOf(t) || blendOf(t) !== 'normal';

/** Sweep AABBs along x, union intersecting components, then emit *paint* order. Hidden images
 * still participate. Touching at exactly an edge has zero area; one overlapping pixel is enough
 * for regular images, while native PSDs require substantial overlap (or explicit layer styling)
 * so grazing an adjacent card does not swallow the PSD into an unrelated cluster. */
export function overlapIndex(items: Tile[], positions?: ReadonlyMap<string, TilePosition>) {
  const images = items.filter((t) => t.kind === 'image').sort(byZ);
  const boxes = images.map((t) => bounds(positions?.get(t.id) ?? t));
  const isPsd = images.map((t) => tileMedia(t) === 'psd');
  const styled = images.map(hasOverlapStyle);
  const root = images.map((_, i) => i);
  function find(i: number) {
    while (i !== root[i]) {
      root[i] = root[root[i]];
      i = root[i];
    }
    return i;
  }
  let active: number[] = [];
  for (const i of images.map((_, i) => i).sort((a, b) => boxes[a].x - boxes[b].x)) {
    const b = boxes[i];
    if (!b.w || !b.h) continue;
    active = active.filter((j) => boxes[j].x + boxes[j].w > b.x);
    for (const j of active) {
      const a = boxes[j];
      const iw = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const ih = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (iw <= 0 || ih <= 0) continue;
      if (
        (isPsd[i] || isPsd[j]) &&
        !styled[i] &&
        !styled[j] &&
        iw * ih < PSD_OVERLAP_RATIO * Math.min(a.w * a.h, b.w * b.h)
      )
        continue;
      root[find(j)] = find(i);
    }
    active.push(i);
  }
  const groups = new Map<number, Cluster>();
  const byId = new Map<string, Cluster>(),
    upper = new Set<string>();
  images.forEach((t, i) => {
    const r = find(i),
      b = boxes[i],
      group = groups.get(r);
    if (!group) {
      groups.set(r, { layers: [t], box: { ...b } });
      return;
    }
    group.layers.push(t);
    const a = group.box,
      x = Math.min(a.x, b.x),
      y = Math.min(a.y, b.y);
    group.box = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
    upper.add(t.id);
  });
  for (const group of groups.values()) if (group.layers.length > 1) for (const t of group.layers) byId.set(t.id, group);
  return { byId, upper };
}

/** Resolve clipping on the complete sibling list BEFORE filtering hidden layers. */
export function visibleOverlapLayers(layers: Tile[], byId: Map<string, Tile>) {
  const shown = new Set<string>();
  const tree = layerTree(layers);
  const visit = (n: Entry): boolean => {
    if ('members' in n) {
      if (n.group.hidden) return false;
      let any = false;
      for (const m of n.members) if (visit(m)) any = true;
      if (any) for (const c of tree.clips.get(n.key) ?? []) if (isShown(c, byId)) shown.add(c.id);
      return any;
    }
    if (n.data_json.clipping === true || !isShown(n, byId) || tree.parent.get(n.id)?.group.hidden) return false;
    shown.add(n.id);
    for (const c of tree.clips.get(n.id) ?? []) if (isShown(c, byId)) shown.add(c.id);
    return true;
  };
  for (const n of tree.roots) visit(n);
  return shown;
}

export function intervenesInMerge(
  layers: Tile[],
  chosen: Tile[],
  visible: ReadonlySet<string>,
  tree: ReturnType<typeof layerTree>,
  mode: 'base' | 'union',
) {
  if (chosen.length < 2) return false;
  const low = chosen[0].z,
    high = chosen[chosen.length - 1].z;
  const selected = new Set(chosen.map((t) => t.id)),
    boxes = chosen.map(bounds);
  const opaque = (t: Tile) => opacityOfTile(t) > 0 && (tree.parent.get(t.id)?.group.opacity ?? 1) > 0;
  const overlaps = (a: Cluster['box'], b: Cluster['box']) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const invisibleClips = new Set<string>();
  for (const base of layers)
    for (const clip of tree.clips.get(base.id) ?? []) {
      if (!opaque(base) || !overlaps(bounds(base), bounds(clip))) invisibleClips.add(clip.id);
    }
  for (const folder of tree.folders) {
    const live = folder.members.filter((m) => visible.has(m.id) && opaque(m));
    const rects = live.map(bounds);
    const folderBox = rects.length
      ? {
          x: Math.min(...rects.map((r) => r.x)),
          y: Math.min(...rects.map((r) => r.y)),
          w: Math.max(...rects.map((r) => r.x + r.w)) - Math.min(...rects.map((r) => r.x)),
          h: Math.max(...rects.map((r) => r.y + r.h)) - Math.min(...rects.map((r) => r.y)),
        }
      : undefined;
    for (const clip of tree.clips.get(folder.key) ?? []) {
      if (!folderBox || (folder.group.opacity ?? 1) <= 0 || !overlaps(folderBox, bounds(clip)))
        invisibleClips.add(clip.id);
    }
  }
  return layers.some((t) => {
    if (t.z <= low || t.z >= high || selected.has(t.id) || !visible.has(t.id) || !opaque(t) || invisibleClips.has(t.id))
      return false;
    const b = bounds(t);
    return (mode === 'base' ? [boxes[0]] : boxes).some((a) => overlaps(a, b));
  });
}

/** Keep structural clipping order stable during a drag. The painter gets live transforms from MediaSession;
 * spatial intersections only control panel placement, never rebind a mask mid-gesture. */
export function overlapProjection(
  scene: Scene,
  index: ReturnType<typeof overlapIndex>,
  cluster: Cluster | undefined,
  local: OverlapPreview,
  maskItems?: ReadonlySet<string>,
): Scene {
  const result = new Map<string, RenderTile>();
  const members = new Set(cluster?.layers.map((t) => t.id));
  const byId = new Map(scene.items.map((t) => [t.id, t]));
  const tree = cluster && layerTree(cluster.layers);
  const folder = tree?.folders.find((f) => f.key === local.solo);
  const solo = local.solo && (members.has(local.solo) || folder) ? local.solo : null;
  const soloBase = solo && tree && [...tree.clips].find(([, clips]) => clips.some((t) => t.id === solo))?.[0];
  const soloBaseFolder = soloBase ? tree?.folders.find((f) => f.key === soloBase) : undefined;
  const project = (t: Tile): RenderTile => {
    const g = groupOf(t),
      member = members.has(t.id),
      preview = member ? local.opacity : null;
    const ancestor = t.parent_id && byId.get(t.parent_id);
    const hidden =
      !!(ancestor && !isShown(ancestor, byId)) ||
      (member && solo
        ? folder
          ? tree?.parent.get(t.id)?.key !== solo || t.hidden
          : soloBaseFolder
            ? t.id !== solo && (tree?.parent.get(t.id)?.key !== soloBaseFolder.key || t.hidden)
            : t.id !== solo && t.id !== soloBase
        : t.hidden || !!g?.hidden);
    const opacity = preview?.id === t.id ? preview.value : undefined;
    return index.upper.has(t.id) || hidden !== t.hidden || opacity !== undefined || g || t.data_json.clipping === true
      ? {
          ...t,
          hidden,
          inOverlapUpper: index.upper.has(t.id) || !!g,
          ...(opacity !== undefined && { data_json: { ...t.data_json, opacity } }),
        }
      : t;
  };
  function paintRun(items: Tile[], g?: CanvasLayerGroup, folderClips: Tile[] = []) {
    const rows = items.map(project),
      units: PaintUnit[] = [];
    if (g && local.opacity?.id === `group:${g.id}` && members.has(rows[0].id))
      g = { ...g, opacity: local.opacity.value };
    let unit: PaintUnit | undefined;
    for (const t of rows) {
      if (t.data_json.clipping === true) {
        unit?.clips.push(t);
        result.set(t.id, { ...t, stackOnlyHit: true, hidden: t.hidden || !unit || unit.base.hidden });
      } else {
        unit = { base: t, clips: [] };
        units.push(unit);
        result.set(t.id, t);
      }
    }
    const hasVisibleUnit = units.some((u) => !u.base.hidden);
    const projectedFolderClips = folderClips.map(project);
    for (const c of projectedFolderClips)
      result.set(c.id, { ...c, stackOnlyHit: true, hidden: c.hidden || !hasVisibleUnit });
    const activeFolderClips = projectedFolderClips.filter((c) => !c.hidden && hasVisibleUnit);
    if (
      g &&
      (activeFolderClips.length > 0 ||
        g.blend_mode !== 'pass through' ||
        ((g.opacity ?? 1) < 1 && units.filter((u) => !u.base.hidden).length > 1))
    ) {
      const anchor = rows.find((t) => !result.get(t.id)?.hidden);
      for (const t of rows)
        result.set(t.id, {
          ...result.get(t.id)!,
          stackOnlyHit: true,
          ...(t === anchor && {
            paintStack: { units, group: g, ...(activeFolderClips.length && { clips: activeFolderClips }) },
          }),
        });
    } else
      for (const u of units) {
        const t = u.base,
          opacity = opacityForGroup(t, g);
        if (u.clips.length || maskItems?.has(t.id) || hasMask(t))
          result.set(t.id, { ...t, stackOnlyHit: true, paintStack: { units: [u], group: g } });
        else if (opacity !== opacityOfTile(t)) result.set(t.id, { ...t, data_json: { ...t.data_json, opacity } });
      }
  }
  const visited = new Set<Cluster>();
  for (const t of scene.items) {
    const component = index.byId.get(t.id);
    if (!component) {
      if (t.kind === 'image' && (groupOf(t) || t.data_json.clipping === true || maskItems?.has(t.id) || hasMask(t)))
        paintRun([t], groupOf(t));
      continue;
    }
    if (visited.has(component)) continue;
    visited.add(component);
    let free: Tile[] = [];
    const roots = layerTree(component.layers).roots;
    for (let i = 0; i < roots.length; i++) {
      const n = roots[i];
      if ('members' in n) {
        if (free.length) paintRun(free);
        free = [];
        const folderClips: Tile[] = [];
        while (i + 1 < roots.length) {
          const next = roots[i + 1];
          if ('members' in next || next.data_json.clipping !== true) break;
          folderClips.push(next);
          i++;
        }
        paintRun(n.members, n.group, folderClips);
      } else free.push(n);
    }
    if (free.length) paintRun(free);
  }
  return result.size ? { ...scene, items: scene.items.map((t) => result.get(t.id) ?? t) } : scene;
}
const opacityForGroup = (t: Tile, g?: CanvasLayerGroup) => opacityOfTile(t) * (g?.opacity ?? 1);
