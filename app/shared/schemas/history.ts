import { z } from 'zod';
import { actor, id, timestamp } from './common.js';

export type Actor = z.infer<typeof actor>;
export const historyStepSchema = z.strictObject({
  id,
  actor,
  created_at: timestamp,
  applied: z.boolean(),
  summary: z.string(),
  item_ids: z.array(id),
});
export type HistoryStep = z.infer<typeof historyStepSchema>;
export const historyEntrySchema = historyStepSchema.omit({ item_ids: true }).extend({
  item_ids_json: z.array(id),
  work_id: id,
  forward_json: z.json(),
  inverse_json: z.json(),
  created_at: timestamp,
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
