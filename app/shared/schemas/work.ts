import { z } from 'zod';
import { modelChoiceSchema } from './models.js';
import {
  AGENT_KINDS,
  BACKGROUND_PATTERNS,
  DEFAULT_BACKGROUND,
  IMAGE_BACKGROUND,
  PERMISSIONS,
  WRITER_MODES,
} from '../constants.js';
import { id, label, rev, sha, timestamp, timestamps } from './common.js';

const grid = z.number().min(0).max(1).default(DEFAULT_BACKGROUND.grid);
const texture = { grid, pattern: z.enum(BACKGROUND_PATTERNS).default(DEFAULT_BACKGROUND.pattern) };
const viewport = z.strictObject({ x: z.number(), y: z.number(), scale: z.number().min(0.1).max(4) });
const pathPart = z
  .string()
  .min(1)
  .regex(/^[^/\\:]+$/)
  .refine((part) => part !== '.' && part !== '..');
export const workSchema = z.strictObject({
  id,
  title: label,
  folder: pathPart,
  ...timestamps,
  opened_at: timestamp.nullable(),
  viewport_json: viewport.nullable(),
  background_json: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('garden'), ...texture }),
    z.strictObject({ kind: z.literal('none'), ...texture }),
    z.strictObject({
      kind: z.literal('image'),
      ...texture,
      sha,
      brightness: z.number().min(IMAGE_BACKGROUND.brightness.min).max(IMAGE_BACKGROUND.brightness.max),
      blur: z.number().min(IMAGE_BACKGROUND.blur.min).max(IMAGE_BACKGROUND.blur.max),
    }),
  ]),
  archived_at: timestamp.nullable(),
  rev,
});
export type Work = z.infer<typeof workSchema>;

export type Background = Work['background_json'];
export function imageBackground(
  sha: string,
  { grid, pattern }: Pick<Background, 'grid' | 'pattern'> = DEFAULT_BACKGROUND,
): Extract<Background, { kind: 'image' }> {
  return {
    kind: 'image',
    sha,
    grid,
    pattern,
    brightness: IMAGE_BACKGROUND.brightness.initial,
    blur: IMAGE_BACKGROUND.blur.initial,
  };
}

export const workSummarySchema = workSchema.extend({
  unread_count: z.int().nonnegative(),
  busy: z.boolean(),
  asking: z.boolean(),
  has_cover: z.boolean(),
});
export type WorkSummary = z.infer<typeof workSummarySchema>;

export const fileSchema = z.strictObject({
  sha,
  rel_path: z.string().refine((path) => path.split(/[/\\]/).every((part) => pathPart.safeParse(part).success)),
  mime: label,
  width: z.int().positive(),
  height: z.int().positive(),
  bytes: z.int().nonnegative(),
  created_at: timestamp,
});
export type FileRecord = z.infer<typeof fileSchema>;

export const agentSchema = z.strictObject({
  id,
  work_id: id,
  kind: z.enum(AGENT_KINDS),
  name: label,
  model: label.nullable(),
  permission: z.enum(PERMISSIONS),
  avatar_blob: sha.nullable(),
  external_connected_at: timestamp.nullable().optional(),
  created_at: timestamp,
});
export type Agent = z.infer<typeof agentSchema>;

export const sessionSchema = z.strictObject({
  ...modelChoiceSchema.shape,
  id,
  agent_id: id,
  native_session_id: label.nullable(),
  title: label,
  writer_mode: z.enum(WRITER_MODES),
  lease_id: id.nullable(),
  ...timestamps,
});
export type Session = z.infer<typeof sessionSchema>;
