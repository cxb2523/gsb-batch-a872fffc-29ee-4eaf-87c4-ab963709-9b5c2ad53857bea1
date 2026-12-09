import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownMime, markdownSource, mediaKind, type Selection } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { storedPath } from '../blobs/store.js';
type Rect = NonNullable<Selection['norm_rect_json']>;
function project(n: Rect, [x, y, w, h]: number[]) {
  return { x: x + n.x * w, y: y + n.y * h, w: n.w * w, h: n.h * h };
}
function svgViewport(path: string, width: number, height: number) {
  const source = readFileSync(path, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const root = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(source)?.[0] ?? '';
  const attrs = new Map<string, string>();
  for (const [, name, , value] of root.matchAll(/\s+([^\s=]+)\s*=\s*(["'])([\s\S]*?)\2/g))
    attrs.set(name, value.trim());
  const box = attrs
    .get('viewBox')
    ?.split(/[\s,]+/)
    .map(Number);
  if (!box || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0)
    return [0, 0, width, height];

  const aspect = attrs.get('preserveAspectRatio') ?? '';
  if (/^(?:defer\s+)?none(?:\s+(?:meet|slice))?$/.test(aspect)) return box;
  const [, ax = 'Mid', ay = 'Mid', fit] =
    /^(?:defer\s+)?x(Min|Mid|Max)Y(Min|Mid|Max)(?:\s+(meet|slice))?$/.exec(aspect) ?? [];
  const scale = (fit === 'slice' ? Math.max : Math.min)(width / box[2], height / box[3]);
  const w = width / scale,
    h = height / scale;
  const align = (axis: string) => (axis === 'Max' ? 1 : axis === 'Mid' ? 0.5 : 0);
  // Express the whole viewport in SVG user units. A meet margin may lie outside the viewBox.
  return [box[0] + (box[2] - w) * align(ax), box[1] + (box[3] - h) * align(ay), w, h];
}
function dimension(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
function designSize(row: Record<string, unknown>) {
  const w = dimension(row.width),
    h = dimension(row.height);
  if (w && h) return { w, h };
  // A bundle can be shared by versions with different design sizes. Only use its
  // import size when the known dimensions of this version do not contradict it.
  const fw = dimension(row.file_width),
    fh = dimension(row.file_height);
  if (fw && fh && (!w || w === fw) && (!h || h === fh)) return { w: fw, h: fh };
}
export function selectionMedia(h: WorkHandle, s: Selection) {
  if (!s.version_id) return;
  const row = h.db
    .prepare(
      `SELECT v.mime,v.width,v.height,v.media_json,f.rel_path,f.width AS file_width,f.height AS file_height
       FROM versions v JOIN files f ON f.sha=v.blob_sha WHERE v.id=? AND v.item_id=?`,
    )
    .get(s.version_id, s.item_id);
  if (!row) return;
  const mime = String(row.mime),
    kind = mediaKind(
      { kind: 'image' },
      { mime, media_json: row.media_json ? JSON.parse(String(row.media_json)) : null },
    );
  const path = storedPath(h, String(row.rel_path)),
    media = { kind, mime, path },
    n = s.norm_rect_json,
    size = designSize(row);
  switch (kind) {
    case 'video':
      return { ...media, time_sec: s.context_json?.time_sec };
    case 'animated':
      return { ...media, frame: s.context_json?.frame };
    case 'markdown':
    case 'html':
      return {
        ...(kind === 'markdown'
          ? { kind, mime: markdownMime, path: join(path, markdownSource) }
          : { ...media, index_path: join(path, 'index.html') }),
        page_rect: !n ? undefined : size ? project(n, [0, 0, size.w, size.h]) : null,
      };
    case 'svg':
      return { ...media, viewbox_rect: n && size ? project(n, svgViewport(path, size.w, size.h)) : undefined };
    default:
      return media;
  }
}
