import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ulid } from 'ulid';
import type { FastifyInstance } from 'fastify';
import {
  initialPsdState,
  psdManifestSchema,
  psdViewStateSchema,
  versionSchema,
  titleOf,
  type Actor,
  PSD_SPECIAL_8_MODES,
  type FileRecord,
  type Item,
  type PsdLayerNode,
  type PsdManifest,
  type PsdViewState,
  type RequestOf,
} from '@sakkan/shared';
import type { Catalog, WorkHandle } from '../works/catalog.js';
import { fail, localClock } from '../works/paths.js';
import { liveItem } from '../db/item-writes.js';
import { placeItemInStep } from '../db/canvas.js';
import { Step } from '../db/history.js';
import { withMessageFiles } from '../db/message-files.js';
import { authorize } from '../db/permissions.js';
import { requireAvailable } from '../db/protection.js';
import { mutation } from '../db/events.js';
import { decode } from '../db/records.js';
import { emptyRight } from '../db/copies.js';
import { putFile, type Thumbnails } from '../blobs/store.js';
import { writeLayerAssets, capabilities } from '../blobs/psd-parse.js';
import {
  allLayers,
  boundsOf,
  composeRaw,
  composePng,
  compState,
  effectiveLayers,
  psdJob,
  psdDir,
  psdAssetPath,
} from '../blobs/psd-composite.js';
import { register } from './register.js';
import { stackCanvasImages, exportCanvasStack } from './psd-stack.js';

