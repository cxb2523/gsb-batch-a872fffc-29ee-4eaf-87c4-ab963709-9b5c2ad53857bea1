import { mkdtemp, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import sharp from 'sharp';
import { writePsdBuffer, type Layer, type PixelData } from 'ag-psd';
import {
  bounds,
  titleOf,
  initialPsdState,
  psdBudget,
  PSD_BUDGET_MESSAGES,
  psdLayerCompSchema,
  psdKeySchema,
  type PsdBudget,
  type PsdViewState,
  type PsdLayerNode,
  type PsdManifest,
  type Actor,
  type Item,
  type RequestOf,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { archiveStamp, getItem } from '../db/records.js';
import { create, liveItem, writeVersion } from '../db/item-writes.js';
import { editCanvas, type Step } from '../db/history.js';
import { emptyRight } from '../db/copies.js';
import { canvasBlendMode, placeItem } from '../db/canvas.js';
import { authorize } from '../db/permissions.js';
import { requireAvailable } from '../db/protection.js';
import { filePath, fileRecord, imagePixelLimit, withStagedFile, type Thumbnails } from '../blobs/store.js';
import { canvasImagePixels, canvasImageSource, sameImageContent } from '../blobs/canvas-image.js';
import { maskBudget, tileSoftMask, readSoftMask, type SoftMask } from '../blobs/soft-mask.js';
import { boundsOf, composePng, psdAssetPath, psdJob } from '../blobs/psd-composite.js';
import { capabilities, psdForVersion, workPsdBudget } from '../blobs/psd-parse.js';

type Stack = RequestOf<'stackCanvasImages'>['body'];
type Export = RequestOf<'exportCanvasStack'>['body'];
const modes = new Set<string>(canvasBlendMode.options);
const overBudget = (budget: PsdBudget) => fail(413, `${PSD_BUDGET_MESSAGES.stack}（目前上限 ${budget.psdMaxMb} MB）`);
function sources(h: WorkHandle, ids: string[]) {
  return ids
    .map((id) => {
      const item = liveItem(h, id);
      if (!(item.w > 0 && item.h > 0)) fail(400, '請選取有圖片的圖層');
      return { item, box: bounds(item), ...canvasImageSource(h, item) };
    })
    .sort((a, b) => (a.item.z < b.item.z ? -1 : a.item.z > b.item.z ? 1 : a.item.id.localeCompare(b.item.id)));
}
type Source = ReturnType<typeof sources>[number];
function applyOverrides(rows: Source[], overrides: Export['overrides']) {
  if (!overrides) return;
  const groups = new Map<string, Record<string, string | number | boolean>>();
  for (const { item } of rows) {
    const o = overrides[item.id];
    if (!o) continue;
    const { hidden, group_hidden, group_blend_mode, group_opacity, ...style } = o;
    if (hidden !== undefined) item.hidden = hidden;
    Object.assign(item.data_json, style);
    const g = groupOf(item.data_json.layer_group);
    if (g)
      groups.set(g.id, {
        ...groups.get(g.id),
        ...(group_hidden !== undefined && { hidden: group_hidden }),
        ...(group_blend_mode !== undefined && { blend_mode: group_blend_mode }),
        ...(group_opacity !== undefined && { opacity: group_opacity }),
      });
  }
  for (const { item } of rows) {
    const g = groupOf(item.data_json.layer_group);
    if (g && record(item.data_json.layer_group)) Object.assign(item.data_json.layer_group, groups.get(g.id));
  }
}
function layout(rows: Source[], mode: Export['bounds'], naturalWidth: number, budget: PsdBudget = psdBudget()) {
  const base = rows[0],
    boxes = rows.map((r) => r.box);
  const x = Math.min(...boxes.map((r) => r.x)),
    y = Math.min(...boxes.map((r) => r.y));
  const union = {
    x,
    y,
    w: Math.max(...boxes.map((r) => r.x + r.w)) - x,
    h: Math.max(...boxes.map((r) => r.y + r.h)) - y,
  };
  const rect = mode === 'union' ? union : base.box;
  const density = Math.min(naturalWidth / base.item.w, 4096 / rect.w, 4096 / rect.h);
  if (!Number.isFinite(density) || density <= 0 || !Number.isFinite(rect.x + rect.w + rect.y + rect.h))
    overBudget(budget);
  const px = (v: number) => Math.max(1, Math.round(v * density));
  let total = px(rect.w) * px(rect.h);
  for (const { item, box } of rows) {
    const w = px(box.w),
      h = px(box.h);
    // In base mode a tiny visible corner can belong to a gigantic off-canvas material.
    // Bound the *uncropped* transformation and cumulative writer allocation before decoding.
    total += w * h;
    if (
      w > budget.maxSide ||
      h > budget.maxSide ||
      w * h > budget.maxPixels ||
      total > budget.maxStackPixels ||
      Math.abs(box.x - rect.x) * density > 2 ** 30 ||
      Math.abs(box.y - rect.y) * density > 2 ** 30
    )
      overBudget(budget);
    if (!Number.isFinite(total)) overBudget(budget);
    if (px(item.w) > budget.maxSide || px(item.h) > budget.maxSide) overBudget(budget);
  }
  return { rect, union, density, px, width: px(rect.w), height: px(rect.h) };
}
const imageData = (data: Buffer, width: number, height: number): PixelData => ({
  width,
  height,
  data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
});
type MaskBudget = ReturnType<typeof maskBudget>;
async function attachMask(
  mask: SoftMask,
  natural: { width: number; height: number },
  item: Item,
  dir: string,
  node: PsdLayerNode,
  layer: Layer | undefined,
  width: number,
  height: number,
  budget: MaskBudget,
) {
  const raster = await tileSoftMask(mask, natural, width, height, budget),
    rotation = item.rotation % 360;
  // Rotating a raw single band in Sharp can produce RGB. Explicitly request one band again.
  const data = rotation
    ? await sharp(raster, { raw: { width, height, channels: 1 } })
        .rotate(rotation, { background: '#ffffff' })
        .extractChannel(0)
        .raw()
        .toBuffer()
    : raster;
  const { bbox } = node,
    w = bbox.right - bbox.left,
    h = bbox.bottom - bbox.top;
  const raw = { width: w, height: h, channels: 1 as const };
  if (!mask.disabled) {
    // The compositor multiplies coverage by node.mask, preserving imageData's original alpha for PSD.
    const asset = `${item.id}_mask.png`;
    await sharp(data, { raw }).toColourspace('b-w').png().toFile(psdAssetPath(dir, asset));
    node.mask = {
      bbox,
      defaultColor: 255,
      disabled: false,
      fromVectorData: false,
      density: 1,
      feather: 0,
      originalAsset: asset,
    };
  }
  if (layer) {
    // ag-psd writes channel 0 of an RGBA PixelData as the Photoshop user mask.
    const pixels = Buffer.allocUnsafe(data.length * 4);
    for (let i = 0, p = 0; i < data.length; i++, p += 4) {
      pixels[p] = pixels[p + 1] = pixels[p + 2] = data[i];
      pixels[p + 3] = 255;
    }
    layer.mask = { ...bbox, defaultColor: 255, disabled: !!mask.disabled, imageData: imageData(pixels, w, h) };
  }
}
async function transform(
  h: WorkHandle,
  dir: string,
  source: Source,
  size: ReturnType<typeof layout>,
  pack: boolean,
  budget: MaskBudget,
) {
  const { item, box } = source;
  // libvips may rotate before resizing in one pipeline. Materialize the EXIF-oriented,
  // stretched layer first; its world rotation must always be the final operation.
  const input = sharp(await canvasImagePixels(h, source), { limitInputPixels: imagePixelLimit });
  const mask = readSoftMask(item.data_json.soft_mask);
  const natural = mask && (!mask.disabled || pack) ? (await input.metadata()).autoOrient : undefined;
  const scaled = await input
    .autoOrient()
    .resize(size.px(item.w), size.px(item.h), { fit: 'fill' })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const transformed =
    item.rotation % 360
      ? await sharp(scaled.data, { raw: scaled.info })
          .rotate(item.rotation % 360, { background: '#00000000' })
          .raw()
          .toBuffer({ resolveWithObject: true })
      : scaled;
  const { width, height } = transformed.info,
    left = Math.round((box.x - size.rect.x) * size.density),
    top = Math.round((box.y - size.rect.y) * size.density);
  const bbox = { left, top, right: left + width, bottom: top + height },
    name = `${item.id}.png`;
  await sharp(transformed.data, { raw: transformed.info }).png().toFile(psdAssetPath(dir, name));
  const mode = String(item.data_json.blend_mode ?? 'normal').replaceAll('-', ' ');
  const node: PsdLayerNode = {
    id: item.id,
    kind: 'pixel',
    name: titleOf(item),
    visible: !item.hidden,
    opacity: typeof item.data_json.opacity === 'number' ? Math.max(0, Math.min(1, item.data_json.opacity)) : 1,
    fillOpacity: 1,
    clipping: item.data_json.clipping === true,
    transparencyShapesLayer: true,
    blendClippedElements: true,
    blendMode: modes.has(mode) ? mode : 'normal',
    bbox,
    assets: { original: name, proxy: name, thumbnail: name },
  };
  const layer: Layer | undefined = pack
    ? {
        ...bbox,
        name: node.name,
        hidden: item.hidden,
        clipping: node.clipping,
        opacity: node.opacity,
        blendMode: node.blendMode as Layer['blendMode'],
        imageData: imageData(transformed.data, width, height),
      }
    : undefined;
  if (mask && natural)
    await attachMask(mask, natural, item, dir, node, layer, scaled.info.width, scaled.info.height, budget);
  return { node, layer };
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function groupOf(g: unknown) {
  if (!record(g) || typeof g.id !== 'string' || !g.id) return;
  const mode = String(g.blend_mode).replaceAll('-', ' ');
  return {
    id: g.id,
    name: typeof g.name === 'string' ? g.name : '群組',
    radio: g.radio === true,
    visible: g.hidden !== true,
    opacity: typeof g.opacity === 'number' ? Math.max(0, Math.min(1, g.opacity)) : 1,
    blendMode: modes.has(mode) ? mode : 'pass through',
  };
}
async function buildTree(h: WorkHandle, dir: string, rows: Source[], size: ReturnType<typeof layout>, pack: boolean) {
  const layers: PsdLayerNode[] = [],
    children: Layer[] = [];
  const budget = maskBudget();
  let run: { id: string; node: PsdLayerNode; folder: Layer } | undefined;
  for (const source of rows) {
    const g = groupOf(source.item.data_json.layer_group);
    if (run?.id !== g?.id) run = undefined;
    if (g && !run) {
      const node: PsdLayerNode = {
        id: `folder_${layers.length}`,
        kind: 'group',
        name: g.name,
        visible: g.visible,
        opacity: g.opacity,
        fillOpacity: 1,
        blendMode: g.blendMode,
        isRadioGroup: g.radio,
        clipping: false,
        transparencyShapesLayer: true,
        blendClippedElements: true,
        bbox: boundsOf([]),
        children: [],
      };
      const folder: Layer = {
        name: g.name,
        hidden: !g.visible,
        opened: true,
        opacity: g.opacity,
        blendMode: g.blendMode as Layer['blendMode'],
        children: [],
      };
      layers.push(node);
      if (pack) children.push(folder);
      run = { id: g.id, node, folder };
    }
    // A hidden base still owns its clipping stack. Never filter hidden rows out of the tree.
    const { node, layer } = await transform(h, dir, source, size, pack, budget);
    (run?.node.children ?? layers).push(node);
    if (layer) (run?.folder.children ?? children).push(layer);
  }
  for (const n of layers) if (n.children) n.bbox = boundsOf(n.children);
  return { layers, children };
}
// Native import assigns fresh layer IDs. Match identical sibling positions, not non-unique names.
function installPackedState(h: WorkHandle, sha: string, tree: PsdLayerNode[], base: Item) {
  const { manifest, state } = psdForVersion(h, sha);
  const keys = new Map<string, { id: string; folder?: string }>();
  function match(nodes: PsdLayerNode[], native: PsdLayerNode[], folder?: string) {
    if (nodes.length !== native.length) fail(400, '打包的 PSD 圖層數不符');
    nodes.forEach((n, i) => {
      const target = native[i];
      if (n.children) {
        target.isRadioGroup = !!n.isRadioGroup;
        if (n.isRadioGroup) state.radioGroups[target.id] = true;
        match(n.children, target.children ?? [], target.id);
      } else keys.set(n.id, { id: target.id, folder });
    });
  }
  match(tree, manifest.layers);
  const comps = base.data_json.layer_comps;
  if (!Array.isArray(comps)) return;
  for (const c of comps.slice(0, 128)) {
    if (!record(c) || !psdKeySchema.safeParse(c.id).success || !record(c.overrides)) continue;
    const layerOverrides: PsdViewState['overrides'] = {};
    for (const [key, v] of Object.entries(c.overrides)) {
      const target = keys.get(key);
      if (!target || !record(v)) continue;
      const mode = typeof v.blend_mode === 'string' ? v.blend_mode.replaceAll('-', ' ') : undefined;
      // Canvas comp overrides may be sparse. Omitted properties inherit the packed layer/folder settings.
      layerOverrides[target.id] = {
        ...(typeof v.hidden === 'boolean' && { visible: !v.hidden }),
        ...(typeof v.opacity === 'number' && { opacity: v.opacity }),
        ...(mode &&
          modes.has(mode) && { blendMode: mode as NonNullable<PsdViewState['overrides'][string]['blendMode']> }),
        ...(typeof v.clipping === 'boolean' && { clipping: v.clipping }),
      };
      if (
        target.folder &&
        (v.group_hidden !== undefined || v.group_opacity !== undefined || v.group_blend_mode !== undefined)
      ) {
        const blend = String(v.group_blend_mode ?? 'pass through').replaceAll('-', ' ');
        layerOverrides[target.folder] = {
          ...layerOverrides[target.folder],
          ...(typeof v.group_hidden === 'boolean' && { visible: !v.group_hidden }),
          ...(typeof v.group_opacity === 'number' && { opacity: v.group_opacity }),
          ...(typeof v.group_blend_mode === 'string' && {
            blendMode: (modes.has(blend) ? blend : 'pass through') as NonNullable<
              PsdViewState['overrides'][string]['blendMode']
            >,
          }),
        };
      }
    }
    const result = psdLayerCompSchema.safeParse({ id: c.id, name: c.name, source: 'psd-native', layerOverrides });
    if (result.success && !manifest.layerComps.some((x) => x.id === result.data.id))
      manifest.layerComps.push(result.data);
  }
}
function checkReplace(layers: PsdLayerNode[]) {
  let hasBase = false,
    visibleBase = false,
    visibleClip = false;
  function visit(nodes: PsdLayerNode[], visible: boolean) {
    for (const n of nodes) {
      if (n.children) visit(n.children, visible && n.visible && n.opacity > 0);
      else {
        const shown = visible && n.visible && n.opacity > 0;
        if (n.clipping) visibleClip ||= shown;
        else {
          hasBase = true;
          visibleBase ||= shown;
        }
      }
    }
  }
  visit(layers, true);
  if (!hasBase || (visibleClip && !visibleBase)) fail(400, '請一併選取可見的剪裁基底圖層');
}
async function render(h: WorkHandle, body: Export, pack: boolean, replace = false, signal?: AbortSignal) {
  return psdJob(async () => {
    const rows = sources(h, body.item_ids),
      base = rows[0];
    applyOverrides(rows, body.overrides);
    const fallback = base.version.width ?? base.item.w;
    const naturalWidth = base.doc
      ? fallback
      : ((
          await sharp(filePath(h, fileRecord(h, base.version.blob_sha)), {
            limitInputPixels: imagePixelLimit,
          }).metadata()
        ).autoOrient?.width ?? fallback);
    const size = layout(rows, body.bounds, naturalWidth, workPsdBudget(h));
    const dir = await mkdtemp(join(h.dir, '.stack-'));
    try {
      const { layers, children } = await buildTree(h, dir, rows, size, pack);
      if (replace) checkReplace(layers);
      const { width, height } = size;
      const m: PsdManifest = {
        schemaVersion: 1,
        isPsb: false,
        sourceSoftwareHint: 'Sakkan',
        width,
        height,
        colorMode: 'RGB',
        bitsPerChannel: 8,
        workingColorSpace: 'sRGB',
        hasCompositePreview: false,
        layers,
        layerComps: [],
        capabilitiesReport: capabilities(layers),
      };
      const png = await composePng(dir, m, initialPsdState(m));
      if (!pack) return { bytes: png, rows, size, layers };
      const pixels = await sharp(png).ensureAlpha().raw().toBuffer();
      const bytes = writePsdBuffer(
        {
          width,
          height,
          children,
          imageData: imageData(pixels, width, height),
          imageResources: {
            versionInfo: { hasRealMergedData: true, writerName: 'Sakkan', readerName: 'Photoshop', fileVersion: 1 },
          },
        },
        { compress: true, noBackground: true },
      );
      return { bytes, rows, size, layers };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, signal);
}
type Box = ReturnType<typeof bounds>;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function liveStack(h: WorkHandle) {
  return h.db
    .prepare(
      `WITH RECURSIVE hidden_groups(id) AS (
    SELECT id FROM items WHERE kind='group' AND hidden=1 AND archived_at IS NULL UNION
    SELECT i.id FROM items i JOIN hidden_groups p ON p.id=i.parent_id WHERE i.kind='group' AND i.archived_at IS NULL
  ) SELECT id,z,x,y,w,h,rotation,hidden OR parent_id IN hidden_groups hidden,
    data_json->>'opacity' opacity,data_json->'layer_group' folder,data_json->'clipping' clip
    FROM items WHERE kind='image' AND archived_at IS NULL AND w>0 AND h>0 ORDER BY z,id`,
    )
    .all()
    .map((r) => {
      const g = groupOf(r.folder && JSON.parse(String(r.folder)));
      return {
        id: String(r.id),
        z: String(r.z),
        box: bounds(r as Pick<Item, 'x' | 'y' | 'w' | 'h' | 'rotation'>),
        folder: g?.id,
        clip: r.clip === 'true',
        shown: !r.hidden && !(typeof r.opacity === 'number' && r.opacity <= 0) && (!g || (g.visible && g.opacity > 0)),
      };
    });
}
// Clip bases belong to a contiguous folder run within one connected overlap stack. A distant card
// cannot become a clip's base just because its z lies between the clip and the real base.
function visibleClips(tiles: ReturnType<typeof liveStack>) {
  const roots = tiles.map((_, i) => i);
  function root(i: number) {
    while (i !== roots[i]) i = roots[i] = roots[roots[i]];
    return i;
  }
  let active: number[] = [];
  for (const i of [...roots].sort((a, b) => tiles[a].box.x - tiles[b].box.x)) {
    const b = tiles[i].box;
    active = active.filter((j) => tiles[j].box.x + tiles[j].box.w > b.x);
    for (const j of active) if (overlaps(b, tiles[j].box)) roots[root(j)] = root(i);
    active.push(i);
  }
  const shown = new Set<string>(),
    bases = new Map<number, (typeof tiles)[number]>();
  tiles.forEach((t, i) => {
    const k = root(i),
      base = bases.get(k);
    if (!t.clip) bases.set(k, t);
    else if (base?.folder !== t.folder) bases.delete(k);
    else if (base?.shown && t.shown && overlaps(t.box, base.box)) shown.add(t.id);
  });
  return shown;
}
function checkIntervening(h: WorkHandle, rows: Source[], rect: Box) {
  const selected = new Set(rows.map((r) => r.item.id));
  const tiles = liveStack(h),
    low = rows[0].item.z,
    high = rows.at(-1)!.item.z;
  const between = tiles.filter(
    (t) =>
      t.shown &&
      t.z > low &&
      t.z < high &&
      !selected.has(t.id) &&
      overlaps(t.box, rect) &&
      rows.some((r) => overlaps(t.box, r.box)),
  );
  if (!between.length) return;
  const shown = between.every((t) => t.clip) ? visibleClips(tiles) : undefined;
  if (!shown || between.some((t) => shown.has(t.id))) fail(400, '所選圖層之間夾有其他可見圖層，請改為另存或一併選取');
}
function archiveSource(s: Step, item: Item, stamp: string) {
  // Include attached annotations, and record every row in the same history step.
  const descendants = s.h.db
    .prepare(
      `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT i.id FROM items i JOIN tree ON i.parent_id=tree.id WHERE i.archived_at IS NULL) SELECT id FROM tree`,
    )
    .all(item.id);
  for (const r of descendants) {
    const t = getItem(s.h.db, s.h.id, String(r.id));
    requireAvailable(s.h, s.actor, t);
    s.write(t, { archived_at: stamp });
  }
}
export async function stackCanvasImages(
  h: WorkHandle,
  body: Stack,
  thumbs?: Thumbnails,
  actor: Actor = 'user',
  signal?: AbortSignal,
) {
  const action = body.replace ? 'archive' : 'place';
  authorize(h, actor, action);
  h.pending++;
  try {
    const pack = body.mode === 'psd';
    // stagePsd itself queues a psdJob: release the render slot before entering the native import pipeline.
    const { bytes, size, rows, layers } = await render(h, body, pack, body.replace, signal),
      base = rows[0].item;
    const input = pack ? { filename: 'stack.psd', stream: Readable.from([bytes]) } : bytes;
    return await withStagedFile(h, input, { kind: 'upload', original: pack ? 'stack.psd' : 'stack.png' }, (publish) => {
      signal?.throwIfAborted();
      authorize(h, actor, action); // Permission may have changed during render/import.
      const current = sources(h, body.item_ids);
      if (
        rows.some(
          (r, i) =>
            r.item.id !== current[i].item.id || r.item.rev !== current[i].item.rev || !sameImageContent(r, current[i]),
        )
      )
        fail(409, '組合中的圖層已更新，請重試');
      if (body.replace) checkIntervening(h, current, size.rect);
      const { file, meta } = publish(),
        rect = size.rect,
        title = body.title ?? `${titleOf(base)} · ${pack ? 'PSD 圖層' : '合併圖層'}`;
      // Decorate the staged document before writeVersion inserts it, in the same history transaction.
      if (pack) installPackedState(h, file.sha, layers, base);
      const placed = body.replace
        ? editCanvas(h, actor, 'edit', (s) => {
            const stamp = archiveStamp(h.db);
            const item = create(s, {
              kind: 'image',
              ...rect,
              z: base.z,
              parent_id: base.parent_id,
              data_json: { name: title },
            });
            const version = writeVersion(
              s,
              item,
              {
                blob_sha: file.sha,
                mime: file.mime,
                width: file.width,
                height: file.height,
                media_json: meta.media_json,
                parent_version_id: null,
                source_tool: null,
                gen_meta_json: null,
              },
              true,
            );
            for (const r of rows) archiveSource(s, r.item, stamp);
            s.description = { kind: 'compose', item, version: version.num };
            return { item: { ...item, current_version_id: version.id }, version };
          })
        : placeItem(h, actor, file, {
            title,
            w: rect.w,
            design: { width: rect.w, height: rect.h },
            x: emptyRight(h, { ...rect, rotation: 0 }, { ...size.union, rotation: 0 }),
            y: rect.y,
            media_json: meta.media_json,
          });
      thumbs?.enqueue(h, placed.version.poster_sha ? fileRecord(h, placed.version.poster_sha) : file);
      return { ...placed, archived_ids: body.replace ? rows.map((r) => r.item.id) : [] };
    });
  } finally {
    h.pending--;
  }
}
export async function exportCanvasStack(h: WorkHandle, body: Export) {
  h.pending++;
  try {
    return (await render(h, body, false)).bytes;
  } finally {
    h.pending--;
  }
}
