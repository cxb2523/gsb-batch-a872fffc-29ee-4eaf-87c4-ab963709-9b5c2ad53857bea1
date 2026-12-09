import { strokeDataSchema, type StrokeData } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';

type Box = { left: number; top: number; width: number; height: number };
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
// Annotation colors are data, never SVG paint servers, URLs or markup.
const paint = (value: string) => (/^(?:#[0-9a-f]{3,8}|[a-z]{1,20})$/i.test(value) ? value : 'black');
function element(mark: StrokeData, width: number, height: number) {
  const pts = mark.points.map((n, i) => n * (i % 2 ? height : width));
  if (pts.length < 2) return '';
  const [x, y, u = x, v = y] = pts;
  const color = paint(mark.color);
  const line = `stroke="${color}" stroke-width="${mark.width}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  switch (mark.tool) {
    case 'ellipse':
      return `<ellipse ${line} cx="${(x + u) / 2}" cy="${(y + v) / 2}" rx="${Math.abs(u - x) / 2}" ry="${Math.abs(v - y) / 2}"/>`;
    case 'arrow': {
      const angle = Math.atan2(v - y, u - x);
      const length = Math.min(Math.hypot(u - x, v - y), 4 * mark.width);
      const head = `<path transform="translate(${u} ${v}) rotate(${(angle * 180) / Math.PI})" fill="${color}" d="M0 0 L${-length} ${length * 0.4} V${-length * 0.4} Z"/>`;
      return `<path ${line} d="M${x} ${y} L${u} ${v}"/>${head}`;
    }
    case 'pen':
      return pts.length === 2
        ? `<circle fill="${color}" cx="${x}" cy="${y}" r="${mark.width / 2}"/>`
        : `<polyline ${line} points="${pts.join(' ')}"/>`;
    case 'text': {
      const size = mark.font_size === undefined ? 14 : mark.font_size * height;
      const lines = mark.text.split(/\r?\n/);
      const pad = mark.background ? size * 0.3 : 0;
      const box = mark.background
        ? `<rect fill="${paint(mark.background)}" x="${x}" y="${y}" width="${lines.reduce((n, line) => Math.max(n, Array.from(line).length), 0) * size + 2 * pad}" height="${size * (lines.length * 1.2 + 0.3)}"/>`
        : '';
      return (
        box +
        lines
          .map(
            (line, i) =>
              `<text x="${x + pad}" y="${y + size * (1 + i * 1.2)}" font-size="${size}" fill="${color}">${escape(line)}</text>`,
          )
          .join('')
      );
    }
  }
}
export function overlay(
  h: WorkHandle,
  itemId: string,
  original: { width: number; height: number },
  region: Box,
  width: number,
  height: number,
) {
  const rows = h.db
    .prepare(
      "SELECT data_json FROM items WHERE parent_id=? AND kind='stroke' AND owner='user' AND archived_at IS NULL AND hidden=0 ORDER BY z,id",
    )
    .all(itemId);
  if (!rows.length) return;
  const shapes = rows.map((r) =>
    element(strokeDataSchema.parse(JSON.parse(String(r.data_json))), original.width, original.height),
  );
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${region.left} ${region.top} ${region.width} ${region.height}" preserveAspectRatio="none">${shapes.join('')}</svg>`,
  );
}
