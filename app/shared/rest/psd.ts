import { z } from 'zod';
import { endpoint, idRequest, itemRequest, itemPath } from './base.js';
import { id, label } from '../schemas/common.js';
import { itemSchema, versionSchema } from '../schemas/item.js';
import { psdAssetNameSchema, psdManifestSchema, psdKeySchema, psdViewStateSchema } from '../schemas/psd.js';
const path = `${itemPath}/psd` as const;
const stamp = z.string().min(1).max(64);
const expected = { expected_version_id: id.optional(), expected_updated_at: stamp.optional() };
const stateResult = z.strictObject({ version_id: id, state: psdViewStateSchema, updated_at: stamp.optional() });
const result = stateResult.extend({ manifest: psdManifestSchema, manifest_modified: z.literal(true).optional() });
const bytes = z.instanceof(Uint8Array).refine((b) => b.byteLength > 0);
const state = { state: psdViewStateSchema.optional(), ...expected };
const target = psdKeySchema;
const stackOverride = z.strictObject({
  hidden: z.boolean().optional(),
  opacity: z.number().min(0).max(1).optional(),
  blend_mode: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'Layer blend mode (normal, multiply, screen, overlay, darken, lighten, color dodge, color burn, hard light, soft light, difference, exclusion, hue, saturation, color, luminosity).',
    ),
  clipping: z.boolean().optional(),
  group_hidden: z.boolean().optional(),
  group_opacity: z.number().min(0).max(1).optional(),
  group_blend_mode: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('Folder blend mode (pass through or any canvas layer blend mode).'),
});
const merge = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['merge-up', 'merge-down', 'merge-group']), layer_id: target, ...state }),
  z.strictObject({
    op: z.literal('merge-selected'),
    layer_ids: target
      .array()
      .min(2)
      .max(4096)
      .refine((ids) => new Set(ids).size === ids.length),
    ...state,
  }),
  z.strictObject({ op: z.literal('merge-visible'), ...state }),
]);
const organize = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('group'),
    layer_ids: target
      .array()
      .min(1)
      .max(4096)
      .refine((ids) => new Set(ids).size === ids.length),
    name: label.optional(),
    radio: z.boolean().default(false),
    ...state,
  }),
  z.strictObject({ op: z.literal('ungroup'), layer_id: target, ...state }),
  z.strictObject({ op: z.literal('rename'), layer_id: target, name: label, ...state }),
  z.strictObject({ op: z.literal('clip'), layer_id: target, clipping: z.boolean(), ...state }),
]);
const stack = z.strictObject({
  item_ids: id
    .array()
    .min(2)
    .max(64)
    .refine((ids) => new Set(ids).size === ids.length),
  bounds: z.enum(['base', 'union']).default('base'),
  overrides: z.record(id, stackOverride).optional(),
});
export const psdEndpoints = {
  stackCanvasImages: endpoint(
    'POST',
    '/api/works/:id/psd/stack',
    idRequest.extend({
      body: stack.extend({
        mode: z.enum(['psd', 'flatten']),
        replace: z.boolean().default(false),
        title: label.optional(),
      }),
    }),
    z.strictObject({ item: itemSchema, version: versionSchema, archived_ids: id.array() }),
  ),
  exportCanvasStack: endpoint('POST', '/api/works/:id/psd/stack-export', idRequest.extend({ body: stack }), bytes),
  getPsdManifest: endpoint('GET', path, itemRequest, result),
  patchPsdState: endpoint(
    'PATCH',
    `${path}/state`,
    itemRequest.extend({
      body: psdViewStateSchema
        .partial()
        .extend(expected)
        .refine(
          (s) => Object.keys(s).some((k) => k !== 'expected_version_id' && k !== 'expected_updated_at'),
          'Provide at least one PSD state field',
        ),
    }),
    stateResult,
  ),
  psdAsset: endpoint(
    'GET',
    '/api/works/:id/psd-assets/:version_id/:asset',
    idRequest.extend({ params: idRequest.shape.params.extend({ version_id: id, asset: psdAssetNameSchema }) }),
    bytes,
  ),
  exportPsdPng: endpoint(
    'POST',
    `${path}/export-png`,
    itemRequest.extend({ body: z.strictObject({ ...state, comp_id: target.optional() }).optional() }),
    bytes,
  ),
  materializePsd: endpoint(
    'POST',
    `${path}/materialize`,
    itemRequest.extend({
      body: z.discriminatedUnion('mode', [
        z.strictObject({ mode: z.literal('canvas'), ...state }),
        z.strictObject({ mode: z.literal('tile-comps'), comp_ids: target.array().min(1).max(32).optional(), ...state }),
      ]),
    }),
    z.strictObject({ items: itemSchema.array() }),
  ),
  mergePsdLayers: endpoint('POST', `${path}/merge`, itemRequest.extend({ body: merge }), result),
  organizePsdLayers: endpoint('POST', `${path}/organize`, itemRequest.extend({ body: organize }), result),
  resetPsd: endpoint(
    'POST',
    `${path}/reset`,
    itemRequest.extend({ body: z.strictObject(expected).optional() }),
    result,
  ),
};
