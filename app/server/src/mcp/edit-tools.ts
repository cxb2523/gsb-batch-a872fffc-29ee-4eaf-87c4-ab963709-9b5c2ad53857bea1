import { z } from 'zod';
import {
  bounds,
  type Item,
  type Version,
  itemSchema,
  noteFontSizeSchema,
  noteLimits,
  versionSchema,
  strokeDataSchema,
  cspDomainsSchema,
  messageTextSchema,
} from '@sakkan/shared';
import { addNote, defaultAgentNoteWidth } from '../db/annotations.js';
import { fileRecord, type Thumbnails } from '../blobs/store.js';
import { placeItem, placedMediaSize, patchItem, overlapPatch, addVersion, archiveItem } from '../db/canvas.js';
import { emptyRight } from '../db/copies.js';
import { arrange, groupItems, ungroup, setLayer, duplicateItem } from '../db/layout.js';
import { authorize } from '../db/permissions.js';
import { liveItem } from '../db/item-writes.js';
import { fail } from '../works/paths.js';
import type { WorkHandle } from '../works/catalog.js';
import { id, label, result, type Tool } from './tools.js';
import { addLayer } from '../db/layers.js';
import { region } from './read-tools.js';
import { mediaDimension, mediaInput, withImportedMedia, readLayerMedia } from './media-input.js';

const { x, y, w, h: height, rotation } = itemSchema.shape;
const position = { x: x.optional(), y: y.optional() };
const size = { w: w.optional(), h: height.optional() };
const designSize = { w: mediaDimension.optional(), h: mediaDimension.optional() };
const title = label.optional();
const move = z.strictObject({ item_id: id, x, y, ...size });
const [drawing, textMark] = strokeDataSchema.options;
const automaticStyle = { color: true, width: true } as const;
const mark = z.discriminatedUnion('tool', [drawing.omit(automaticStyle), textMark.omit(automaticStyle)]);
const protectedEdit = ' Requires edit or full permission; locked or actively edited targets cannot be changed.';

export type CommentTarget = {
  thread_id: string;
  point: { x: number; y: number };
  item?: Item;
};
type CommentTargetLookup = () => CommentTarget | undefined;

function commentPlacement(
  h: WorkHandle,
  target: CommentTarget | undefined,
  coords: { x?: number; y?: number },
  size: { w: number; h: number },
) {
  const { x, y } = coords;
  if (!target) return {};
  const { point, item } = target;
  const omitted = x === undefined && y === undefined;
  const copiedPoint =
    x !== undefined && y !== undefined && Math.abs(x - point.x) <= 0.5 && Math.abs(y - point.y) <= 0.5;
  if (!omitted && !copiedPoint) return {};
  if (item) {
    const box = bounds(item);
    return {
      x: emptyRight(h, { x: 0, y: box.y, w: size.w, h: size.h, rotation: 0 }, item),
      y: box.y,
    };
  }
  return {
    x: emptyRight(h, { x: 0, y: point.y, w: size.w, h: size.h, rotation: 0 }, undefined, point.x),
    y: point.y,
  };
}

// Match the browser's agent note box: 34px + 10px horizontal insets, 6px vertical padding,
// 16/12 line height and at most eight lines. Glyph advances approximate plain-text wrapping.
function estimatedNoteSize(text: string, w = defaultAgentNoteWidth, font = 12) {
  const innerWidth = Math.max(1, w - 44);
  let lines = 1,
    used = 0;
  for (const glyph of text.trimEnd().replace(/\r\n?/g, '\n')) {
    const advance = glyph.codePointAt(0)! <= 0xff ? 0.55 * font : font;
    if (glyph === '\n' || (used > 0 && used + advance > innerWidth)) {
      lines++;
      used = 0;
      if (lines === 8) break;
    }
    if (glyph !== '\n') used += advance;
  }
  return { w, h: 12 + (lines * font * 16) / 12 };
}

function checkVersionTarget(h: WorkHandle, itemId: string, parentId?: string) {
  const item = liveItem(h, itemId);
  if (!['image', 'video', 'html'].includes(item.kind)) fail(400, '這種物件不能加入版本');
  if (parentId && !h.db.prepare('SELECT 1 FROM versions WHERE id=? AND item_id=?').get(parentId, item.id))
    fail(400, '版本不屬於這個物件');
}

