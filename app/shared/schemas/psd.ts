import { z } from 'zod';
import { PSD_MAX_MB_RANGE } from '../constants.js';
import { jsonObject } from './common.js';
import { PSD_BLEND_MODES } from '../psd-blend.js';

const unit = z.number().min(0).max(1);
// Asset references are single portable filenames, always relative to the version's asset endpoint.
export const psdAssetNameSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}\.png$/);
export const psdKeySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((k) => !Object.hasOwn(Object.prototype, k) && k !== 'prototype');
const bbox = z
  .strictObject({ left: z.int(), top: z.int(), right: z.int(), bottom: z.int() })
  .refine((b) => b.right >= b.left && b.bottom >= b.top);
export type PsdBBox = z.infer<typeof bbox>;
export const psdMaskMetaSchema = z.strictObject({
  bbox,
  defaultColor: z.literal([0, 255]),
  disabled: z.boolean(),
  fromVectorData: z.boolean(),
  density: unit,
  feather: z.number().nonnegative(),
  originalAsset: psdAssetNameSchema.optional(),
  proxyAsset: psdAssetNameSchema.optional(),
});
export type PsdMaskMeta = z.infer<typeof psdMaskMetaSchema>;
const properties = { visible: z.boolean(), opacity: unit, blendMode: z.string().min(1).max(64), fillOpacity: unit };
const base = z.strictObject({
  id: psdKeySchema,
  kind: z.enum(['pixel', 'group', 'adjustment', 'text', 'shape', 'smartObject']),
  name: z.string(),
  ...properties,
  transparencyShapesLayer: z.boolean(),
  blendClippedElements: z.boolean(),
  clipping: z.boolean(),
  isRadioGroup: z.boolean().optional(),
  bbox,
  assets: z
    .strictObject({ original: psdAssetNameSchema, proxy: psdAssetNameSchema, thumbnail: psdAssetNameSchema })
    .optional(),
  mask: psdMaskMetaSchema.optional(),
  realMask: psdMaskMetaSchema.optional(),
  vectorMaskPaths: z.json().optional(),
  adjustment: jsonObject.optional(),
  effects: jsonObject.optional(),
  smartObjectMeta: jsonObject.optional(),
});
export type PsdLayerNode = z.infer<typeof base> & { children?: PsdLayerNode[] };
export const psdLayerNodeSchema: z.ZodType<PsdLayerNode> = base.extend({
  children: z.lazy(() => psdLayerNodeSchema.array()).optional(),
});
const overrides = z.record(
  psdKeySchema,
  z
    .strictObject({ ...properties, blendMode: z.enum([...PSD_BLEND_MODES, 'pass through']), clipping: z.boolean() })
    .partial(),
);
export const psdLayerCompSchema = z.strictObject({
  id: psdKeySchema,
  name: z.string().max(512),
  source: z.enum(['psd-native', 'sakkan-user']),
  layerOverrides: overrides,
});
export type PsdLayerComp = z.infer<typeof psdLayerCompSchema>;
export const psdCapabilitiesReportSchema = z.strictObject({
  hasAdjustmentLayers: z.boolean(),
  hasUnsupportedEffects: z.boolean(),
  hasUnflattenedLinkedSmartObjects: z.boolean(),
  hasPassThroughWithAlphaOrMask: z.boolean(),
});
export const psdManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  rawAssetRef: z.string().optional(),
  isPsb: z.boolean(),
  sourceSoftwareHint: z.string(),
  width: z.int().positive(),
  height: z.int().positive(),
  colorMode: z.string(),
  bitsPerChannel: z.literal([1, 8, 16, 32]),
  workingColorSpace: z.literal('sRGB'),
  iccProfileName: z.string().optional(),
  iccProfileRef: z.string().optional(),
  hasCompositePreview: z.boolean(),
  compositePreviewAsset: psdAssetNameSchema.optional(),
  layers: psdLayerNodeSchema.array(),
  layerComps: psdLayerCompSchema.array(),
  capabilitiesReport: psdCapabilitiesReportSchema,
});
export type PsdManifest = z.infer<typeof psdManifestSchema>;
export type SakkanPsdManifestV1 = PsdManifest;
export const psdViewStateSchema = z.strictObject({
  activeCompId: psdKeySchema.nullable(),
  useOriginalComposite: z.boolean(),
  overrides,
  radioGroups: z.record(psdKeySchema, z.boolean()),
  userComps: psdLayerCompSchema
    .extend({ source: z.literal('sakkan-user') })
    .array()
    .max(128),
});
export type PsdViewState = z.infer<typeof psdViewStateSchema>;
export function initialPsdState(m: Pick<PsdManifest, 'hasCompositePreview'>): PsdViewState {
  return {
    activeCompId: null,
    useOriginalComposite: m.hasCompositePreview,
    overrides: {},
    radioGroups: {},
    userComps: [],
  };
}

export const PSD_BUDGET_MESSAGES = {
  file: 'PSD 檔案大小超過安全上限',
  parse: 'PSD 的尺寸、圖層數或解碼像素超過安全上限',
  memory: 'PSD 超過解析記憶體上限',
  stack: '組合的圖層像素超過上限，請縮小素材、減少圖層或調高 PSD 解析上限',
} as const;

export type PsdBudget = {
  psdMaxMb: number;
  maxFileBytes: number;
  maxDecodedBytes: number;
  maxSide: number;
  maxPixels: number;
  maxTotalPixels: number;
  maxLayers: number;
  maxStackPixels: number;
  workerHeapMb: number;
};

export function psdBudget(rawMb: number = PSD_MAX_MB_RANGE.default): PsdBudget {
  const mb = Math.max(PSD_MAX_MB_RANGE.min, Math.min(PSD_MAX_MB_RANGE.max, Math.round(rawMb)));
  return {
    psdMaxMb: mb,
    maxFileBytes: mb * 1024 ** 2,
    maxDecodedBytes: mb * 1024 ** 2,
    maxSide: mb > 512 ? 60_000 : 30_000,
    maxPixels: mb * 125_000,
    maxTotalPixels: mb * 1_500_000,
    maxLayers: Math.max(4096, Math.round((mb / 512) * 4096)),
    maxStackPixels: Math.round((mb / 256) * 48_000_000),
    workerHeapMb: Math.max(512, Math.min(4096, mb * 2)),
  };
}

export function isPsdBudgetError(status: number, message: string): boolean {
  return (
    status === 413 &&
    (message.includes('PSD') || message.includes('組合的圖層像素超過上限')) &&
    message.includes('上限')
  );
}
