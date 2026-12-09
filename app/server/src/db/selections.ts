import { ulid } from 'ulid';
import {
  intersection,
  titleOf,
  selectionSchema,
  type CapturedTile,
  type Item,
  type RequestOf,
  type Selection,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail, localClock } from '../works/paths.js';
import { storedPath, cleanScreenshot, putFile, type PendingFiles } from '../blobs/store.js';
import { decode, getItem, insert } from './records.js';

type Input = RequestOf<'createMessage'>['body']['selections'][number];
const recapture = () => fail(400, '截圖的圖片清單或範圍不完整，請重新截圖');
const mediaItem = (item?: Item) => !!item && ['html', 'video', 'image'].includes(item.kind);

// For an old whole-media selection the selected original is explicit, even after a version switch.
// For an old region only untouched, top-level cards still have their (only) capture-time transform.
// Never fill in missing refs with current versions; reject ambiguous legacy input and request a new PNG.
function legacyCapture(h: WorkHandle, input: Input, item?: Item): CapturedTile[] | undefined {
  if (
    item &&
    input.kind === 'element' &&
    mediaItem(item) &&
    input.images.length === 1 &&
    input.images[0].item_id === item.id
  )
    return;
  const bound = input.kind === 'area' && item;
  const rows = h.db
    .prepare(
      `SELECT id,current_version_id,x,y,w,h,rotation,rev,parent_id,hidden FROM items
    WHERE kind IN ('image','video','html') ${bound ? 'AND id=?' : ''}`,
    )
    .all(...(bound ? [bound.id] : []));
  return rows.flatMap((row) => {
    if (row.rev !== 1 || row.parent_id !== null) recapture();
    return row.hidden
      ? []
      : [
          {
            item_id: String(row.id),
            version_id: row.current_version_id === null ? null : String(row.current_version_id),
            x: Number(row.x),
            y: Number(row.y),
            w: Number(row.w),
            h: Number(row.h),
            rotation: Number(row.rotation),
          },
        ];
  });
}

function capturedHits(h: WorkHandle, input: Input, capture: CapturedTile[]) {
  const hits = new Map<string, NonNullable<ReturnType<typeof intersection>>>();
  const versions = new Map(
    input.images
      .filter((i) => input.kind !== 'area' || !input.item_id || i.item_id === input.item_id)
      .map((image) => [image.item_id, image.version_id]),
  );
  const version = h.db.prepare('SELECT 1 FROM versions WHERE id=? AND item_id=?');
  const unversioned = h.db.prepare("SELECT 1 FROM items WHERE id=? AND kind IN ('image','video','html')");
  for (const tile of capture) {
    const { item_id, version_id } = tile;
    if (version_id ? !version.get(version_id, item_id) : !unversioned.get(item_id)) fail(400, '截圖版本不屬於這張圖');
    const hit = intersection(tile, input.world_rect_json);
    if (!hit) continue;
    hits.set(item_id, hit);
    if (input.kind === 'area' && input.item_id && input.item_id !== item_id) continue;
    if (version_id) {
      if (versions.get(item_id) !== version_id) recapture();
      versions.delete(item_id);
    }
  }
  if (versions.size) recapture();
  return hits;
}