function enqueuePreview(h: WorkHandle, thumbs: Thumbnails | undefined, version: Version) {
  if (version.poster_sha || version.mime.startsWith('image/'))
    thumbs?.enqueue(h, fileRecord(h, version.poster_sha ?? version.blob_sha));
}
function imageTools(tool: Tool, h: WorkHandle, commentTarget: CommentTargetLookup, thumbs?: Thumbnails) {
  tool(
    'place_item',
    'Place raster images, native .psd/.psb files, SVG, animated GIF/WebP, MP4/WebM video, HTML, or Markdown at world x,y. Supply media.path, media.url, media.base64 with mime, media.html, or media.markdown. HTML and Markdown accept csp_domains and design dimensions w/h. When the prompt includes place_here, omit both x and y to place the item in the first free spot to the right of the commented item (or starting at a blank-canvas comment). Without a current comment (including terminal turns), omitted coordinates use a free spot. Requires edit or full permission.',
    {
      media: mediaInput,
      csp_domains: cspDomainsSchema.optional(),
      ...position,
      ...designSize,
      title,
    },
    async ({ media, csp_domains, ...options }, actor, signal) => {
      authorize(h, actor, 'place');
      const placed = await withImportedMedia(
        h,
        media,
        { csp_domains, w: options.w, h: options.h },
        (imported) => {
          const design = imported.displaySize ?? imported;
          const w = imported.file.mime === 'text/html' ? imported.width : options.w;
          return placeItem(h, actor, imported.file, {
            ...options,
            ...commentPlacement(h, commentTarget(), options, placedMediaSize(design, w)),
            title: options.title ?? imported.originalName,
            w,
            design,
            media_json: imported.media_json,
            sourceUrl: 'url' in media ? media.url : undefined,
          });
        },
        signal,
      );
      enqueuePreview(h, thumbs, placed.version);
      return result(placed);
    },
  );
  tool(
    'update_item',
    'Change world position, size, rotation (degrees), title or current version of item_id. A version must belong to the item. A group can be moved, but its members determine its size and angle. Images accept overlap styling: blend_mode, opacity, clipping, layer_group (null to leave the folder) and layer_comps (null to clear). Notes accept font_size (integer, 6–400 px). For agent notes, w (at least 80 px) sets the wrapping width; h (at least 32 px) fixes the height and clips overflow. Changing only w preserves automatic height or the existing fixed height.' +
      protectedEdit,
    {
      item_id: id,
      ...position,
      ...size,
      ...overlapPatch.shape,
      font_size: noteFontSizeSchema.optional(),
      rotation: rotation.optional(),
      title,
      current_version_id: id.optional(),
    },
    ({ item_id, ...fields }, actor) => result(patchItem(h, actor, item_id, fields)),
  );
  tool(
    'add_version',
    'Add raster image, native .psd/.psb, SVG, animated image, MP4/WebM video, HTML, or Markdown to item_id and make it current. media may be path, url, base64 with mime, HTML text or Markdown text; HTML and Markdown may set csp_domains and w/h design dimensions. Optionally record source_tool, generation metadata and parent version ID. Requires edit or full permission.',
    {
      item_id: id,
      media: mediaInput,
      csp_domains: cspDomainsSchema.optional(),
      ...designSize,
      source_tool: label.optional(),
      gen_meta: versionSchema.shape.gen_meta_json.unwrap().optional(),
      parent_version_id: id.optional(),
    },
    async (
      { item_id, media, csp_domains, w, h: designHeight, source_tool, gen_meta, parent_version_id },
      actor,
      signal,
    ) => {
      authorize(h, actor, 'version');
      checkVersionTarget(h, item_id, parent_version_id);
      const metadata = 'url' in media ? { ...gen_meta, source_url: media.url } : gen_meta;
      const added = await withImportedMedia(
        h,
        media,
        { csp_domains, w, h: designHeight },
        (imported) =>
          addVersion(h, actor, item_id, {
            blob_sha: imported.file.sha,
            mime: imported.file.mime,
            width: imported.width,
            height: imported.height,
            media_json: imported.media_json,
            source_tool: source_tool ?? null,
            gen_meta_json: metadata ?? null,
            parent_version_id: parent_version_id ?? null,
          }),
        signal,
      );
      enqueuePreview(h, thumbs, added.version);
      return result(added);
    },
  );
}

