import { z } from 'zod';
import { messageSchema, selectionSchema, threadSchema } from '../schemas/discussion.js';
import { threadHandoffSchema } from '../schemas/handoff.js';
import { endpoint, idRequest } from './base.js';
import { permissionRequestSchema } from '../schemas/permission.js';

const pngPrefix = 'data:image/png;base64,';
const screenshot = z
  .string()
  .startsWith(pngPrefix)
  .refine((s) => z.base64().min(1).safeParse(s.slice(pngPrefix.length)).success);
const positiveRect = selectionSchema.shape.world_rect_json.extend({
  w: z.number().positive(),
  h: z.number().positive(),
});
const selectionFields = z.strictObject({
  world_rect_json: positiveRect,
  screenshot,
  context: selectionSchema.shape.context_json.unwrap().unwrap().optional(),
  images: z
    .array(z.strictObject({ item_id: threadSchema.shape.id, version_id: threadSchema.shape.id }))
    .refine((rows) => new Set(rows.map((r) => r.item_id)).size === rows.length),
});
const selectionInput = z.discriminatedUnion('kind', [
  selectionFields.extend({ kind: z.literal('area'), item_id: selectionSchema.shape.item_id.unwrap().optional() }),
  selectionFields.extend({ kind: z.literal('element'), item_id: selectionSchema.shape.item_id.unwrap() }),
]);
const anchor = threadSchema.pick({ anchor_x: true, anchor_y: true });
const createMessage = anchor.extend({
  // Card replies reuse the current server anchor, even if the sending tab has an older position.
  keep_anchor: z.boolean().optional(),
  anchor_item_id: threadSchema.shape.anchor_item_id.unwrap().optional(),
  client_key: threadSchema.shape.id,
  session_id: threadSchema.shape.session_id,
  text: messageSchema.options[0].shape.text,
  selections: z.array(selectionInput),
});
const messageDetail = z.strictObject({
  message: messageSchema,
  selections: z.array(selectionSchema),
  can_retry: z.literal(true).optional(),
});
const threadDetail = z.strictObject({
  archived_items: z.array(
    selectionSchema.shape.world_rect_json.extend({ id: threadSchema.shape.id, rotation: z.number() }),
  ),
  thread: threadSchema,
  messages: z.array(messageDetail),
  handoff: threadHandoffSchema.nullable().optional(),
  permissions: z.array(permissionRequestSchema),
});
const threadResource = '/works/:id/threads/:thread_id';
const threadPath = `/api${threadResource}` as const;
const threadRequest = idRequest.extend({ params: idRequest.shape.params.extend({ thread_id: threadSchema.shape.id }) });
const replyFields = messageSchema.options[1].shape;
const replyBody = z.strictObject({ text: replyFields.text, author: replyFields.author.unwrap().optional() });
const patchThread = anchor
  .extend({
    unread: threadSchema.shape.unread,
    hidden: threadSchema.shape.hidden,
    seen_reply_id: threadSchema.shape.id,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0 && (v.seen_reply_id === undefined || v.unread === false));
export const discussionEndpoints = {
  createMessage: endpoint(
    'POST',
    '/api/works/:id/messages',
    idRequest.extend({ body: createMessage }),
    messageDetail.extend({ thread: threadSchema }),
  ),
  retryMessage: endpoint(
    'POST',
    '/api/works/:id/messages/:message_id/retry',
    idRequest.extend({ params: idRequest.shape.params.extend({ message_id: threadSchema.shape.id }) }),
    messageSchema,
  ),
  agentReply: endpoint(
    'POST',
    `/api/agent${threadResource}/replies`,
    threadRequest.extend({ body: replyBody }),
    messageSchema,
    'bearer',
  ),
  getThread: endpoint('GET', threadPath, threadRequest, threadDetail),
  patchThread: endpoint('PATCH', threadPath, threadRequest.extend({ body: patchThread }), threadSchema),
};
