import { z } from 'zod';
import { id, label, timestamp } from './schemas/common.js';
import { imageLayerSchema, itemSchema, versionSchema } from './schemas/item.js';
import { messageSchema, messageStatus, threadSummarySchema } from './schemas/discussion.js';
import { agentSchema, sessionSchema, workSchema, workSummarySchema } from './schemas/work.js';
import { permissionRequestSchema } from './schemas/permission.js';
import { threadProgressSchema } from './schemas/progress.js';

import { historyStepSchema } from './schemas/history.js';
export const agentStatusSchema = z.strictObject({
  agent_id: id,
  state: z.enum(['working', 'idle']),
  text: label.optional(),
});
export const agentCursorDrawingSchema = z.strictObject({
  item_id: id,
  stroke_ids: z.array(id).min(1).max(64),
  note_id: id.optional(),
});
export const agentCursorSchema = z.strictObject({
  agent_id: id,
  author: label.optional(),
  thread_id: id.optional(),
  phase: z.enum(['move', 'act', 'hide']),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  item_id: id.optional(),
  label: label.optional(),
  drawing: agentCursorDrawingSchema.optional(),
});
export type AgentCursorPayload = z.infer<typeof agentCursorSchema>;
export const seqSchema = z.int().nonnegative();
function event<const T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({ type: z.literal(type), seq: seqSchema, payload });
}
export const eventSchema = z.discriminatedUnion('type', [
  event('work.updated', workSchema),
  event('permission.created', permissionRequestSchema),
  event('permission.updated', permissionRequestSchema),
  event('item.created', itemSchema),
  event('item.updated', itemSchema),
  event('item.archived', itemSchema),
  event('item.restored', itemSchema),
  event('version.created', versionSchema),
  event('version.updated', versionSchema),
  event('layer.created', imageLayerSchema),
  event('layer.updated', imageLayerSchema),
  event('layer.archived', imageLayerSchema),
  event('layer.restored', imageLayerSchema),
  event('thread.updated', threadSummarySchema),
  event('thread.progress', threadProgressSchema),
  event('message.created', messageSchema),
  event('message.status', z.strictObject({ id, status: messageStatus })),
  event('session.updated', sessionSchema),
  event('agent.updated', agentSchema),
  event('agent.status', agentStatusSchema),
  event('agent.cursor', agentCursorSchema),
  event('history.updated', historyStepSchema),
  event('snapshot.reset', z.strictObject({})),
]);
export const workSummaryEventSchema = z.strictObject({ type: z.literal('work.summary'), payload: workSummarySchema });
export type CanvasEvent = z.infer<typeof eventSchema>;
export const eventNames = eventSchema.options.map((schema) => schema.shape.type.value);

// SQL adapters decode JSON columns before validation; keep type/payload correlated.
export const eventRowSchema = z
  .strictObject({
    seq: seqSchema,
    work_id: id,
    type: z.enum(eventNames),
    payload_json: z.json(),
    created_at: timestamp,
  })
  .refine((row) => eventSchema.safeParse({ type: row.type, seq: row.seq, payload: row.payload_json }).success, {
    message: 'Invalid event payload',
    path: ['payload_json'],
  });
export type EventRow = z.infer<typeof eventRowSchema>;
