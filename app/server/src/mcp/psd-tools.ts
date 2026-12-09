import { z } from 'zod';
import { ulid } from 'ulid';
import {
  psdKeySchema as key,
  psdViewStateSchema,
  rest,
  type Actor,
  type PsdManifest,
  type PsdViewState,
  type PsdLayerNode,
} from '@sakkan/shared';
import { allLayers, effectiveLayers } from '../blobs/psd-composite.js';
import type { Thumbnails } from '../blobs/store.js';
import { canvasBlendMode } from '../db/canvas.js';
import { liveItem } from '../db/item-writes.js';
import { authorize } from '../db/permissions.js';
import { createCompareCard } from '../http/compare-card.js';
import {
  materializePsdDocument,
  mergePsdDocument,
  organizePsdDocument,
  psdSummary,
  readPsdDocument,
  resetPsdDocument,
  updatePsdState,
} from '../http/psd-routes.js';
import { stackCanvasImages } from '../http/psd-stack.js';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { id, label, result, type Tool } from './tools.js';

const stateSchema = psdViewStateSchema.shape;
const patchState = z.strictObject({
  op: z.literal('patch_state'),
  active_comp_id: stateSchema.activeCompId.optional(),
  use_original_composite: z.boolean().optional(),
  overrides: z.record(key, stateSchema.overrides.valueType.nullable()).optional(),
  replace_overrides: z.boolean().optional(),
  radio_groups: stateSchema.radioGroups.optional(),
  user_comps: stateSchema.userComps.optional(),
});
const organize = rest.organizePsdLayers.request.shape.body.options;
const mergeBody = rest.mergePsdLayers.request.shape.body;
const materializeBody = rest.materializePsd.request.shape.body;
const action = z.discriminatedUnion('op', [
  patchState,
  z.strictObject({ op: z.literal('save_comp'), name: label, comp_id: key.optional() }),
  z.strictObject({ op: z.literal('delete_comp'), comp_id: key }),
  organize[0].omit({ state: true }),
  organize[1].omit({ state: true }),
  organize[2].omit({ state: true }),
  organize[3].omit({ state: true }),
  z
    .strictObject({
      op: z.literal('merge'),
      mode: z
        .enum(['merge-up', 'merge-down', 'merge-group', 'merge-selected', 'merge-visible'])
        .describe(
          'merge-up / merge-down / merge-group require layer_id (omit layer_ids); merge-selected requires layer_ids with >=2 distinct IDs (omit layer_id); merge-visible omits both.',
        ),
      layer_id: key
        .optional()
        .describe('Required for mode="merge-up", "merge-down", or "merge-group"; omit for other merge modes.'),
      layer_ids: key
        .array()
        .optional()
        .describe('Required for mode="merge-selected" (>=2 distinct layer IDs); omit for other merge modes.'),
    })
    .describe(
      'Merge PSD layers: pass layer_id for merge-up/merge-down/merge-group, layer_ids (>=2 distinct IDs) for merge-selected, or neither for merge-visible.',
    ),
  z.strictObject({ op: z.literal('reset') }),
  z.strictObject({
    op: z.literal('materialize'),
    mode: z.enum(['canvas', 'tile-comps']).default('canvas'),
    comp_ids: materializeBody.options[1].shape.comp_ids,
  }),
]);
function nodeFields(n: PsdLayerNode, e: PsdLayerNode, s: PsdViewState) {
  return {
    id: n.id,
    name: n.name,
    kind: n.kind,
    visible: n.visible,
    effective_visible: e.visible,
    opacity: n.opacity,
    effective_opacity: e.opacity,
    fill_opacity: n.fillOpacity,
    effective_fill_opacity: e.fillOpacity,
    blend_mode: n.blendMode,
    effective_blend_mode: e.blendMode,
    clipping: n.clipping,
    effective_clipping: e.clipping,
    is_radio_group: s.radioGroups[n.id] ?? n.isRadioGroup ?? false,
    has_mask: !!(n.mask || n.realMask || n.vectorMaskPaths),
    bbox: n.bbox,
  };
}
type Node = ReturnType<typeof nodeFields> & { children: Node[] };
function inspect(h: WorkHandle, itemId: string) {
  const { version_id, manifest: m, state, manifest_modified } = readPsdDocument(h, itemId);
  const tree = (base: PsdLayerNode[], effective: PsdLayerNode[]): Node[] =>
    base.map((n, i) => ({
      ...nodeFields(n, effective[i], state),
      children: tree(n.children ?? [], effective[i].children ?? []),
    }));
  return {
    item_id: itemId,
    version_id,
    width: m.width,
    height: m.height,
    is_psb: m.isPsb,
    manifest_modified: !!manifest_modified,
    capabilities: m.capabilitiesReport,
    state,
    layer_comps: [...m.layerComps, ...state.userComps],
    layers: tree(m.layers, effectiveLayers(m, state)),
  };
}
function patchFields(s: PsdViewState, a: z.infer<typeof patchState>, m: PsdManifest) {
  const patch: Partial<PsdViewState> = {};
  if (a.replace_overrides || a.overrides) {
    const next = a.replace_overrides ? {} : { ...s.overrides };
    const exclusive = new Map<string, PsdLayerNode[]>();
    for (const g of allLayers(m.layers))
      if (a.radio_groups?.[g.id] ?? s.radioGroups[g.id] ?? g.isRadioGroup)
        for (const c of g.children ?? []) exclusive.set(c.id, g.children!);
    const edits = Object.entries(a.overrides ?? {});
    for (const [id, o] of edits) {
      if (o === null) delete next[id];
      else next[id] = { ...next[id], ...o };
    }
    // The last explicitly enabled child wins; preserve unrelated sparse properties on every sibling.
    for (const [id, o] of edits)
      if (o?.visible && exclusive.has(id)) {
        for (const c of exclusive.get(id)!) next[c.id] = { ...next[c.id], visible: c.id === id };
      }
    patch.overrides = next;
  }
  if (a.radio_groups) patch.radioGroups = { ...s.radioGroups, ...a.radio_groups };
  if (a.user_comps) patch.userComps = a.user_comps;
  if (a.active_comp_id !== undefined) patch.activeCompId = a.active_comp_id;
  if (a.use_original_composite !== undefined) patch.useOriginalComposite = a.use_original_composite;
  if (!Object.keys(patch).length) fail(400, '請指定要修改的 PSD 狀態');
  return patch;
}
type StateAction = Extract<z.infer<typeof action>, { op: 'patch_state' | 'save_comp' | 'delete_comp' }>;
function statePatch(s: PsdViewState, a: StateAction, m: PsdManifest): Partial<PsdViewState> {
  if (a.op === 'patch_state') return patchFields(s, a, m);
  const active = [...m.layerComps, ...s.userComps].find((c) => c.id === s.activeCompId);
  const layerOverrides = { ...active?.layerOverrides };
  for (const [id, patch] of Object.entries(s.overrides)) layerOverrides[id] = { ...layerOverrides[id], ...patch };
  if (a.op === 'save_comp') {
    const existing = s.userComps.find((c) => c.id === a.comp_id);
    const comp = {
      id: existing?.id ?? `comp_${ulid()}`,
      name: a.name,
      source: 'sakkan-user' as const,
      layerOverrides,
    };
    return {
      userComps: existing ? s.userComps.map((c) => (c === existing ? comp : c)) : [...s.userComps, comp],
      activeCompId: comp.id,
      overrides: {},
    };
  }
  if (!s.userComps.some((c) => c.id === a.comp_id)) fail(400, '只能刪除現有的自訂 PSD 組合');
  return {
    userComps: s.userComps.filter((c) => c.id !== a.comp_id),
    ...(s.activeCompId === a.comp_id && { activeCompId: null, overrides: layerOverrides }),
  };
}
async function edit(
  h: WorkHandle,
  item: string,
  actor: Actor,
  a: z.infer<typeof action>,
  thumbs?: Thumbnails,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (a.op === 'materialize') {
    const { op: _, ...fields } = a;
    const body = materializeBody.safeParse(fields);
    if (!body.success) fail(400, 'comp_ids 只適用於平鋪組合');
    return materializePsdDocument(h, item, body.data, thumbs, actor, signal);
  }
  let updated: ReturnType<typeof readPsdDocument>;
  switch (a.op) {
    case 'patch_state':
    case 'save_comp':
    case 'delete_comp':
      updated = updatePsdState(h, item, (state, manifest) => statePatch(state, a, manifest), actor);
      break;
    case 'reset':
      updated = await resetPsdDocument(h, item, actor, signal);
      break;
    case 'merge': {
      const { op: _, mode, ...target } = a;
      const body = mergeBody.safeParse({ op: mode, ...target });
      if (!body.success)
        fail(400, '合併請依模式指定一個 layer_id、至少兩個不同的 layer_ids，或不指定圖層（merge-visible）');
      updated = await mergePsdDocument(h, item, body.data, actor, signal);
      break;
    }
    default:
      updated = organizePsdDocument(h, item, a, actor);
  }
  return { ...psdSummary(updated), state: updated.state };
}
const stack = rest.stackCanvasImages.request.shape.body;
const stackGroupBlend = z.enum(['pass through', ...canvasBlendMode.options]);
const stackOverride = z.strictObject({
  hidden: z.boolean().optional(),
  opacity: z.number().min(0).max(1).optional(),
  blend_mode: canvasBlendMode.optional().describe('Layer blend mode override for this item.'),
  clipping: z.boolean().optional(),
  group_hidden: z.boolean().optional(),
  group_opacity: z.number().min(0).max(1).optional(),
  group_blend_mode: stackGroupBlend
    .optional()
    .describe('Folder blend mode override ("pass through" or any canvas layer blend mode).'),
});
export function psdTools(tool: Tool, h: WorkHandle, thumbs?: Thumbnails) {
  tool(
    'inspect_psd',
    'Inspect the current native PSD/PSB version: nested layer IDs, base and effective settings, masks, comps and saved state. Available at all permissions.',
    { item_id: id },
    ({ item_id }) => result(inspect(h, item_id)),
  );
  tool(
    'edit_psd',
    'Edit an unlocked PSD/PSB using IDs from inspect_psd. patch_state merges per-layer overrides (null clears a layer; replace_overrides replaces the map). Save/delete user comps, group/ungroup, rename, clip, merge, materialize PNGs or reset to the imported tree. Requires edit or full permission.',
    { item_id: id, action },
    async ({ item_id, action }, actor, signal) => result(await edit(h, item_id, actor, action, thumbs, signal)),
  );
  tool(
    'stack_canvas_images',
    'Composite canvas images in stacking order. Flatten to PNG or pack layers, folders and comps into a native PSD. Bounds use the base image or their union. Optional overrides map item IDs to per-layer/folder visibility, opacity, clipping, and blend_mode/group_blend_mode. Replacing sources requires full permission and is one undo step.',
    {
      ...stack.shape,
      overrides: z
        .record(id, stackOverride)
        .optional()
        .describe('Optional per-item temporary layer/folder style overrides keyed by item_id.'),
      mode: stack.shape.mode.default('flatten'),
    },
    async (body, actor, signal) => result(await stackCanvasImages(h, body, thumbs, actor, signal)),
  );
  tool(
    'create_compare_card',
    'Place an interactive image comparison card. Each side defaults to its current version; specify version IDs to compare versions of one item. Requires edit or full permission.',
    {
      left_item_id: id,
      right_item_id: id,
      left_version_id: id.optional(),
      right_version_id: id.optional(),
      anchor_item_id: id.optional(),
      title: label.optional(),
    },
    async ({ left_item_id, right_item_id, left_version_id, right_version_id, ...options }, actor, signal) => {
      authorize(h, actor, 'place');
      const side = (item_id: string, version?: string) => ({
        item_id,
        version_id: version ?? liveItem(h, item_id).current_version_id ?? fail(400, '對比物件缺少目前版本，請指定版本'),
      });
      return result(
        await createCompareCard(
          h,
          { ...options, left: side(left_item_id, left_version_id), right: side(right_item_id, right_version_id) },
          thumbs,
          actor,
          signal,
        ),
      );
    },
  );
}
