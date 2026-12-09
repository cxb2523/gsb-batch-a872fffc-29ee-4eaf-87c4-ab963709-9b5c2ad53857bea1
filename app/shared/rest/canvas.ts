import { z } from 'zod';
import {
  AVATAR_TARGETS,
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_USER_NAME,
  MAX_AVATAR_BYTES,
  PSD_MAX_MB_RANGE,
} from '../constants.js';
import { seqSchema, eventSchema } from '../events.js';
import { layerChangesSchema } from '../image-layers.js';
import { historyStepSchema } from '../schemas/history.js';
import { inputOverridesPatchSchema, inputOverridesSchema } from '../schemas/inputs.js';
import { id, label } from '../schemas/common.js';
import { imageLayerSchema, itemSchema, versionSchema } from '../schemas/item.js';
import { validateStrokeData } from '../schemas/stroke.js';
import { emptyRequest, endpoint, idRequest, itemPath, itemRequest, okResponse } from './base.js';

const itemFields = z
  .strictObject(itemSchema.shape)
  .pick({
    x: true,
    y: true,
    w: true,
    h: true,
    rotation: true,
    z: true,
    parent_id: true,
    hidden: true,
    locked: true,
    data_json: true,
  })
  .partial();
const createItem = itemFields.extend({ kind: itemSchema.shape.kind }).superRefine(validateStrokeData);
const patchItem = itemFields
  .extend({
    rev: itemSchema.shape.rev,
    title: label.optional(),
    current_version_id: itemSchema.shape.current_version_id.optional(),
  })
  .refine(({ rev, ...changes }) => Object.values(changes).some((value) => value !== undefined));
const seqParam = z.union([seqSchema, z.string().regex(/^\d+$/).transform(Number).pipe(seqSchema)]);
const eventsRequest = idRequest.extend({
  query: z.strictObject({ after: seqParam.optional() }).optional(),
  headers: z.strictObject({ 'last-event-id': seqParam.optional() }).optional(),
});
const historyResult = z.strictObject({ applied: z.boolean(), seq: seqSchema });
const historyErrors = { 409: z.strictObject({ reason: z.string(), conflict_id: id.optional() }) };
const itemIds = idRequest.extend({ body: z.strictObject({ item_ids: z.array(id) }) });
const historyPath = '/api/works/:id/history' as const;
const historyRequest = idRequest.extend({ params: idRequest.shape.params.extend({ history_id: id }) });
const snap = z.strictObject({ guides: z.boolean(), grid: z.boolean() });
function integerSetting(label: string, min: number, max: number) {
  const error = `${label}須為 ${min}～${max} 的整數`;
  return z.int({ error }).min(min, error).max(max, error);
}
const avatarTarget = z.enum(AVATAR_TARGETS);
const avatarFile = z.string().regex(/^[a-z0-9_-]+\.png$/i);
const avatarPath = '/api/settings/avatars' as const;
const avatarRequest = z.strictObject({ params: z.strictObject({ target: avatarTarget }) });
const bytes = z.instanceof(Uint8Array).refine((b) => b.byteLength > 0);
const settingFields = z.strictObject({
  user_name: z.string().trim().min(1, '名稱不能空白').max(30, '名稱最多 30 個字'),
  avatars: z.partialRecord(avatarTarget, avatarFile),
  new_mark: z.enum(['click', 'seen']),
  bubble_scale: integerSetting('氣泡大小', 50, 400),
  ui_scale: integerSetting('介面縮放', 50, 400),
  agent_cursor: z.boolean(),
  psd_max_mb: integerSetting('PSD 解析上限', PSD_MAX_MB_RANGE.min, PSD_MAX_MB_RANGE.max),
  inputs: inputOverridesSchema.optional(),
  snap: snap.optional(),
});
const settings = settingFields.extend({
  user_name: settingFields.shape.user_name.default(DEFAULT_USER_NAME),
  avatars: settingFields.shape.avatars.default({}),
  bubble_scale: settingFields.shape.bubble_scale.default(DEFAULT_DISPLAY_SETTINGS.bubble_scale),
  ui_scale: settingFields.shape.ui_scale.default(DEFAULT_DISPLAY_SETTINGS.ui_scale),
  agent_cursor: settingFields.shape.agent_cursor.default(DEFAULT_DISPLAY_SETTINGS.agent_cursor),
  psd_max_mb: settingFields.shape.psd_max_mb.default(DEFAULT_DISPLAY_SETTINGS.psd_max_mb),
});
const hasChanges = (patch: object) => Object.values(patch).some((value) => value !== undefined);
const settingsPatch = settingFields
  .omit({ avatars: true })
  .partial()
  .extend({
    snap: snap
      .partial()
      .refine((part) => part.guides !== undefined || part.grid !== undefined)
      .optional(),
    // An empty array unbinds an action; null restores its defaults. Omitted IDs are untouched.
    inputs: inputOverridesPatchSchema.optional(),
  })
  .refine(hasChanges);
