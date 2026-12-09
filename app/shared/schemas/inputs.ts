import { z } from 'zod';

const modifiers = { ctrl: z.boolean(), shift: z.boolean(), alt: z.boolean(), meta: z.boolean() };
const code = z.string().min(1);
export const inputBindingSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('key'), key: code, ...modifiers }),
  z.strictObject({
    type: z.literal('mouse'),
    button: z.enum(['left', 'middle', 'right']),
    gesture: z.enum(['click', 'double', 'drag']),
    ...modifiers,
    hold: code.optional(),
  }),
  z.strictObject({ type: z.literal('wheel'), ...modifiers }),
]);
export const KNOWN_ACTION_IDS = [
  'panBlank',
  'spacePan',
  'wheelZoom',
  'scrollVertical',
  'scrollHorizontal',
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'toggleGridSnap',
  'threadList',
  'marquee',
  'toggleSelection',
  'createGroup',
  'ungroup',
  'arrangeGroup',
  'duplicate',
  'delete',
  'clipboard',
  'download',
  'reveal',
  'undo',
  'redo',
  'comment',
  'area',
  'addComment',
  'addArea',
  'moveItem',
  'resizeItem',
  'pauseSnap',
  'escape',
  'send',
  'newline',
  'playVideo',
  'openPage',
] as const;
export type KnownActionId = (typeof KNOWN_ACTION_IDS)[number];
const knownActionIds = new Set<string>(KNOWN_ACTION_IDS);
const bindingList = z.array(inputBindingSchema);
export type InputBinding = z.infer<typeof inputBindingSchema>;
export type InputOverrides = Partial<Record<KnownActionId, InputBinding[]>> & {
  [actionId: string]: unknown;
};
export type InputOverridesPatch = Partial<Record<KnownActionId, InputBinding[] | null>> & {
  [actionId: string]: unknown;
};
function validateInputRecord(allowNull: boolean) {
  return (record: Record<string, unknown>, ctx: z.RefinementCtx) => {
    for (const [actionId, value] of Object.entries(record)) {
      if (allowNull && value === null) continue;
      const schema = knownActionIds.has(actionId) ? bindingList : z.json();
      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: 'custom',
            message: issue.message,
            path: [actionId, ...issue.path],
          });
        }
      }
    }
  };
}
// The server doesn't own the action IDs. Known IDs are validated strictly while unknown future IDs pass through verbatim.
export const inputOverridesSchema: z.ZodType<InputOverrides, InputOverrides> = z
  .record(z.string(), z.unknown())
  .superRefine(validateInputRecord(false)) as z.ZodType<InputOverrides, InputOverrides>;
export const inputOverridesPatchSchema: z.ZodType<InputOverridesPatch, InputOverridesPatch> = z
  .record(z.string(), z.unknown())
  .superRefine(validateInputRecord(true)) as z.ZodType<InputOverridesPatch, InputOverridesPatch>;
