import { z } from 'zod';
import { seqSchema, workSummaryEventSchema } from '../events.js';
import { id } from '../schemas/common.js';
import { threadSummarySchema } from '../schemas/discussion.js';
import { permissionRequestSchema } from '../schemas/permission.js';
import { validateStrokeData } from '../schemas/stroke.js';
import { imageLayerSchema, itemSchema, versionSchema } from '../schemas/item.js';
import { agentSchema, sessionSchema, workSchema, workSummarySchema } from '../schemas/work.js';
import { emptyRequest, endpoint, idRequest, okResponse } from './base.js';

const currentVersion = versionSchema
  .pick({
    blob_sha: true,
    poster_sha: true,
    media_json: true,
    mime: true,
    num: true,
    width: true,
    height: true,
    created_by: true,
  })
  .extend({ downloadable: z.boolean().optional() });
const itemSummary = z
  .strictObject(itemSchema.shape)
  .omit({ created_at: true, updated_at: true, archived_at: true, work_id: true })
  .extend({ current_version: currentVersion.nullable() })
  .superRefine(validateStrokeData);
const snapshot = z.strictObject({
  work: workSchema,
  agents: z.array(agentSchema),
  sessions: z.array(sessionSchema),
  threads: z.array(threadSummarySchema),
  permissions: z.array(permissionRequestSchema),
  items: z.array(itemSummary),
  layers: z.array(imageLayerSchema),
  seq: seqSchema,
});
const listRequest = z.strictObject({ query: z.strictObject({ archived: z.literal('1').optional() }).optional() });
const createBody = workSchema.pick({ title: true }).extend({ copy_settings_from: id }).partial();
const patchBody = workSchema
  .pick({ title: true, viewport_json: true, background_json: true })
  .partial()
  .refine((b) => Object.values(b).some((value) => value !== undefined), 'Provide at least one work setting');

export const workEndpoints = {
  listWorks: endpoint('GET', '/api/works', listRequest, z.array(workSummarySchema)),
  createWork: endpoint('POST', '/api/works', z.strictObject({ body: createBody }), workSchema),
  getWork: endpoint('GET', '/api/works/:id', idRequest, snapshot),
  patchWork: endpoint('PATCH', '/api/works/:id', idRequest.extend({ body: patchBody }), workSchema),
  archiveWork: endpoint('POST', '/api/works/:id/archive', idRequest, workSchema),
  restoreWork: endpoint('POST', '/api/works/:id/restore', idRequest, workSchema),
  revealWork: endpoint('POST', '/api/works/:id/reveal', idRequest, okResponse),
  answerPermission: endpoint(
    'POST',
    '/api/works/:id/permissions/:request_id',
    idRequest.extend({
      params: idRequest.shape.params.extend({ request_id: permissionRequestSchema.shape.id }),
      body: z.strictObject({
        option_id: permissionRequestSchema.shape.choice.unwrap(),
        value: z.string().max(16384).optional(),
      }),
    }),
    permissionRequestSchema,
  ),
  globalEvents: endpoint('GET', '/api/events', emptyRequest, workSummaryEventSchema),
};
