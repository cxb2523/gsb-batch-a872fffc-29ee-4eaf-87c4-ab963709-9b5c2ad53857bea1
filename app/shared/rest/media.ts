import { z } from 'zod';
import { THUMB_SIZES } from '../constants.js';
import { id, label, sha } from '../schemas/common.js';
import { isMarkdownFile } from '../media.js';
import { itemSchema, newVersionSchema, versionSchema } from '../schemas/item.js';
import { workSchema } from '../schemas/work.js';
import { endpoint, idRequest, itemPath, itemRequest, okResponse } from './base.js';

const binary = z.instanceof(Uint8Array);
const bytes = binary.refine((b) => b.byteLength > 0);
// Binary requests are validated after multipart decoding; Buffer extends Uint8Array.
const file = z.strictObject({
  kind: z.literal('file'),
  bytes: binary,
  mime: label,
  x: itemSchema.shape.x.optional(),
  y: itemSchema.shape.y.optional(),
  w: itemSchema.shape.w.optional(),
  name: label,
  source_version_id: id.optional(),
  at_sec: z.number().nonnegative().optional(),
});
const clipboard = file.omit({ name: true }).extend({
  kind: z.literal('clipboard'),
  mime: z.string().regex(/^(?:(?:image|video)\/[\w.+-]+|text\/(?:html|markdown))$/),
});
export const multipartMediaFields = z.discriminatedUnion('kind', [
  file.omit({ bytes: true }),
  clipboard.omit({ bytes: true }),
]);
const httpUrl = z.string().refine((value) => {
  const parsed = URL.parse(value);
  return parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
}, '請提供有效的 http 或 https 網址');
const upload = z
  .discriminatedUnion('kind', [file, clipboard, z.strictObject({ kind: z.literal('url'), url: httpUrl })])
  .refine(
    (body) =>
      body.kind === 'url' ||
      body.bytes.byteLength > 0 ||
      isMarkdownFile(body.kind === 'file' ? body.name : '', body.mime),
    '上傳內容不能為空',
  );
const compareSide = z.strictObject({ item_id: id, version_id: id });
const unit = z.number().min(0).max(1);
const cropRect = z
  .strictObject({ x: unit, y: unit, w: z.number().gt(0).max(1), h: z.number().gt(0).max(1) })
  .refine((r) => r.x + r.w <= 1.001 && r.y + r.h <= 1.001, '裁切範圍不能超過圖片邊界');
const mediaResult = z.strictObject({ item: itemSchema, version: versionSchema });
const versionsPath = `${itemPath}/versions` as const;
const versionList = z
  .array(versionSchema)
  .refine(
    (versions) => versions.every((v, i) => i === 0 || versions[i - 1]!.num < v.num),
    'Version numbers must be in ascending order',
  );
const thumbSize = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.literal(THUMB_SIZES));
const blobParams = idRequest.shape.params.extend({ sha });
export const mediaEndpoints = {
  // Content type is determined by the stored version; an empty Markdown original is a valid download.
  downloadItem: endpoint('GET', `${itemPath}/download`, itemRequest, binary),
  revealItem: endpoint('POST', `${itemPath}/reveal`, itemRequest, okResponse),
  upload: endpoint('POST', '/api/works/:id/upload', idRequest.extend({ body: upload }), mediaResult),
  createCompareCard: endpoint(
    'POST',
    '/api/works/:id/compare-card',
    idRequest.extend({
      body: z.strictObject({
        left: compareSide,
        right: compareSide,
        anchor_item_id: id.optional(),
        title: label.optional(),
      }),
    }),
    mediaResult,
  ),
  cropItem: endpoint(
    'POST',
    `${itemPath}/crop`,
    itemRequest.extend({ body: z.strictObject({ rect: cropRect, title: label.optional() }) }),
    mediaResult,
  ),
  putPoster: endpoint(
    'PUT',
    `${versionsPath}/:version_id/poster`,
    itemRequest.extend({ params: itemRequest.shape.params.extend({ version_id: id }), body: bytes }),
    versionSchema,
  ),
  listVersions: endpoint('GET', versionsPath, itemRequest, versionList),
  createVersion: endpoint('POST', versionsPath, itemRequest.extend({ body: newVersionSchema }), versionSchema),
  putBackground: endpoint('PUT', '/api/works/:id/background', idRequest.extend({ body: bytes }), workSchema),
  putCover: endpoint('PUT', '/api/works/:id/cover', idRequest.extend({ body: bytes }), okResponse),
  getCover: endpoint('GET', '/api/works/:id/cover', idRequest, bytes),
  getBlob: endpoint(
    'GET',
    '/api/works/:id/blobs/:sha',
    z.strictObject({ params: blobParams, headers: z.strictObject({ range: z.string().optional() }).optional() }),
    bytes,
  ),
  getThumb: endpoint(
    'GET',
    '/api/works/:id/thumbs/:sha/:size',
    z.strictObject({ params: blobParams.extend({ size: thumbSize }) }),
    bytes,
  ),
};
