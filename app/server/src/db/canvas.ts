import { z } from 'zod';
import { itemMediaKind } from '../blobs/media.js';
import {
  mediaKind,
  itemSchema,
  labelSchema,
  psdKeySchema,
  noteLimits,
  resizedNoteMode,
  titleOf,
  rest,
  type Actor,
  type Item,
  type RequestOf,
  type FileRecord,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { editCanvas, wasEmptied, type Changes, type Step } from './history.js';
import { change, create, liveItem, writeVersion, type VersionInput } from './item-writes.js';
import { contentTarget, emptyRight } from './copies.js';
import { archiveStamp, getItem } from './records.js';
import { requireAvailable } from './protection.js';

export function createItem(h: WorkHandle, actor: Actor, fields: RequestOf<'createItem'>['body']) {
  return editCanvas(h, actor, 'place', (s) => {
    const item = create(s, fields);
    s.notify({ type: 'item.created', payload: item });
    s.description = { kind: 'place', item };
    return item;
  });
}
export function updateFields(s: Step, item: Item, changes: Changes) {
  if (item.kind === 'group' && (changes.w !== undefined || changes.h !== undefined || changes.rotation !== undefined))
    fail(400, '群組的大小和角度由組員決定');
  if (item.kind === 'note' && (changes.w !== undefined || changes.h !== undefined)) {
    changes = {
      ...changes,
      data_json: {
        ...(changes.data_json ?? item.data_json),
        note_size: resizedNoteMode(item.data_json.note_size, changes.h),
      },
    };
  }
  const result = change(s, item, changes);
  if (item.kind === 'group' && (changes.x !== undefined || changes.y !== undefined)) {
    const dx = result.x - item.x,
      dy = result.y - item.y;
    for (const { id } of s.h.db
      .prepare(
        `WITH RECURSIVE tree(id) AS (SELECT id FROM items WHERE parent_id=? AND archived_at IS NULL AND kind<>'stroke' UNION SELECT i.id FROM items i JOIN tree t ON i.parent_id=t.id WHERE i.archived_at IS NULL AND i.kind<>'stroke') SELECT id FROM tree`,
      )
      .all(item.id)) {
      const member = liveItem(s.h, String(id));
      change(s, member, { x: member.x + dx, y: member.y + dy });
    }
  }
  return result;
}
export const canvasBlendMode = z.enum([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color dodge',
  'color burn',
  'hard light',
  'soft light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);
const opacity = z.number().min(0).max(1);
const groupBlend = z.union([z.literal('pass through'), canvasBlendMode]);
const overlap = { blend_mode: canvasBlendMode, opacity, clipping: z.boolean() };
const folder = z.strictObject({
  id: labelSchema,
  name: labelSchema,
  radio: z.boolean().optional(),
  hidden: z.boolean().optional(),
  blend_mode: groupBlend.optional(),
  opacity: opacity.optional(),
});
const compOverride = z
  .strictObject({
    ...overlap,
    hidden: z.boolean(),
    group_hidden: z.boolean(),
    group_opacity: opacity,
    group_blend_mode: groupBlend,
  })
  .partial();
const comp = z.strictObject({
  id: psdKeySchema,
  name: labelSchema,
  overrides: z.record(itemSchema.shape.id, compOverride),
});
export const overlapPatch = z
  .strictObject({ ...overlap, layer_group: folder.nullable(), layer_comps: comp.array().max(128).nullable() })
  .partial();
type ItemPatch = Omit<RequestOf<'patchItem'>['body'], 'rev'> & { rev?: number; font_size?: number } & z.infer<
    typeof overlapPatch
  >;
type Revision = { item_id: string; rev: number };
export function checkRevisions(items: Item[], revisions: Revision[], batch?: 'moveItems' | 'archiveItems') {
  const latest = items.filter((item, i) => item.rev !== revisions[i]!.rev);
  if (latest.length)
    throw Object.assign(new Error('物件已更新'), {
      statusCode: 409,
      publicBody: batch
        ? rest[batch].errors[409].parse({ latest })
        : rest.patchItem.errors[409].parse({ latest: latest[0] }),
    });
}
export function patchItem(h: WorkHandle, actor: Actor, id: string, patch: ItemPatch) {
  const { rev, title, font_size, blend_mode, opacity, clipping, layer_group, layer_comps, ...fields } = patch;
  editCanvas(h, actor, 'edit', (s) => {
    const item = liveItem(h, id);
    if (rev !== undefined) checkRevisions([item], [{ item_id: id, rev }]);
    if (
      item.kind === 'note' &&
      item.owner !== 'user' &&
      actor !== 'user' &&
      ((fields.w !== undefined && fields.w < noteLimits.minWidth) ||
        (fields.h !== undefined && fields.h < noteLimits.minHeight))
    )
      fail(400, `備註卡最小 ${noteLimits.minWidth}×${noteLimits.minHeight}`);
    if (fields.current_version_id === null && h.db.prepare('SELECT 1 FROM versions WHERE item_id=? LIMIT 1').get(id))
      fail(400, '已有版本的媒體不能清空目前版本');
    if (font_size !== undefined) {
      if (item.kind !== 'note') fail(400, '只有備註卡和說明卡可以調整字級');
      fields.data_json = { ...item.data_json, ...fields.data_json, font_size };
    }
    if (title !== undefined) fields.data_json = { ...item.data_json, ...fields.data_json };
    const style = { blend_mode, opacity, clipping, layer_group, layer_comps };
    if (Object.values(style).some((value) => value !== undefined)) {
      if (item.kind !== 'image') fail(400, '只有圖片可以修改畫布圖層設定');
      const data = { ...item.data_json, ...fields.data_json };
      for (const [key, value] of Object.entries(style)) {
        if (value === null) delete data[key];
        else if (value !== undefined) data[key] = value;
      }
      fields.data_json = data;
    }
    const checked = rest.patchItem.request.safeParse({
      params: { id: h.id, item_id: id },
      body: { ...fields, title, rev: item.rev },
    });
    if (!checked.success) fail(400, '物件欄位無效');
    const changes =
      title === undefined ? fields : { ...fields, data_json: { ...fields.data_json, name: checked.data.body.title! } };
    const result = updateFields(s, item, changes);
    s.description = { kind: 'change', item: result, changes };
  });
  return getItem(h.db, h.id, id);
}
function setArchived(s: Step, item: Item, stamp: string | null) {
  const { h, actor } = s;
  const rows = h.db
    .prepare(
      `WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT i.id FROM items i JOIN tree ON i.parent_id=tree.id WHERE i.archived_at IS ?) SELECT id FROM tree`,
    )
    .all(item.id, item.archived_at);
  for (const row of rows) {
    const member = getItem(h.db, h.id, String(row.id));
    requireAvailable(h, actor, member);
    s.write(member, { archived_at: stamp });
  }
}
function restoreParents(s: Step, item: Item) {
  const { h, actor } = s;
  const parents: Item[] = [];
  let id = item.parent_id;
  while (id) {
    const parent = getItem(h.db, h.id, id);
    if (!parent.archived_at) break;
    if (!wasEmptied(h, parent)) fail(409, '請先還原上層物件');
    parents.push(parent);
    id = parent.parent_id;
  }
  for (const parent of parents.reverse()) {
    requireAvailable(h, actor, parent);
    s.write(parent, { archived_at: null });
  }
}
export function archiveItem(h: WorkHandle, actor: Actor, id: string, archive = true) {
  editCanvas(h, actor, 'archive', (s) => {
    const item = getItem(h.db, h.id, id);
    if (archive === !!item.archived_at) fail(409, '物件已處於指定狀態');
    if (!archive) {
      if (wasEmptied(h, item)) fail(409, '請先還原組員，或復原封存的那一步');
      restoreParents(s, item);
    }
    setArchived(s, item, archive ? archiveStamp(h.db) : null);
    s.description = { kind: archive ? 'archive' : 'restore', item };
  });
  return getItem(h.db, h.id, id);
}
export function archiveItems(h: WorkHandle, actor: Actor, revisions: Revision[]) {
  editCanvas(h, actor, 'archive', (s) => {
    const ids = new Set(revisions.map((entry) => entry.item_id));
    if (!ids.size || ids.size !== revisions.length) fail(400, '請指定不同的物件');
    const items = revisions.map(({ item_id }) => getItem(h.db, h.id, item_id));
    checkRevisions(items, revisions, 'archiveItems');
    const stamp = archiveStamp(h.db);
    for (const item of items) {
      if (item.archived_at) fail(409, '物件已處於指定狀態');
      // Archiving an ancestor already includes any explicitly selected descendants.
      let parent = item.parent_id;
      while (parent && !ids.has(parent)) parent = getItem(h.db, h.id, parent).parent_id;
      if (!parent) setArchived(s, item, stamp);
    }
    s.description = { kind: 'archive', count: items.length, item: items[0]! };
  });
  return revisions.map(({ item_id }) => getItem(h.db, h.id, item_id));
}
export function addVersion(h: WorkHandle, actor: Actor, id: string, fields: VersionInput) {
  return editCanvas(h, actor, 'version', (s) => {
    if (!rest.createVersion.request.safeParse({ params: { id: h.id, item_id: id }, body: fields }).success)
      fail(400, '版本欄位無效');
    const original = liveItem(h, id);
    if (!['image', 'video', 'html'].includes(original.kind)) fail(400, '這種物件不能加入版本');
    if (
      fields.parent_version_id &&
      !h.db.prepare('SELECT 1 FROM versions WHERE id=? AND item_id=?').get(fields.parent_version_id, id)
    )
      fail(400, '版本不屬於這個物件');
    const target = contentTarget(s, original);
    const source = fields.parent_version_id ?? original.current_version_id;
    const parent = target.copied_from ? target.item.current_version_id : source;
    const version = writeVersion(s, target.item, { ...fields, parent_version_id: parent }, false, source ?? undefined);
    const item = getItem(h.db, h.id, target.item.id);
    s.description = { kind: 'version', item, version: version.num };
    return { ...target, item, version };
  });
}
export function placedMediaSize(design: { width: number; height: number }, w = design.width) {
  return { w, h: (design.height * w) / design.width };
}
type PlaceOptions = {
  title?: string;
  x?: number;
  y?: number;
  topRight?: { x: number; y: number };
  w?: number;
  design?: { width: number; height: number };
  sourceUrl?: string;
  media_json?: import('@sakkan/shared').Version['media_json'];
  source_version_id?: string;
  at_sec?: number;
};
export function placeItem(h: WorkHandle, actor: Actor, file: FileRecord, options: PlaceOptions = {}) {
  return editCanvas(h, actor, 'place', (s) => placeItemInStep(s, file, options));
}
export function placeItemInStep(s: Step, file: FileRecord, options: PlaceOptions) {
  const { h } = s;
  const source = options.source_version_id
    ? h.db
        .prepare(
          'SELECT i.*,v.mime,v.media_json FROM versions v JOIN items i ON i.id=v.item_id WHERE v.id=? AND i.archived_at IS NULL',
        )
        .get(options.source_version_id)
    : undefined;
  if (options.source_version_id && !source) fail(400, '找不到來源版本');
  const original = source ? liveItem(h, String(source.id)) : undefined;
  const sourceKind =
    original && source
      ? mediaKind(original, {
          mime: String(source.mime),
          media_json: source.media_json ? JSON.parse(String(source.media_json)) : null,
        })
      : undefined;
  if (sourceKind && (sourceKind === 'image' || file.mime !== 'image/png')) fail(400, '定格需要媒體來源和 PNG 圖片');
  if (options.at_sec !== undefined && sourceKind !== 'video') fail(400, '只有影片定格能指定時間');
  const design = original ? file : (options.design ?? file);
  const { w, h: height } = placedMediaSize(design, original?.w ?? options.w);
  const topRight = options.x === undefined && options.y === undefined ? options.topRight : undefined;
  const y = original?.y ?? options.y ?? topRight?.y ?? 0,
    x = original
      ? original.x + original.w + 24
      : (options.x ?? (topRight ? topRight.x - w : emptyRight(h, { x: 0, y, w, h: height, rotation: 0 })));
  const kind = itemMediaKind(file.mime);
  const item = create(s, {
    kind,
    x,
    y,
    w,
    h: height,
    data_json: {
      name: original ? `${titleOf(original)} 定格` : (options.title ?? '圖片'),
    },
  });
  const version = writeVersion(
    s,
    item,
    {
      parent_version_id: null,
      blob_sha: file.sha,
      mime: file.mime,
      width: file.mime === 'text/html' ? design.width : file.width,
      height: file.mime === 'text/html' ? design.height : file.height,
      source_tool: null,
      gen_meta_json: options.sourceUrl
        ? { source_url: options.sourceUrl }
        : options.source_version_id
          ? {
              frame_from: {
                kind: sourceKind!,
                at_sec: options.at_sec ?? 0,
              },
            }
          : null,
      media_json: options.media_json ?? null,
    },
    true,
  );
  if (options.source_version_id) {
    s.h.db
      .prepare('INSERT INTO lineage(child_version_id,source_version_id,relation) VALUES(?,?,?)')
      .run(version.id, options.source_version_id, 'frame_from');
  }
  s.description = { kind: 'place', item };
  return { item: { ...item, current_version_id: version.id }, version };
}