export function editTools(tool: Tool, h: WorkHandle, commentTarget: CommentTargetLookup, thumbs?: Thumbnails) {
  imageTools(tool, h, commentTarget, thumbs);
  tool(
    'add_layer',
    'Overlay a named candidate image on the current version. Aspect ratio must match within 1%; optional normalized region {x,y,w,h} makes pixels outside it transparent. Requires edit or full permission; a protected target produces a copy.',
    { item_id: id, image: mediaInput, name: label, region: region.optional() },
    async ({ item_id, image, name, region }, actor, signal) =>
      result(await addLayer(h, actor, item_id, () => readLayerMedia(image, signal), name, region, signal)),
  );
  tool(
    'arrange',
    'Move items in one history step. Each entry in moves gives item_id, world x,y and optional w,h. Do not include a group together with its members.' +
      protectedEdit,
    { moves: z.array(move).min(1) },
    ({ moves }, actor) => result(arrange(h, actor, moves)),
  );
  tool(
    'group_items',
    'Group distinct item_ids under an optional title. Do not include annotations or a group alongside its members.' +
      protectedEdit,
    { item_ids: z.array(id).min(1), title },
    ({ item_ids, title }, actor) => result(groupItems(h, actor, item_ids, title)),
  );
  tool(
    'ungroup',
    'Dissolve group_id and keep its members on the canvas. The target must be a group.' + protectedEdit,
    { group_id: id },
    ({ group_id }, actor) => result(ungroup(h, actor, group_id)),
  );
  tool(
    'set_layer',
    'Change the stacking order or visibility of item_id; use hidden=true to hide. Provide order or hidden. This does not edit internal image layers.' +
      protectedEdit,
    { item_id: id, order: z.enum(['front', 'back', 'up', 'down']).optional(), hidden: z.boolean().optional() },
    ({ item_id, ...fields }, actor) => result(setLayer(h, actor, item_id, fields)),
  );
  tool(
    'duplicate_item',
    'Copy item_id to optional world x,y. Requires edit or full permission and an existing, unarchived target.',
    { item_id: id, ...position },
    ({ item_id, x, y }, actor) => result(duplicateItem(h, actor, item_id, x, y)),
  );
  tool(
    'archive_item',
    'Archive item_id and its descendants. Requires full permission; locked or actively edited objects block archival.',
    { item_id: id },
    ({ item_id }, actor) => result(archiveItem(h, actor, item_id)),
  );
  tool(
    'add_note',
    'Place a Markdown note at optional world x,y. Optional w sets its wrapping width (at least 80 px; default 220 px). Height follows the content up to eight lines. Optional font_size sets the text size (integer, 6–400 px); the default is 12 px. Pass item_id to point to that item. Without coordinates, place the note 16px to the right of the target’s top-right corner. With no target and a prompt containing place_here, omit x and y to place the note in the first free spot to the right of the commented item (or starting at a blank-canvas comment). Without a current comment (including terminal turns), omitted coordinates use a free spot. Optional marks use 0–1 coordinates on the original image, even when protected. Available at every permission.',
    {
      text: messageTextSchema,
      ...position,
      w: w.min(noteLimits.minWidth).optional(),
      font_size: noteFontSizeSchema.optional(),
      item_id: id.optional(),
      marks: z
        .array(mark)
        .optional()
        .describe(
          'Optional annotations on item_id using flat normalized 0–1 image coordinates (top-left origin): pen=[x1,y1,x2,y2,...] (min 1 pair), ellipse=[x1,y1,x2,y2] bounding-box corners, arrow=[x1,y1,x2,y2] tail→arrowhead, text=[x,y] top-left anchor with text.',
        ),
    },
    (input, actor) =>
      result(
        addNote(h, actor, {
          ...input,
          ...(!input.item_id &&
            commentPlacement(h, commentTarget(), input, estimatedNoteSize(input.text, input.w, input.font_size))),
        }),
      ),
  );
}
