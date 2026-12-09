import { z } from 'zod';
import { BUILTIN_AGENT_KINDS } from '../constants.js';
import { id, label, timestamp } from './common.js';
import { messageSchema, messageTextSchema, threadSchema } from './discussion.js';
import { modelChoiceSchema } from './models.js';
import { agentSchema, sessionSchema } from './work.js';

export const handoffOptionsSchema = z.strictObject({
  include_messages: z.boolean().default(true),
  include_assets: z.boolean().default(true),
  include_notes: z.boolean().default(true),
});
export type HandoffOptions = z.infer<typeof handoffOptionsSchema>;

const count = z.int().nonnegative();
export const handoffPreviewSchema = z.strictObject({
  summary: messageTextSchema,
  source_session_id: id,
  source_thread_id: id,
  source_agent_id: id,
  source_agent_name: label,
  source_agent_kind: agentSchema.shape.kind,
  source_title: label,
  stats: z.strictObject({ messages: count, pending: count, assets: count, notes: count }),
});
export type HandoffPreview = z.infer<typeof handoffPreviewSchema>;

export const threadHandoffSchema = z.strictObject({
  from_session_id: id,
  from_thread_id: id.nullable(),
  from_agent_id: id,
  from_agent_name: label,
  from_agent_kind: agentSchema.shape.kind,
  from_title: label,
  summary: messageTextSchema,
  created_at: timestamp,
});
export type ThreadHandoff = z.infer<typeof threadHandoffSchema>;

export const transferSessionBodySchema = modelChoiceSchema
  .partial()
  .extend({
    target_agent_id: id.optional(),
    target_agent_kind: z.enum(BUILTIN_AGENT_KINDS).optional(),
    summary: messageTextSchema,
    note: z.string().optional(),
    client_key: id,
  })
  .refine((body) => body.target_agent_id !== undefined || body.target_agent_kind !== undefined, '請選擇接手的 Agent');
export type TransferSessionBody = z.infer<typeof transferSessionBodySchema>;

export const transferSessionResultSchema = z.strictObject({
  agent: agentSchema,
  session: sessionSchema,
  thread: threadSchema,
  message: messageSchema,
});
export type TransferSessionResult = z.infer<typeof transferSessionResultSchema>;
