import { z } from 'zod';
import { mediaContextSchema } from '../media.js';
import { MESSAGE_STATUSES, SELECTION_KINDS } from '../constants.js';
import { id, label, normRect, sha, timestamp, timestamps, worldRect } from './common.js';

export const threadSchema = z.strictObject({
  id,
  work_id: id,
  session_id: id,
  anchor_x: z.number(),
  anchor_y: z.number(),
  anchor_item_id: id.nullable(),
  anchor_u: z.number().nullable(),
  anchor_v: z.number().nullable(),
  unread: z.boolean(),
  hidden: z.boolean(),
  ...timestamps,
});
export type Thread = z.infer<typeof threadSchema>;

export const MESSAGE_PREVIEW_LENGTH = 80;
export const threadSummarySchema = threadSchema.extend({
  agent_id: id,
  last_user_message_at: timestamp,
  last_message: z.strictObject({
    role: z.enum(['user', 'agent']),
    text: z.string().refine((s) => Array.from(s).length <= MESSAGE_PREVIEW_LENGTH),
    created_at: timestamp,
  }),
  state: z.enum(['waiting', 'working', 'asking', 'replied', 'resolved', 'skipped']),
  working_since: timestamp.nullable(),
});
export type ThreadSummary = z.infer<typeof threadSummarySchema>;

export { label as labelSchema };
// A body may start with Markdown indentation and end with significant newlines.
export const messageTextSchema = z.string().refine((s) => s.trim().length > 0, '正文不能空白');
const messageFields = { id, thread_id: id, author: label.nullable(), text: messageTextSchema, created_at: timestamp };
export const messageStatus = z.enum(MESSAGE_STATUSES);
export const messageSchema = z.discriminatedUnion('role', [
  z.strictObject({
    ...messageFields,
    role: z.literal('user'),
    status: messageStatus,
    claimed_at: timestamp.nullable(),
  }),
  z.strictObject({ ...messageFields, role: z.literal('agent'), status: z.null(), claimed_at: z.null() }),
]);
export type Message = z.infer<typeof messageSchema>;

export const selectionSchema = z.strictObject({
  id,
  message_id: id,
  kind: z.enum(SELECTION_KINDS),
  item_id: id.nullable(),
  version_id: id.nullable(),
  item_title: z.string().nullable(),
  version_num: z.int().positive().nullable(),
  world_rect_json: worldRect,
  norm_rect_json: normRect.nullable(),
  context_json: mediaContextSchema
    .extend({ group: z.strictObject({ id, name: z.string() }).optional() })
    .nullable()
    .optional(),
  screenshot_blob: sha,
  image_refs_json: z.array(label),
});
export type Selection = z.infer<typeof selectionSchema>;
