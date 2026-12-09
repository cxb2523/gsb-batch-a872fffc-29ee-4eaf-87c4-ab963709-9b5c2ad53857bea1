import { z } from 'zod';
import { mediaJsonSchema } from '../media.js';
import { ITEM_KINDS, RELATIONS } from '../constants.js';
import { actor, id, jsonObject, label, rev, sha, timestamp, timestamps } from './common.js';
import { validateStrokeData } from './stroke.js';

// Absent on old notes: cap agent cards at 220px and measure their height from the Markdown.
export const noteLimits = { minWidth: 80, minHeight: 32, minFont: 6, maxFont: 400 } as const;
export const noteFontSizeSchema = z.int().min(noteLimits.minFont).max(noteLimits.maxFont);
export const noteStyleSchema = z.object({
  font_size: noteFontSizeSchema.optional(),
  note_size: z.enum(['width', 'fixed']).optional(),
});
// A width-only change keeps automatic height unless the card already has a fixed height.
export function resizedNoteMode(current: unknown, height?: number) {
  return height !== undefined || current === 'fixed' ? 'fixed' : 'width';
}

export const itemSchema = z
  .strictObject({
    id,
    work_id: id,
    parent_id: id.nullable(),
    kind: z.enum(ITEM_KINDS),
    x: z.number(),
    y: z.number(),
    w: z.number().nonnegative(),
    h: z.number().nonnegative(),
    rotation: z.number(),
    z: label,
    hidden: z.boolean(),
    locked: z.boolean(),
    owner: actor,
    new_by: actor.nullable().default(null),
    new_at: timestamp.nullable().default(null),
    current_version_id: id.nullable(),
    data_json: jsonObject,
    rev,
    ...timestamps,
    archived_at: timestamp.nullable(),
  })
  .superRefine(validateStrokeData);
export type Item = z.infer<typeof itemSchema>;

export const versionSchema = z.strictObject({
  id,
  item_id: id,
  num: z.int().positive(),
  parent_version_id: id.nullable(),
  blob_sha: sha,
  mime: label,
  width: z.int().positive().nullable(),
  height: z.int().positive().nullable(),
  poster_sha: sha.nullable().default(null),
  media_json: mediaJsonSchema.nullable().default(null),
  source_tool: label.nullable(),
  gen_meta_json: jsonObject.nullable(),
  created_by: actor,
  created_at: timestamp,
});
export type Version = z.infer<typeof versionSchema>;

// Old version rows can have unknown HTML dimensions. Only require a design size on writes.
export function hasVersionDesignSize({ mime, width, height }: Pick<Version, 'mime' | 'width' | 'height'>) {
  return (
    mime !== 'text/html' ||
    (width !== null &&
      Number.isSafeInteger(width) &&
      width > 0 &&
      height !== null &&
      Number.isSafeInteger(height) &&
      height > 0)
  );
}
export const newVersionSchema = versionSchema
  .omit({ id: true, item_id: true, num: true, created_by: true, created_at: true, poster_sha: true })
  .extend({ copy_from_version_id: id.optional() })
  .refine(hasVersionDesignSize, '網頁版本需要正整數的設計寬高');

export const lineageSchema = z.strictObject({
  child_version_id: id,
  source_version_id: id,
  relation: z.enum(RELATIONS),
});
export type Lineage = z.infer<typeof lineageSchema>;

export const imageLayerSchema = z.strictObject({
  id,
  item_id: id,
  base_version_id: id,
  name: label,
  z: label,
  blob_sha: sha,
  opacity: z.number().min(0).max(1),
  visible: z.boolean(),
  archived_at: timestamp.nullable(),
  created_by: actor,
  created_at: timestamp,
});
export type ImageLayer = z.infer<typeof imageLayerSchema>;
