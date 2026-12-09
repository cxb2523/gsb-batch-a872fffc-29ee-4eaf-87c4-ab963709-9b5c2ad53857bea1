import { z } from 'zod';
import { id, label, timestamp } from './common.js';

const optionId = z.string().min(1);
export const permissionInputSchema = z.strictObject({
  type: z.enum(['text', 'password', 'number', 'integer']),
  placeholder: z.string().max(200).optional(),
  required: z.boolean().optional(),
  default_value: z.string().max(4000).optional(),
  min_length: z.number().int().nonnegative().optional(),
  max_length: z.number().int().positive().optional(),
  minimum: z.number().finite().optional(),
  maximum: z.number().finite().optional(),
});
export type PermissionInput = z.infer<typeof permissionInputSchema>;
export const permissionRequestSchema = z.strictObject({
  id,
  session_id: id,
  kind: z.enum(['tool', 'confirm', 'select', 'input']),
  title: label,
  detail: z.string(),
  options_json: z.array(
    z.strictObject({ id: optionId, label: z.string(), role: z.enum(['allow', 'always', 'deny', 'choice']) }),
  ),
  input_json: permissionInputSchema.nullable().optional(),
  default_option: optionId.nullable(),
  status: z.enum(['pending', 'answered', 'cancelled', 'expired']),
  choice: optionId.nullable(),
  created_at: timestamp,
  answered_at: timestamp.nullable(),
});
export type PermissionRequest = z.infer<typeof permissionRequestSchema>;
export type AskRequest = Pick<PermissionRequest, 'kind' | 'title' | 'detail'> & {
  options: PermissionRequest['options_json'];
  input?: PermissionInput;
  default_option?: string;
  timeout_ms?: number;
  signal?: AbortSignal;
};
