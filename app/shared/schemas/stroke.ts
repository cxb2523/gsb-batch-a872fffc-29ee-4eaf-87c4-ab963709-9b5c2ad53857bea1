import { z } from 'zod';
import { label } from './common.js';

const coordinatePairs = () =>
  z.array(z.number().min(0).max(1)).refine((points) => points.length % 2 === 0, 'Expected coordinate pairs');
const baseFields = {
  color: label,
  width: z.number().positive(),
};
const storedStrokeSchema = z.discriminatedUnion('tool', [
  z.strictObject({
    tool: z.enum(['pen', 'ellipse', 'arrow']),
    ...baseFields,
    points: coordinatePairs().describe(
      'Flat normalized 0–1 image coordinates [x, y, ...] (top-left origin): pen=[x1,y1,x2,y2,...] (min 1 pair; 1 pair draws a dot, 2+ draws a polyline), ellipse=[x1,y1,x2,y2] bounding-box opposite corners, arrow=[x1,y1,x2,y2] from tail (x1,y1) to arrowhead (x2,y2).',
    ),
  }),
  z.strictObject({
    tool: z.literal('text'),
    ...baseFields,
    points: coordinatePairs().describe(
      'Flat normalized 0–1 [x, y] top-left anchor coordinate on the image (origin top-left).',
    ),
    text: z.string().min(1),
    font_size: z
      .number()
      .positive()
      .optional()
      .describe('Optional font size as a fraction of image height (e.g. 0.03).'),
    background: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .nullable()
      .optional()
      .describe('Optional #rrggbb label background fill, or null for transparent.'),
  }),
]);
export const strokeDataSchema = storedStrokeSchema.refine(
  ({ tool, points }) => points.length >= (tool === 'arrow' || tool === 'ellipse' ? 4 : 2),
  {
    path: ['points'],
    message: 'Not enough coordinate pairs for this tool',
  },
);
export type StrokeData = z.infer<typeof strokeDataSchema>;

// Existing item records (including snapshots and events) must stay readable and archivable.
// Creation requests have no id and use the same minimum as subsequent stroke data writes.
export function validateStrokeData(item: { kind: string; data_json?: unknown }, ctx: z.RefinementCtx) {
  if (item.kind !== 'stroke') return;
  const result = ('id' in item ? storedStrokeSchema : strokeDataSchema).safeParse(item.data_json);
  if (!result.success) {
    for (const issue of result.error.issues) {
      ctx.addIssue({ code: 'custom', path: ['data_json', ...issue.path], message: issue.message });
    }
  }
}
