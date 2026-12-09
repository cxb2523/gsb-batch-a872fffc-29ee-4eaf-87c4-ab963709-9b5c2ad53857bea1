import { z } from 'zod';
import { id, worldRect } from './schemas/common.js';
import type { RequestOf } from './rest/index.js';

const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const host = `${label}(?:\\.${label})*`;
function parseUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}
function isPrivateIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const [a, b, c] = match.slice(1).map(Number);
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}
function isPublicCspOrigin(raw: string): boolean {
  const parsed = parseUrl(raw);
  if (!parsed || parsed.protocol !== 'https:') return false;
  let hostname = parsed.hostname.toLowerCase();
  if (hostname.startsWith('[') || hostname.includes(':')) return false;
  const wildcard = hostname.startsWith('*.');
  if (wildcard) hostname = hostname.slice(2);
  hostname = hostname.replace(/\.+$/, '');
  if (!hostname || !hostname.includes('.')) return false;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  )
    return false;
  const normalized = wildcard ? parseUrl(`https://${hostname}`)?.hostname.toLowerCase() : hostname;
  if (!normalized || isPrivateIpv4(normalized)) return false;
  if (wildcard && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) return false;
  return true;
}
const domain = z
  .string()
  .max(270)
  .regex(new RegExp(`^https://(?:\\*\\.${host}|${host}(?::[0-9]{1,5})?)$`, 'i'))
  .refine(isPublicCspOrigin);
export const maxCspDomains = 20;
export const cspDomainsSchema = z.array(domain).max(maxCspDomains);
export const markdownMime = 'text/markdown';
export const markdownSource = 'source.md';
export const isMarkdownFile = (name: string, mime?: string) =>
  /\.(?:md|markdown)$/i.test(name) || mime?.split(';', 1)[0].trim().toLowerCase() === markdownMime;
const markdownMedia = z.strictObject({
  csp_domains: cspDomainsSchema,
  format: z.literal('markdown'),
  auto_height: z.literal(true).optional(),
});
export const psdMime = 'image/vnd.adobe.photoshop';
export const isPsdFile = (name: string, mime?: string) =>
  /\.ps[db]$/i.test(name) || mime?.split(';', 1)[0].trim().toLowerCase() === psdMime;
const psdMedia = z.strictObject({ format: z.literal('psd'), is_psb: z.boolean(), layer_count: z.int().nonnegative() });
export const mediaJsonSchema = z.union([
  psdMedia,
  z.strictObject({ duration_sec: z.number().nonnegative().nullable() }),
  z.strictObject({ frames: z.int().gt(1) }),
  z.strictObject({ csp_domains: cspDomainsSchema }),
  markdownMedia,
]);
export function isPsd(meta: z.infer<typeof mediaJsonSchema> | null | undefined): meta is z.infer<typeof psdMedia> {
  return !!meta && 'format' in meta && meta.format === 'psd';
}
export function isMarkdown(
  meta: z.infer<typeof mediaJsonSchema> | null | undefined,
): meta is z.infer<typeof markdownMedia> {
  return !!meta && 'format' in meta && meta.format === 'markdown';
}
const capturedTile = worldRect.extend({ item_id: id, version_id: id.nullable(), rotation: z.number() });
export type CapturedTile = z.infer<typeof capturedTile>;
const uv = z.strictObject({ u: z.number(), v: z.number() });
export const mediaContextSchema = z.strictObject({
  // Request-only: media geometry from the drawing used for this PNG (including unversioned cards).
  capture: z
    .array(capturedTile)
    .refine((rows) => new Set(rows.map((row) => row.item_id)).size === rows.length)
    .optional(),
  // Response fields: derived by the server, not accepted as geometry evidence.
  area_corners: z.tuple([uv, uv, uv, uv]).optional(),
  stroke: z.literal(true).optional(),
  time_sec: z.number().nonnegative().optional(),
  frame: z.int().nonnegative().optional(),
});
// Fastify's JSON bodyLimit (server/src/http/app.ts) applies to the envelope, not to each PNG.
export const messageByteLimit = 64 * 1024 ** 2;
export const messageSizeError = '留言超過大小上限，請移除或縮小選區後再送出。';
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
type MessageBody = RequestOf<'createMessage'>['body'];
export function selectionBytes(selection: MessageBody['selections'][number]) {
  // The validated PNG data URL is ASCII and contains no JSON escapes. Don't copy its base64 again.
  return selection.screenshot.length + jsonBytes({ ...selection, screenshot: '' });
}
export function assertMessageFits(body: MessageBody) {
  const bytes = body.selections.reduce(
    (n, s, i) => n + selectionBytes(s) + (i ? 1 : 0),
    jsonBytes({ ...body, selections: [] }),
  );
  if (bytes > messageByteLimit) throw Error(messageSizeError);
}
export function mediaKind(
  item: { kind: string },
  version?: { mime: string; media_json?: z.infer<typeof mediaJsonSchema> | null } | null,
) {
  if (version ? version.mime.startsWith('video/') : item.kind === 'video') return 'video';
  if (version ? version.mime === 'text/html' : item.kind === 'html')
    return isMarkdown(version?.media_json) ? 'markdown' : 'html';
  if (version?.mime === psdMime || isPsd(version?.media_json)) return 'psd';
  if (version?.mime === 'image/svg+xml') return 'svg';
  if (version?.media_json && 'frames' in version.media_json) return 'animated';
  return 'image';
}