function describe(h: WorkHandle, input: Input) {
  const rect = input.world_rect_json;
  const item = input.item_id ? getItem(h.db, h.id, input.item_id) : undefined;
  const { capture, area_corners, stroke, ...media } = input.context ?? {};
  if (area_corners || stroke) fail(400, '歷史框座標由伺服器計算');
  if (!capture && item?.archived_at) fail(404, '選取的物件已封存');
  const manifest = capture ?? legacyCapture(h, input, item);
  const hits = manifest && capturedHits(h, input, manifest);
  if (manifest && item && mediaItem(item) && !hits?.has(item.id)) recapture();
  const boundArea = item && input.kind === 'area' ? hits?.get(item.id) : undefined;
  if (input.kind === 'area' && item && !boundArea) recapture();
  const query = h.db.prepare(
    `SELECT i.kind,i.data_json,v.num,f.rel_path,v.gen_meta_json FROM items i JOIN versions v ON v.item_id=i.id JOIN files f ON f.sha=v.blob_sha WHERE i.id=? AND v.id=?`,
  );
  const refs = new Set<string>();
  const images = input.images.flatMap(({ item_id, version_id }) => {
    const row = query.get(item_id, version_id) ?? fail(400, '截圖版本不屬於這張圖');
    // A split area only refers to its own image, even if a client supplied neighbours as well.
    if (boundArea && item_id !== item?.id) return [];
    const data = decode(row);
    refs.add(String(row.rel_path));
    const url = data.gen_meta_json?.source_url;
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) refs.add(url);
    return [
      {
        id: item_id,
        version_id,
        num: Number(row.num),
        title: titleOf({ kind: row.kind as Item['kind'], data_json: data.data_json }),
        hit: hits?.get(item_id),
      },
    ];
  });
  const single = !item && images.length === 1 && images[0].hit?.norm ? images[0] : undefined;
  const image = item ? images.find((i) => i.id === item.id) : single;
  const itemId = item?.id ?? single?.id ?? null;
  const area = boundArea ?? single?.hit;
  let context = { ...media, ...(area && { area_corners: area.areaCorners }) };
  if (context?.group) {
    const { id } = context.group;
    const selected = item ?? (itemId ? getItem(h.db, h.id, itemId) : undefined);
    let parentId = selected?.parent_id;
    const seen = new Set<string>();
    let group: Item | undefined;
    while (!selected?.archived_at && parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = getItem(h.db, h.id, parentId);
      if (parent.kind !== 'group' || parent.archived_at) break;
      if (parent.id === id) {
        group = parent;
        break;
      }
      parentId = parent.parent_id;
    }
    if (!group) fail(400, '選取的物件不在這個群組裡');
    context = { ...context, group: { id, name: titleOf(group) } };
  }
  return {
    kind: input.kind,
    item_id: itemId,
    context_json: Object.keys(context).length ? context : null,
    item_title: item ? titleOf(item) : (single?.title ?? null),
    version_id: image?.version_id ?? null,
    version_num: image?.num ?? null,
    world_rect_json: rect,
    norm_rect_json: area?.clipped ?? (mediaItem(item) ? { x: 0, y: 0, w: 1, h: 1 } : null),
    image_refs_json: [...refs],
  };
}
export async function prepareScreenshots(inputs: Input[]) {
  const shots = [];
  for (const input of inputs) {
    const bytes = Buffer.from(input.screenshot.slice(input.screenshot.indexOf(',') + 1), 'base64');
    shots.push({ input, ...(await cleanScreenshot(bytes)) });
  }
  return shots;
}
export function saveSelections(
  h: WorkHandle,
  messageId: string,
  shots: Awaited<ReturnType<typeof prepareScreenshots>>,
  pending: PendingFiles,
) {
  const clock = localClock();
  return shots.map(({ input, bytes, meta }) => {
    const fields = describe(h, input);
    const file = putFile(h, bytes, { kind: 'selection', clock }, meta, pending);
    const selection = selectionSchema.parse({
      ...fields,
      id: ulid(),
      message_id: messageId,
      screenshot_blob: file.sha,
    });
    const { version_num, ...row } = selection;
    insert(h.db, 'selections', row);
    return absoluteRefs(h, selection);
  });
}
export function absoluteRefs(h: WorkHandle, selection: Selection): Selection {
  // Stroke rows contain default card dimensions, not their rendered bounds. Identify them
  // on read as well, so archived selections created before this field require no migration.
  const stroke =
    selection.kind === 'element' &&
    selection.item_id &&
    !selection.version_id &&
    h.db.prepare("SELECT 1 FROM items WHERE id=? AND kind='stroke'").get(selection.item_id);
  return {
    ...selection,
    ...(stroke && { context_json: { ...selection.context_json, stroke: true } }),
    image_refs_json: selection.image_refs_json.map((ref) => (/^https?:\/\//i.test(ref) ? ref : storedPath(h, ref))),
  };
}
