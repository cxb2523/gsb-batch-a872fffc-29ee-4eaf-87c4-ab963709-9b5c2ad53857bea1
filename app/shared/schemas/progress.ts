import { z } from 'zod';
import { id, timestamp } from './common.js';

export const progressStepSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().optional(),
  status: z.enum(['running', 'done', 'error']),
});
export const threadProgressSchema = z.strictObject({
  thread_id: id,
  session_id: id,
  agent_id: id,
  active: z.boolean(),
  summary: z.string(),
  thinking: z.string(),
  steps: z.array(progressStepSchema),
  text: z.string(),
  started_at: timestamp,
});
export type ProgressStep = z.infer<typeof progressStepSchema>;
export type ThreadProgress = z.infer<typeof threadProgressSchema>;
