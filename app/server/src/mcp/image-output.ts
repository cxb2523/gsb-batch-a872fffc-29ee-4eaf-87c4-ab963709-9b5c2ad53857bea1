import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { renderLayers, regionPixels, type Region } from '../blobs/layer-image.js';
import { listLayers } from '../db/layer-records.js';
import { mediaKind, visibleLayers, type FileRecord, type PsdBBox } from '@sakkan/shared';
import {
  allLayers,
  composeRaw,
  composePng,
  compState,
  effectiveLayers,
  psdAssetPath,
  psdDir,
} from '../blobs/psd-composite.js';
import { readPsdDocument, renderJob } from '../http/psd-routes.js';
import { filePath, fileRecord } from '../blobs/store.js';
import { liveItem } from '../db/item-writes.js';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { overlay } from './annotation-overlay.js';
import { text } from './tools.js';

type LayerFrame = { width: number; height: number; bbox: PsdBBox };
async function preview(
  h: WorkHandle,
  input: Buffer,
  maxSize: number,
  region?: Region,
  annotate?: string,
  png = false,
  frame?: LayerFrame,
) {
  const image = sharp(input, { pages: 1 }).autoOrient();
  const {
    autoOrient: { width, height },
  } = await image.metadata();
  const box = regionPixels(width, height, region);
  if (region) image.extract(box);
  const scale = Math.min(1, maxSize / Math.max(box.width, box.height));
  const outputWidth = Math.max(1, Math.round(box.width * scale));
  const outputHeight = Math.max(1, Math.round(box.height * scale));
  image.resize(outputWidth, outputHeight, { fit: 'fill' });
  if (annotate) {
    // PSD layer PNGs have tight bounds; user marks are always in full-document coordinates.
    const sx = frame ? (frame.bbox.right - frame.bbox.left) / width : 1;
    const sy = frame ? (frame.bbox.bottom - frame.bbox.top) / height : 1;
    const crop = frame
      ? {
          left: frame.bbox.left + box.left * sx,
          top: frame.bbox.top + box.top * sy,
          width: box.width * sx,
          height: box.height * sy,
        }
      : box;
    const svg = overlay(h, annotate, frame ?? { width, height }, crop, outputWidth, outputHeight);
    if (svg) image.composite([{ input: svg }]);
  }
  const bytes = await (png ? image.png() : image.webp()).toBuffer();
  return { type: 'image' as const, mimeType: png ? 'image/png' : 'image/webp', data: bytes.toString('base64') };
}
export async function imageContent(
  h: WorkHandle,
  file: FileRecord,
  maxSize: number,
  region?: Region,
  annotate?: string,
  versionId?: string,
  png = false,
) {
  const path = filePath(h, file);
  const layers = versionId ? visibleLayers(listLayers(h, versionId)) : [];
  return preview(
    h,
    layers.length ? await renderLayers(h, path, layers) : await readFile(path),
    maxSize,
    region,
    annotate,
    png,
  );
}
async function psdPreview(
  h: WorkHandle,
  itemId: string,
  versionId: string,
  poster: string | null,
  maxSize: number,
  region?: Region,
  annotate?: string,
  compId?: string,
  layerId?: string,
) {
  // A stored poster doesn't need a render slot or the (potentially multi-MiB) layer manifest.
  if (
    !layerId &&
    !compId &&
    poster &&
    h.db
      .prepare(
        "SELECT 1 FROM psd_documents WHERE version_id=? AND item_id=? AND json_extract(manifest_json,'$.hasCompositePreview')=1 AND json_extract(state_json,'$.useOriginalComposite')=1",
      )
      .get(versionId, itemId)
  )
    return { info: {}, image: await imageContent(h, fileRecord(h, poster), maxSize, region, annotate) };
  // Load the requested version's tree inside the job: a queued reset/merge may have removed an old asset.
  return renderJob(h, async () => {
    const { manifest, state } = readPsdDocument(h, itemId, versionId);
    const dir = psdDir(h.dir, versionId);
    if (layerId) {
      const node =
        Array.from(allLayers(effectiveLayers(manifest, state))).find((n) => n.id === layerId) ??
        fail(400, '找不到指定的 PSD 圖層');
      const asset = node.assets?.original ?? node.assets?.proxy;
      const { bbox } = node;
      const width = bbox.right - bbox.left,
        height = bbox.bottom - bbox.top;
      if (!asset && (width <= 0 || height <= 0 || !Array.from(allLayers(node.children ?? [])).some((l) => l.assets)))
        fail(400, 'PSD 圖層沒有可預覽的像素');
      const rawLeaf =
        asset &&
        !node.children &&
        !node.mask &&
        !node.realMask &&
        !node.vectorMaskPaths &&
        !node.effects &&
        node.opacity === 1 &&
        node.fillOpacity === 1;
      const bytes = rawLeaf
        ? await readFile(psdAssetPath(dir, asset))
        : await sharp(await composeRaw(dir, [{ ...node, visible: true, clipping: false }], bbox), {
            raw: { width, height, channels: 4 },
          })
            .png()
            .toBuffer();
      return {
        info: { layer_id: node.id, layer_name: node.name },
        image: await preview(h, bytes, maxSize, region, annotate, false, {
          width: manifest.width,
          height: manifest.height,
          bbox,
        }),
      };
    }
    if (compId && ![...manifest.layerComps, ...state.userComps].some((c) => c.id === compId))
      fail(400, '找不到指定的 PSD 圖層組合');
    const image = await preview(
      h,
      await composePng(dir, manifest, compId ? compState(state, compId) : state),
      maxSize,
      region,
      annotate,
    );
    return { info: compId ? { comp_id: compId } : {}, image };
  });
}
export async function viewImage(
  h: WorkHandle,
  itemId: string,
  version: number | string | undefined,
  maxSize: number,
  region?: Region,
  annotations?: boolean,
  compId?: string,
  layerId?: string,
) {
  const item = liveItem(h, itemId);
  if (compId && layerId) fail(400, 'comp_id 和 layer_id 不能同時指定');
  const psdOnly = () => fail(400, '只有 PSD 版本能使用 comp_id 或 layer_id');
  if (!['image', 'video', 'html'].includes(item.kind)) {
    if (compId || layerId) psdOnly();
    fail(400, '只有圖片可以查看原圖');
  }
  const key = typeof version === 'number' ? 'num' : 'id';
  const row =
    h.db
      .prepare(`SELECT id,blob_sha,num,poster_sha,media_json,mime FROM versions WHERE item_id=? AND ${key}=?`)
      .get(itemId, version ?? item.current_version_id) ?? fail(404, '找不到這張圖的版本');
  const file = fileRecord(h, String(row.blob_sha));
  const meta = row.media_json ? JSON.parse(String(row.media_json)) : null,
    kind = mediaKind(item, { mime: file.mime, media_json: meta });
  const annotate = annotations ? item.id : undefined;
  const caption = {
    item_id: itemId,
    version: row.num,
    path: filePath(h, file),
    kind,
    ...(kind === 'animated' ? { frames: meta.frames, frame: 0 } : {}),
  };
  if (kind === 'psd') {
    const { image, info } = await psdPreview(
      h,
      itemId,
      String(row.id),
      row.poster_sha ? String(row.poster_sha) : null,
      maxSize,
      region,
      annotate,
      compId,
      layerId,
    );
    return { content: [text({ ...caption, ...info }), image] };
  }
  if (compId || layerId) psdOnly();
  if (kind === 'video' || kind === 'html' || kind === 'markdown')
    return {
      content: row.poster_sha
        ? [text(caption), await imageContent(h, fileRecord(h, String(row.poster_sha)), maxSize, region, annotate)]
        : [text({ ...caption, note: '尚無預覽圖' })],
    };
  return {
    content: [text(caption), await imageContent(h, file, maxSize, region, annotate, String(row.id), kind === 'svg')],
  };
}
