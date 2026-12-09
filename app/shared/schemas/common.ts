import { z } from 'zod';

export const id = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, 'Invalid uppercase ULID');
export const timestamp = z.iso.datetime({ offset: true });
export const rev = z.int().nonnegative();
export const sha = z.hash('sha256');
export const label = z.string().trim().min(1);
export const actor = z.union([
  z.literal('user'),
  z.templateLiteral(['agent:', id]),
  z.templateLiteral(['subagent:', id, ':', z.string().regex(/.+/)]),
]);
export const timestamps = { created_at: timestamp, updated_at: timestamp };
export const jsonObject = z.record(z.string(), z.json());
export const worldRect = z.strictObject({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});
const unit = z.number().min(0).max(1);
export const normRect = z
  .strictObject({ x: unit, y: unit, w: unit, h: unit })
  .refine((r) => r.x + r.w <= 1 && r.y + r.h <= 1, 'Rectangle extends outside the image');
