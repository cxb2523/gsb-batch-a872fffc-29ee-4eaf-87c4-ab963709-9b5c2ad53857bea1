import { z } from 'zod';

export const slashCommandSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().default(''),
  kind: z.enum(['builtin', 'skill', 'custom']).default('custom'),
  hint: z.string().optional(),
});
export const commandCatalogSchema = z.strictObject({ commands: z.array(slashCommandSchema) });
export type SlashCommand = z.infer<typeof slashCommandSchema>;
export type CommandCatalog = z.infer<typeof commandCatalogSchema>;
