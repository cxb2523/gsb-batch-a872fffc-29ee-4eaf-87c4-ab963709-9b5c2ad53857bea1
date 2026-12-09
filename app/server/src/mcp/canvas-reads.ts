import { listLayers } from '../db/layer-records.js';
import { psdSummary, readPsdDocument } from '../http/psd-routes.js';
import { mediaKind, psdMime, titleOf, type Item } from '@sakkan/shared';
import { liveItem } from '../db/item-writes.js';
import { versions } from '../db/records.js';
import { operating } from '../db/runtime.js';
import type { WorkHandle } from '../works/catalog.js';

const numberText = (n: unknown) => String(Math.round(Number(n) * 100) / 100);
function shortTitle(title: string) {
  const chars = Array.from(title.replace(/\s+/gu, ' ').trim());
  return JSON.stringify(chars.length <= 48 ? chars.join('') : chars.slice(0, 47).join('') + '…');
}
export function listCanvas(h: WorkHandle) {
  const rows = h.db
    .prepare(
      `
    WITH version_counts AS (SELECT item_id,count(*) n FROM versions GROUP BY item_id),
      layers AS (SELECT base_version_id,count(*) n FROM image_layers WHERE archived_at IS NULL GROUP BY base_version_id),
      annotations AS (SELECT parent_id,count(*) n FROM items WHERE kind='stroke' AND archived_at IS NULL GROUP BY parent_id),
      feedback AS (SELECT s.item_id,count(DISTINCT m.id) n FROM selections s JOIN messages m ON m.id=s.message_id
        WHERE m.role='user' AND m.status IN ('queued','claimed') GROUP BY s.item_id)
    SELECT i.id,i.kind,i.data_json,i.x,i.y,i.w,i.h,i.z,i.parent_id,i.locked,i.new_by,v.num,v.mime,v.media_json,
      vc.n versions, CASE WHEN p.version_id IS NULL THEN l.n ELSE (
        WITH RECURSIVE nodes(node) AS (SELECT value FROM json_each(p.manifest_json,'$.layers') UNION ALL
          SELECT child.value FROM nodes JOIN json_each(nodes.node,'$.children') child)
        SELECT count(*) FROM nodes) END layers,a.n annotations,f.n feedback FROM items i
    LEFT JOIN versions v ON v.id=i.current_version_id LEFT JOIN version_counts vc ON vc.item_id=i.id
    LEFT JOIN psd_documents p ON p.version_id=v.id AND v.mime=?
    LEFT JOIN layers l ON l.base_version_id=i.current_version_id LEFT JOIN annotations a ON a.parent_id=i.id LEFT JOIN feedback f ON f.item_id=i.id
    WHERE i.archived_at IS NULL AND i.kind <> 'stroke' ORDER BY i.z,i.id`,
    )
    .all(psdMime);
  return (
    rows
      .map((row) => {
        const name = titleOf({ kind: row.kind as Item['kind'], data_json: JSON.parse(String(row.data_json)) });
        const kind = row.mime
          ? mediaKind(
              { kind: String(row.kind) },
              { mime: String(row.mime), media_json: row.media_json ? JSON.parse(String(row.media_json)) : null },
            )
          : row.kind;
        const flags =
          [row.locked && 'locked', operating(h, String(row.id)) && 'operating', row.new_by && 'new']
            .filter(Boolean)
            .join(',') || '-';
        return `${row.id} ${kind} ${shortTitle(name)} v=${row.num ?? '-'}/${row.versions ?? 0} xywh=${[row.x, row.y, row.w, row.h].map(numberText).join(',')} z=${row.z} group=${row.parent_id ?? '-'} layers=${row.layers ?? 0} marks=${row.annotations ?? 0} flags=${flags} feedback=${row.feedback ?? 0}`;
      })
      .join('\n') || 'Canvas is empty.'
  );
}
export function itemDetail(h: WorkHandle, id: string) {
  const item = liveItem(h, id);
  const layers = item.current_version_id ? listLayers(h, item.current_version_id) : [];
  const children = h.db
    .prepare('SELECT id,kind FROM items WHERE parent_id=? AND archived_at IS NULL ORDER BY z,id')
    .all(id);
  const allVersions = versions(h.db, id);
  const current = allVersions.find((v) => v.id === item.current_version_id);
  const psd =
    current?.mime === psdMime && h.db.prepare('SELECT 1 FROM psd_documents WHERE version_id=?').get(current.id)
      ? psdSummary(readPsdDocument(h, id))
      : undefined;
  return {
    item,
    versions: allVersions,
    ...(psd && { psd }),
    layers,
    annotation_count: children.filter((row) => row.kind === 'stroke').length,
    children,
  };
}