function document(h: WorkHandle, item: Item, version?: string) {
  const row =
    h.db
      .prepare('SELECT * FROM psd_documents WHERE version_id=? AND item_id=?')
      .get(version ?? item.current_version_id, item.id) ?? fail(404, '目前版本沒有 PSD 圖層');
  const version_id = String(row.version_id),
    json = String(row.manifest_json),
    initial = String(row.initial_manifest_json),
    manifest = psdManifestSchema.parse(JSON.parse(json)),
    state = psdViewStateSchema.parse(JSON.parse(String(row.state_json)));
  if (!manifest.hasCompositePreview) state.useOriginalComposite = false;
  return {
    h,
    item,
    dir: psdDir(h.dir, version_id),
    initial,
    result: { version_id, updated_at: String(row.updated_at), manifest, state, ...modified(json, initial, manifest) },
  };
}
function modified(json: string, initial: string, manifest: PsdManifest) {
  // Both columns use compact JSON. Packed PSDs may insert optional fields in a different key order from Zod.
  const equal =
    json === initial || (json.length === initial.length && isDeepStrictEqual(manifest, JSON.parse(initial)));
  return equal ? {} : { manifest_modified: true as const };
}
type Doc = ReturnType<typeof document>;
function checkedState(m: PsdManifest, s: PsdViewState) {
  if (Buffer.byteLength(JSON.stringify(s)) > 4 * 1024 ** 2) fail(413, 'PSD 狀態資料超過上限');
  const layers = new Map(Array.from(allLayers(m.layers), (l) => [l.id, l]));
  if (!m.hasCompositePreview) s.useOriginalComposite = false;
  const bottom = new Set([m.layers[0]?.id, ...Array.from(layers.values(), (l) => l.children?.[0]?.id)]);
  const comps = [...m.layerComps, ...s.userComps];
  if (
    new Set(comps.map((c) => c.id)).size !== comps.length ||
    (s.activeCompId !== null && !comps.some((c) => c.id === s.activeCompId))
  )
    fail(400, 'PSD 圖層組合無效或重複');
  for (const map of [s.overrides, ...s.userComps.map((c) => c.layerOverrides)])
    for (const [id, o] of Object.entries(map)) {
      const l = layers.get(id);
      if (o.clipping && bottom.has(id)) fail(400, '最底層下方沒有剪裁基底');
      if (!l || (o.blendMode === 'pass through' && l.kind !== 'group')) fail(400, '圖層覆寫指向無效圖層');
    }
  if (Object.keys(s.radioGroups).some((id) => layers.get(id)?.kind !== 'group')) fail(400, '請指定 PSD 群組');
  return s;
}
function save(doc: Doc, manifest: PsdManifest, state: PsdViewState, actor: Actor = 'user') {
  const {
    h,
    item,
    result: { version_id },
  } = doc;
  authorize(h, actor, 'edit');
  requireAvailable(h, actor, liveItem(h, item.id));
  return mutation(h, (notify) => {
    // A render may have yielded to a state edit, a version switch or a reset. Do not overwrite it.
    const json = JSON.stringify(manifest);
    if (Buffer.byteLength(json) > 8 * 1024 ** 2) fail(413, 'PSD 圖層資料超過安全上限');
    const updated_at = new Date(Math.max(Date.now(), Date.parse(doc.result.updated_at) + 1)).toISOString();
    const res = h.db
      .prepare(
        `UPDATE psd_documents SET manifest_json=?,state_json=?,updated_at=? WHERE version_id=? AND updated_at=? AND EXISTS(SELECT 1 FROM items WHERE id=? AND current_version_id=? AND archived_at IS NULL)`,
      )
      .run(json, JSON.stringify(state), updated_at, version_id, doc.result.updated_at, item.id, version_id);
    if (!res.changes) fail(409, 'PSD 已更新，請重新讀取後再試');
    const version = versionSchema.parse(decode(h.db.prepare('SELECT * FROM versions WHERE id=?').get(version_id)!));
    notify({ type: 'version.updated', payload: version });
    return { version_id, updated_at, manifest, state, ...modified(json, doc.initial, manifest) };
  });
}
function assetNames(m: PsdManifest) {
  const names = new Set<string>();
  if (m.compositePreviewAsset) names.add(m.compositePreviewAsset);
  for (const l of allLayers(m.layers)) {
    for (const name of Object.values(l.assets ?? {})) names.add(name);
    for (const mask of [l.mask, l.realMask]) {
      if (mask?.originalAsset) names.add(mask.originalAsset);
      if (mask?.proxyAsset) names.add(mask.proxyAsset);
    }
  }
  return names;
}
function collectMerged(dir: string, m: PsdManifest) {
  const keep = assetNames(m);
  for (const name of readdirSync(dir))
    if (/^merged_[0-9A-HJKMNP-TV-Z]{26}_(orig|proxy|thumb)\.png$/.test(name) && !keep.has(name))
      rmSync(psdAssetPath(dir, name), { force: true });
}
type Merge = RequestOf<'mergePsdLayers'>['body'];
function findParent(layers: PsdLayerNode[], id: string): PsdLayerNode[] | undefined {
  if (layers.some((l) => l.id === id)) return layers;
  for (const l of layers)
    if (l.children) {
      const found = findParent(l.children, id);
      if (found) return found;
    }
}
// Keep hidden branches in their original folders when merging visible layers; a hidden base also hides its clips.
function hiddenBranches(layers: PsdLayerNode[], effective: Map<string, PsdLayerNode>): PsdLayerNode[] {
  const out: PsdLayerNode[] = [];
  let baseVisible = false;
  for (const l of layers) {
    const visible = !!effective.get(l.id)?.visible;
    if (!effective.get(l.id)?.clipping) baseVisible = visible;
    if (!visible || !baseVisible) {
      out.push(l);
      continue;
    }
    if (l.children) {
      const children = hiddenBranches(l.children, effective);
      if (children.length) out.push({ ...l, children, bbox: boundsOf(children) });
    }
  }
  return out;
}
// A Pass Through ancestor can expose the selection to layers outside its immediate folder.
function hasBackdrop(nodes: PsdLayerNode[], id: string, inherited = false): boolean | undefined {
  let behind = inherited;
  for (const l of nodes) {
    if (l.id === id) return behind;
    if (l.children) {
      const found = hasBackdrop(l.children, id, behind && l.blendMode === 'pass through');
      if (found !== undefined) return found;
    }
    behind ||= l.visible && l.opacity > 0 && !l.clipping;
  }
}
const unsafeBlend = () => fail(400, '這些圖層的混合模式依賴下方背景，請一併選取背景圖層');
function bakedMode(render: PsdLayerNode[]): string {
  const modes: string[] = [];
  function visit(nodes: PsdLayerNode[]) {
    for (let i = 0; i < nodes.length; i++) {
      const l = nodes[i];
      let clips = false;
      while (nodes[i + 1]?.clipping) clips = nodes[++i].visible || clips;
      if (!l.visible || !l.opacity) continue;
      if (l.blendMode === 'pass through' && l.children && !l.effects && !clips) visit(l.children);
      else {
        if (clips && (!l.blendClippedElements || l.blendMode === 'pass through')) unsafeBlend();
        if (
          (PSD_SPECIAL_8_MODES as readonly string[]).includes(l.blendMode) &&
          (l.fillOpacity !== 1 || !l.transparencyShapesLayer)
        )
          unsafeBlend();
        modes.push(l.blendMode === 'dissolve' || l.blendMode === 'pass through' ? 'normal' : l.blendMode);
      }
    }
  }
  visit(render);
  const mode = modes[0] ?? 'normal';
  // Multiply and Screen are associative; most blend modes cannot combine two overlapping sources this way.
  if (modes.some((v) => v !== mode) || (modes.length > 1 && !['normal', 'multiply', 'screen'].includes(mode)))
    unsafeBlend();
  return mode;
}
function mergePlan(m: PsdManifest, state: PsdViewState, body: Merge) {
  const tree = effectiveLayers(m, state),
    effective = new Map(Array.from(allLayers(tree), (l) => [l.id, l]));
  const ids = body.op === 'merge-selected' ? body.layer_ids : 'layer_id' in body ? [body.layer_id] : [];
  const siblings = ids.length ? (findParent(m.layers, ids[0]) ?? fail(400, '找不到合併圖層')) : m.layers;
  const selected = new Set(ids),
    i = siblings.findIndex((l) => l.id === ids[0]);
  if (body.op === 'merge-visible')
    for (const l of siblings) {
      if (effective.get(l.id)?.visible) selected.add(l.id);
    }
  if (body.op === 'merge-up' || body.op === 'merge-down') {
    const next = siblings[i + (body.op === 'merge-up' ? 1 : -1)];
    if (!next) fail(400, '這個方向沒有可合併的相鄰圖層');
    selected.add(next.id);
  }
  if (body.op === 'merge-group' && siblings[i]?.kind !== 'group') fail(400, '請選取要合併的群組');
  const chosen = siblings.filter((l) => selected.has(l.id));
  if (chosen.length !== selected.size) fail(400, '請選取同一個群組內的圖層，不能跨群組合併');
  if (!chosen.length) fail(400, '沒有可合併的圖層');
  const render = (body.op === 'merge-visible' ? tree : chosen.map((l) => effective.get(l.id)!)).map((l) => ({ ...l }));
  let blendMode = 'normal';
  if (body.op !== 'merge-visible') {
    if (render[0].clipping) fail(400, '請一併選取剪裁遮色片的基底圖層');
    const last = siblings.indexOf(chosen.at(-1)!);
    if (last - siblings.indexOf(chosen[0]) + 1 !== chosen.length) fail(400, '請選取連續的圖層合併');
    if (effective.get(siblings[last + 1]?.id)?.clipping) fail(400, '請一併選取基底上方的剪裁圖層');
    if (hasBackdrop(tree, chosen[0].id)) blendMode = bakedMode(render);
  }
  return {
    render,
    blendMode,
    name: body.op === 'merge-visible' ? '合併可見圖層' : `${chosen.at(-1)!.name}（已合併）`,
    replace(node: PsdLayerNode) {
      if (body.op === 'merge-visible') {
        m.layers = [...hiddenBranches(siblings, effective), node];
        return;
      }
      const last = chosen.at(-1)!.id;
      siblings.splice(
        0,
        siblings.length,
        ...siblings.flatMap((l) => (l.id === last ? [node] : selected.has(l.id) ? [] : [l])),
      );
    },
  };
}
function prune(m: PsdManifest, s: PsdViewState) {
  const keep = new Set(Array.from(allLayers(m.layers), (l) => l.id));
  for (const map of [
    s.overrides,
    s.radioGroups,
    ...m.layerComps.map((c) => c.layerOverrides),
    ...s.userComps.map((c) => c.layerOverrides),
  ])
    for (const k of Object.keys(map)) if (!keep.has(k)) delete map[k];
  function updateBounds(nodes: PsdLayerNode[]) {
    for (const n of nodes)
      if (n.children) {
        updateBounds(n.children);
        n.bbox = boundsOf(n.children);
      }
  }
  updateBounds(m.layers);
  m.capabilitiesReport = capabilities(m.layers);
  s.useOriginalComposite = false;
}
type Organize = RequestOf<'organizePsdLayers'>['body'];
function activeComp(m: PsdManifest, s: PsdViewState) {
  return [...m.layerComps, ...s.userComps].find((c) => c.id === s.activeCompId);
}
function checkTreeBudget(layers: PsdLayerNode[]) {
  let count = 0;
  function visit(nodes: PsdLayerNode[], depth: number) {
    if (depth > 32) fail(400, 'PSD 資料夾最多可巢狀 32 層');
    for (const node of nodes) {
      if (++count > 4096) fail(413, 'PSD 圖層數超過安全上限');
      if (node.children) visit(node.children, depth + 1);
    }
  }
  visit(layers, 0);
}
function groupLayers(
  m: PsdManifest,
  s: PsdViewState,
  siblings: PsdLayerNode[],
  body: Extract<Organize, { op: 'group' }>,
) {
  const selected = new Set(body.layer_ids),
    chosen = siblings.filter((l) => selected.has(l.id));
  if (chosen.length !== selected.size) fail(400, '請選取同一個資料夾內的圖層');
  const top = chosen.at(-1)!,
    i = siblings.indexOf(top),
    id = `grp_${ulid()}`;
  const group: PsdLayerNode = {
    id,
    kind: 'group',
    name: body.name ?? '新群組',
    visible: true,
    opacity: 1,
    fillOpacity: 1,
    blendMode: 'pass through',
    clipping: false,
    transparencyShapesLayer: true,
    blendClippedElements: true,
    isRadioGroup: body.radio ?? false,
    bbox: boundsOf(chosen),
    children: chosen,
  };
  const comp = activeComp(m, s);
  const clipped = (l: PsdLayerNode) =>
    s.overrides[l.id]?.clipping ?? comp?.layerOverrides[l.id]?.clipping ?? l.clipping;
  // A contiguous Pass Through folder preserves the embedded composite unless it splits a clipping stack.
  if (
    i - siblings.indexOf(chosen[0]) + 1 !== chosen.length ||
    clipped(chosen[0]) ||
    (siblings[i + 1] && clipped(siblings[i + 1]))
  )
    s.useOriginalComposite = false;
  if (body.radio) {
    s.radioGroups[id] = true;
    const visible = chosen.filter(
      (l) => s.overrides[l.id]?.visible ?? comp?.layerOverrides[l.id]?.visible ?? l.visible,
    );
    for (const l of visible.slice(0, -1)) {
      s.overrides[l.id] = { ...s.overrides[l.id], visible: false };
      s.useOriginalComposite = false;
    }
  }
  siblings.splice(
    0,
    siblings.length,
    ...siblings.flatMap((l) => (l === top ? [group] : selected.has(l.id) ? [] : [l])),
  );
  checkTreeBudget(m.layers);
}
function organize(doc: Doc, body: Organize, actor: Actor = 'user') {
  const m = doc.result.manifest,
    s = checkedState(m, body.state ?? doc.result.state),
    target = body.op === 'group' ? body.layer_ids[0] : body.layer_id,
    siblings = findParent(m.layers, target) ?? fail(400, '找不到指定的 PSD 圖層'),
    i = siblings.findIndex((l) => l.id === target),
    node = siblings[i];
  switch (body.op) {
    case 'group':
      groupLayers(m, s, siblings, body);
      break;
    case 'ungroup':
      if (node.kind !== 'group') fail(400, '請選取要解散的資料夾');
      siblings.splice(i, 1, ...(node.children ?? []));
      prune(m, s);
      break;
    case 'rename':
      node.name = body.name;
      break;
    case 'clip': {
      if (body.clipping && !i) fail(400, '最底層下方沒有剪裁基底');
      node.clipping = body.clipping;
      // A packed comp may override this property. Show the edit now, but keep the saved comp untouched.
      const current = s.overrides[node.id]?.clipping ?? activeComp(m, s)?.layerOverrides[node.id]?.clipping;
      if (current !== undefined && current !== body.clipping)
        s.overrides[node.id] = { ...s.overrides[node.id], clipping: body.clipping };
      s.useOriginalComposite = false;
      break;
    }
  }
  return save(doc, m, s, actor);
}
async function merge(doc: Doc, body: Merge, actor: Actor, signal?: AbortSignal) {
  requireAvailable(doc.h, actor, liveItem(doc.h, doc.item.id));
  const m = doc.result.manifest,
    state = checkedState(m, body.state ?? doc.result.state),
    plan = mergePlan(m, state, body),
    box = boundsOf(plan.render),
    id = `merged_${ulid()}`;
  let published = false;
  try {
    const baked =
      box.right > box.left && box.bottom > box.top
        ? await writeLayerAssets(doc.dir, id, await composeRaw(doc.dir, plan.render, box), box)
        : { bbox: box };
    plan.replace({
      id,
      kind: 'pixel',
      name: plan.name,
      visible: true,
      opacity: 1,
      fillOpacity: 1,
      blendMode: plan.blendMode,
      clipping: false,
      transparencyShapesLayer: true,
      blendClippedElements: true,
      ...baked,
    });
    prune(m, state);
    signal?.throwIfAborted();
    const result = save(doc, m, state, actor);
    published = true;
    collectMerged(doc.dir, m);
    return result;
  } finally {
    if (!published)
      for (const suffix of ['orig', 'proxy', 'thumb'])
        rmSync(psdAssetPath(doc.dir, `${id}_${suffix}.png`), { force: true });
  }
}
export async function renderJob<T>(h: WorkHandle, run: () => Promise<T>, signal?: AbortSignal) {
  h.pending++;
  try {
    return await psdJob(run, signal);
  } finally {
    h.pending--;
  }
}
async function materialize(
  doc: Doc,
  body: RequestOf<'materializePsd'>['body'],
  thumbs?: Thumbnails,
  actor: Actor = 'user',
  signal?: AbortSignal,
) {
  const {
    h,
    result: { manifest: m },
  } = doc;
  const state = checkedState(m, body.state ?? doc.result.state);
  const comps = [...m.layerComps, ...state.userComps];
  const ids = body.mode === 'canvas' ? [null] : (body.comp_ids ?? comps.map((c) => c.id));
  if (
    !ids.length ||
    ids.length > 32 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => id !== null && !comps.some((c) => c.id === id))
  )
    fail(400, '請選取 1 到 32 套不同的有效組合');
  if (ids.length * m.width * m.height > 128_000_000) fail(413, '批次平鋪超過 PSD 像素預算，請減少組合數');
  const dir = await mkdtemp(join(h.dir, '.materialize-'));
  try {
    const staged: { path: string; name: string }[] = [];
    for (const id of ids) {
      signal?.throwIfAborted();
      const view = id === null ? state : compState(state, id),
        name = comps.find((c) => c.id === view.activeCompId)?.name ?? '目前組合',
        path = join(dir, `${staged.length}.png`);
      await writeFile(path, await composePng(doc.dir, m, view));
      staged.push({ path, name });
    }
    signal?.throwIfAborted();
    const files: FileRecord[] = [];
    const items = withMessageFiles(h, (notify, pending) => {
      const source = current(doc, actor, 'place');
      return staged.map(({ path, name }) => {
        const s = new Step(h, actor, notify, 'place');
        const file = putFile(
          h,
          readFileSync(path),
          { kind: 'paste', clock: localClock() },
          { mime: 'image/png', ext: 'png', width: m.width, height: m.height },
          pending,
        );
        const { item } = placeItemInStep(s, file, {
          w: source.w,
          y: source.y,
          x: emptyRight(h, { ...source, h: (source.w * m.height) / m.width, rotation: 0 }, source),
          title: `${titleOf(source)} · ${name}`,
        });
        s.finish();
        files.push(file);
        return item;
      });
    });
    for (const file of files) thumbs?.enqueue(h, file);
    return { items };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export function readPsdDocument(h: WorkHandle, itemId: string, versionId?: string) {
  return document(h, liveItem(h, itemId), versionId).result;
}
export function psdSummary({ version_id, manifest: m, state: s, manifest_modified }: Doc['result']) {
  return {
    version_id,
    width: m.width,
    height: m.height,
    is_psb: m.isPsb,
    layer_count: Array.from(allLayers(m.layers)).length,
    active_comp_id: s.activeCompId,
    use_original_composite: s.useOriginalComposite,
    manifest_modified: !!manifest_modified,
    comps: [...m.layerComps, ...s.userComps].map(({ id, name, source }) => ({ id, name, source })),
  };
}
type Expected = { expected_version_id?: string; expected_updated_at?: string };
const stale = () => fail(409, 'PSD 已更新，請重新讀取後再試');
type PsdAction = 'edit' | 'place' | 'read';
function checkedItem(h: WorkHandle, id: string, actor: Actor, action: PsdAction, expected?: Expected) {
  if (action !== 'read') authorize(h, actor, action);
  const item = liveItem(h, id);
  if (expected?.expected_version_id !== undefined && expected.expected_version_id !== item.current_version_id) stale();
  if (
    expected?.expected_updated_at !== undefined &&
    !h.db
      .prepare('SELECT 1 FROM psd_documents WHERE version_id=? AND updated_at=?')
      .get(item.current_version_id, expected.expected_updated_at)
  )
    stale();
  if (action !== 'read') requireAvailable(h, actor, item);
  return item;
}
function editable(h: WorkHandle, id: string, actor: Actor, expected?: Expected) {
  return document(h, checkedItem(h, id, actor, 'edit', expected));
}
function current(d: Doc, actor: Actor, action: PsdAction) {
  return checkedItem(d.h, d.item.id, actor, action, {
    expected_version_id: d.result.version_id,
    expected_updated_at: d.result.updated_at,
  });
}
type StatePatch = Partial<PsdViewState>;
export function updatePsdState(
  h: WorkHandle,
  id: string,
  input: StatePatch | ((state: PsdViewState, manifest: PsdManifest) => StatePatch),
  actor: Actor = 'user',
  expected?: Expected,
) {
  const d = editable(h, id, actor, expected),
    { manifest, state } = d.result;
  const patch = typeof input === 'function' ? input(state, manifest) : input;
  const parsed = psdViewStateSchema.safeParse({ ...state, ...patch });
  if (!parsed.success) fail(400, 'PSD 狀態欄位無效');
  const next = checkedState(manifest, parsed.data);
  if (patch.useOriginalComposite === undefined && (patch.overrides || patch.activeCompId !== undefined))
    next.useOriginalComposite = false;
  return save(d, manifest, next, actor);
}
export function organizePsdDocument(h: WorkHandle, id: string, body: Organize, actor: Actor = 'user') {
  return organize(editable(h, id, actor, body), body, actor);
}
// A preceding render can merge/reset and remove assets while this request is queued.
// Keep the original target, but only render from the snapshot if its version and state stamp still match.
function renderDocument<T>(
  h: WorkHandle,
  id: string,
  actor: Actor,
  action: PsdAction,
  expected: Expected | undefined,
  signal: AbortSignal | undefined,
  run: (d: Doc) => Promise<T>,
) {
  const d = document(h, checkedItem(h, id, actor, action, expected));
  return renderJob(
    h,
    () => {
      current(d, actor, action);
      return run(d);
    },
    signal,
  );
}
export function mergePsdDocument(h: WorkHandle, id: string, body: Merge, actor: Actor = 'user', signal?: AbortSignal) {
  return renderDocument(h, id, actor, 'edit', body, signal, (d) => merge(d, body, actor, signal));
}
export function materializePsdDocument(
  h: WorkHandle,
  id: string,
  body: RequestOf<'materializePsd'>['body'],
  thumbs?: Thumbnails,
  actor: Actor = 'user',
  signal?: AbortSignal,
) {
  return renderDocument(h, id, actor, 'place', body, signal, (d) => materialize(d, body, thumbs, actor, signal));
}
export function resetPsdDocument(
  h: WorkHandle,
  id: string,
  actor: Actor = 'user',
  signal?: AbortSignal,
  expected?: Expected,
) {
  return renderDocument(h, id, actor, 'edit', expected, signal, async (d) => {
    const m = psdManifestSchema.parse(JSON.parse(d.initial));
    const state = initialPsdState(m);
    for (const l of allLayers(m.layers)) if (l.isRadioGroup) state.radioGroups[l.id] = true;
    signal?.throwIfAborted();
    const result = save(d, m, state, actor);
    collectMerged(d.dir, m);
    return result;
  });
}
export function psdRoutes(app: FastifyInstance, works: Catalog, thumbs: Thumbnails) {
  register(app, 'stackCanvasImages', ({ params, body }) => stackCanvasImages(works.get(params.id), body, thumbs));
  register(app, 'exportCanvasStack', async ({ params, body }, reply) => {
    const png = await exportCanvasStack(works.get(params.id), body);
    reply
      .type('image/png')
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="composition.png"');
    return png;
  });
  register(app, 'getPsdManifest', ({ params: p }) => readPsdDocument(works.get(p.id), p.item_id));
  register(app, 'patchPsdState', ({ params: p, body }) => {
    const { expected_version_id, expected_updated_at, ...patch } = body;
    const { version_id, state, updated_at } = updatePsdState(works.get(p.id), p.item_id, patch, 'user', {
      expected_version_id,
      expected_updated_at,
    });
    return { version_id, state, updated_at };
  });
  register(app, 'psdAsset', async ({ params: p }, reply) => {
    const h = works.get(p.id),
      row = h.db.prepare('SELECT manifest_json FROM psd_documents WHERE version_id=?').get(p.version_id);
    if (!row || !assetNames(psdManifestSchema.parse(JSON.parse(String(row.manifest_json)))).has(p.asset))
      fail(404, '找不到 PSD 資產');
    const path = psdAssetPath(psdDir(h.dir, p.version_id), p.asset);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) fail(404, '找不到 PSD 資產');
    reply.type('image/png').header('Cache-Control', 'private, max-age=31536000, immutable');
    return readFile(path);
  });
  register(app, 'exportPsdPng', ({ params: p, body }, reply) => {
    const h = works.get(p.id);
    return renderDocument(h, p.item_id, 'user', 'read', body, undefined, async (d) => {
      const m = d.result.manifest,
        state = checkedState(m, body?.state ?? d.result.state);
      const png = await composePng(d.dir, m, body?.comp_id ? compState(state, body.comp_id) : state);
      reply
        .type('image/png')
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', 'attachment; filename="composition.png"');
      return png;
    });
  });
  register(app, 'materializePsd', ({ params: p, body }) =>
    materializePsdDocument(works.get(p.id), p.item_id, body, thumbs),
  );
  register(app, 'mergePsdLayers', ({ params: p, body }) => mergePsdDocument(works.get(p.id), p.item_id, body));
  register(app, 'organizePsdLayers', ({ params: p, body }) => organizePsdDocument(works.get(p.id), p.item_id, body));
  register(app, 'resetPsd', ({ params: p, body }) =>
    resetPsdDocument(works.get(p.id), p.item_id, 'user', undefined, body),
  );
}