export function mergeSettings(current: z.infer<typeof settings>, patch: z.infer<typeof settingsPatch>) {
  const { snap, inputs: inputPatch, ...fields } = patch;
  const next = { ...current };
  if (fields.user_name !== undefined) next.user_name = fields.user_name;
  if (fields.new_mark !== undefined) next.new_mark = fields.new_mark;
  if (fields.bubble_scale !== undefined) next.bubble_scale = fields.bubble_scale;
  if (fields.ui_scale !== undefined) next.ui_scale = fields.ui_scale;
  if (fields.agent_cursor !== undefined) next.agent_cursor = fields.agent_cursor;
  if (fields.psd_max_mb !== undefined) next.psd_max_mb = fields.psd_max_mb;
  if (snap) next.snap = { guides: true, grid: false, ...current.snap, ...snap };
  if (inputPatch) {
    const inputs = new Map(Object.entries(current.inputs ?? {}));
    for (const [id, bindings] of Object.entries(inputPatch)) {
      if (bindings === null) inputs.delete(id);
      else inputs.set(id, bindings);
    }
    next.inputs = Object.fromEntries(inputs);
  }
  return next;
}
const layerPath = '/api/works/:id/layers/:layer_id' as const;
const layerRequest = idRequest.extend({ params: idRequest.shape.params.extend({ layer_id: id }) });
const layerPatch = layerChangesSchema.omit({ archived_at: true }).refine((b) => Object.keys(b).length > 0);
const groupPath = '/api/works/:id/groups' as const;
const groupRequest = idRequest.extend({ params: idRequest.shape.params.extend({ group_id: id }) });
const revision = z.strictObject({ item_id: id, rev: itemSchema.shape.rev });
const distinct = (ids: string[]) => new Set(ids).size === ids.length;
const groupBody = z.strictObject({ item_ids: z.array(id).min(1).refine(distinct), title: label.optional() });
const batchRequest = <T extends typeof revision>(item: T) =>
  idRequest.extend({
    body: z.strictObject({
      items: z
        .array(item)
        .min(1)
        .refine((items) => distinct(items.map((i) => i.item_id))),
    }),
  });
const items = z.array(itemSchema);
const stateConflict = z.strictObject({ reason: z.string() });
const batchErrors = { 409: z.union([z.strictObject({ latest: items }), stateConflict]) };
export const canvasEndpoints = {
  patchLayer: endpoint('PATCH', layerPath, layerRequest.extend({ body: layerPatch }), imageLayerSchema),
  archiveLayer: endpoint('DELETE', layerPath, layerRequest, imageLayerSchema),
  composeLayers: endpoint('POST', `${itemPath}/layers/compose`, itemRequest, versionSchema),
  getSettings: endpoint('GET', '/api/settings', emptyRequest, settings.extend({ debug: z.literal(true).optional() })),
  patchSettings: endpoint('PATCH', '/api/settings', emptyRequest.extend({ body: settingsPatch }), settings),
  // The multipart `file` part is decoded to bytes before request validation.
  uploadAvatar: endpoint(
    'POST',
    `${avatarPath}/:target`,
    avatarRequest.extend({ body: bytes.refine((b) => b.byteLength <= MAX_AVATAR_BYTES) }),
    settings,
  ),
  deleteAvatar: endpoint('DELETE', `${avatarPath}/:target`, avatarRequest, settings),
  avatarFile: endpoint(
    'GET',
    `${avatarPath}/:file`,
    z.strictObject({ params: z.strictObject({ file: avatarFile }) }),
    bytes,
  ),
  putPresence: endpoint(
    'PUT',
    '/api/works/:id/presence',
    itemIds.extend({
      body: itemIds.shape.body.extend({
        visible_item_ids: z.array(id).optional(),
        viewport: z
          .strictObject({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })
          .optional(),
      }),
    }),
    okResponse,
  ),
  markSeen: endpoint('POST', '/api/works/:id/items/seen', itemIds, okResponse),
  listHistory: endpoint(
    'GET',
    historyPath,
    idRequest.extend({
      query: z
        .strictObject({ before: id.optional(), limit: seqParam.pipe(z.int().min(1).max(100)).optional() })
        .optional(),
    }),
    z.array(historyStepSchema),
  ),
  revert: {
    ...endpoint('POST', `${historyPath}/:history_id/revert`, historyRequest, historyResult),
    errors: historyErrors,
  },
  reapply: {
    ...endpoint('POST', `${historyPath}/:history_id/reapply`, historyRequest, historyResult),
    errors: historyErrors,
  },
  createItem: endpoint('POST', '/api/works/:id/items', idRequest.extend({ body: createItem }), itemSchema),
  patchItem: {
    ...endpoint('PATCH', itemPath, itemRequest.extend({ body: patchItem }), itemSchema),
    errors: { 409: z.union([z.strictObject({ latest: itemSchema }), stateConflict]) },
  },
  archiveItem: endpoint('DELETE', itemPath, itemRequest, itemSchema),
  restoreItem: endpoint('POST', `${itemPath}/restore`, itemRequest, itemSchema),
  createGroup: endpoint('POST', groupPath, idRequest.extend({ body: groupBody }), itemSchema),
  ungroup: endpoint('POST', `${groupPath}/:group_id/ungroup`, groupRequest, items),
  arrangeGroup: {
    ...endpoint('POST', `${groupPath}/:group_id/arrange`, groupRequest, items),
    errors: { 409: z.strictObject({ reason: z.string() }) },
  },
  moveItems: {
    ...endpoint(
      'POST',
      '/api/works/:id/items/move',
      batchRequest(revision.extend({ x: itemSchema.shape.x, y: itemSchema.shape.y })),
      items,
    ),
    errors: batchErrors,
  },
  archiveItems: {
    ...endpoint('POST', '/api/works/:id/items/archive', batchRequest(revision), items),
    errors: batchErrors,
  },
  undo: { ...endpoint('POST', '/api/works/:id/undo', idRequest, historyResult), errors: historyErrors },
  redo: { ...endpoint('POST', '/api/works/:id/redo', idRequest, historyResult), errors: historyErrors },
  // A streamed response validates one SSE data frame at a time.
  events: endpoint('GET', '/api/works/:id/events', eventsRequest, eventSchema),
};
