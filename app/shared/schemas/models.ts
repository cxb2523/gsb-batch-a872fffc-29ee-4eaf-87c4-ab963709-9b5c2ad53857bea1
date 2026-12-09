import { z } from 'zod';
import { label } from './common.js';

// A model ID or effort is also a CLI argument (after shell quoting).
const option = label.max(512).refine((value) => !/^[-]|[\u0000-\u001f\u007f]/.test(value));
export const modelChoiceSchema = z.strictObject({ model: option.nullable(), effort: option.nullable() });
export type ModelChoice = z.infer<typeof modelChoiceSchema>;
export const defaultModelChoice: ModelChoice = { model: null, effort: null };

export const modelCatalogSchema = z.strictObject({
  models: z.array(z.strictObject({ id: option, name: label, detail: label.optional(), efforts: z.array(option) })),
  current: z.strictObject({ model: option, effort: option.nullable() }).optional(),
});
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
