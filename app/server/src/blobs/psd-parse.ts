import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, isMarkedAsUntransferable, parentPort, workerData } from 'node:worker_threads';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { copyFileSync, constants, existsSync, mkdirSync, rmSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { ulid } from 'ulid';
import {
  readPsd,
  initializeCanvas,
  getCompositeImageData,
  getLayerImageData,
  getLayerMaskImageData,
  getLayerRealMaskImageData,
  type Layer,
  type LayerMaskData,
  type PixelData,
} from 'ag-psd';
import {
  psdMime,
  psdManifestSchema,
  initialPsdState,
  psdBudget,
  PSD_BUDGET_MESSAGES,
  PSD_BLEND_MODES,
  type PsdBudget,
  type PsdLayerNode,
  type PsdBBox,
  type PsdManifest,
  type PsdLayerComp,
  type PsdMaskMeta,
  type PsdViewState,
} from '@sakkan/shared';
import { onRollback } from '../db/schema.js';
import { fail, directPath } from '../works/paths.js';
import { getSettings } from '../works/settings.js';
import { settingsName } from '../works/storage-migration.js';
import type { WorkHandle } from '../works/catalog.js';
import { allLayers, boundsOf, composePng, psdAssetPath, psdDir, psdJob } from './psd-composite.js';

export function workPsdBudget(h: WorkHandle): PsdBudget {
  return psdBudget(getSettings(directPath(h.root, settingsName)).psd_max_mb);
}
const parseBudgetError = (budget: PsdBudget) => `${PSD_BUDGET_MESSAGES.parse}（目前上限 ${budget.psdMaxMb} MB）`;
const overBudget = (budget: PsdBudget) => fail(413, parseBudgetError(budget));
function checkSize(w: number, h: number, depth: number, budget: PsdBudget) {
  if (w < 0 || h < 0) fail(400, 'PSD 圖層邊界無效');
  if (
    w > budget.maxSide ||
    h > budget.maxSide ||
    w * h > budget.maxPixels ||
    w * h * 4 * Math.max(1, depth / 8) > budget.maxDecodedBytes
  )
    overBudget(budget);
}
export function inspectPsdHeader(buf: Buffer, size: number, psdMaxMb?: number) {
  const budget = psdBudget(psdMaxMb);
  if (size > budget.maxFileBytes) fail(413, `${PSD_BUDGET_MESSAGES.file}（目前上限 ${budget.psdMaxMb} MB）`);
  if (buf.length < 26 || buf.toString('ascii', 0, 4) !== '8BPS' || ![1, 2].includes(buf.readUInt16BE(4)))
    fail(400, 'PSD / PSB 檔頭無效');
  const height = buf.readUInt32BE(14),
    width = buf.readUInt32BE(18),
    depth = buf.readUInt16BE(22);
  checkSize(width, height, depth, budget);
  if (!width || !height) fail(400, 'PSD 畫布沒有尺寸');
  const channels = buf.readUInt16BE(12);
  if (channels * width * height * Math.max(1, depth / 8) > budget.maxDecodedBytes) overBudget(budget);
  return {
    mime: psdMime,
    width,
    height,
    media_json: { format: 'psd' as const, is_psb: buf.readUInt16BE(4) === 2, layer_count: 0 },
  };
}
// The ag-psd Node adapter normally supplies Canvas; only the straight pixel allocator is needed here.
initializeCanvas(
  () => {
    throw Error('PSD 不使用 Canvas');
  },
  (width, height) =>
    ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' }) as ImageData,
);
function bbox(b: Partial<PsdBBox>): PsdBBox {
  return { top: b.top ?? 0, left: b.left ?? 0, bottom: b.bottom ?? 0, right: b.right ?? 0 };
}
function checkTree(layers: Layer[], canvasPixels: number, depth: number, budget: PsdBudget) {
  let total = canvasPixels,
    count = 0;
  function visit(layers: Layer[], level: number) {
    if (level > 32) overBudget(budget);
    for (const l of layers) {
      if (++count > budget.maxLayers) overBudget(budget);
      for (const b of [l, l.mask, l.realMask])
        if (b) {
          const { left, top, right, bottom } = bbox(b),
            w = right - left,
            h = bottom - top;
          checkSize(w, h, depth, budget);
          total += w * h;
        }
      if (total * Math.max(1, depth / 8) > budget.maxTotalPixels) overBudget(budget);
      if (l.children) visit(l.children, level + 1);
    }
  }
  visit(layers, 0);
  return count;
}
function rgba8(p: PixelData) {
  const { data } = p;
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray)
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const out = Buffer.allocUnsafe(data.length),
    scale = data instanceof Uint16Array ? 1 / 257 : 255;
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.min(255, Math.max(0, data[i] * scale)));
  return out;
}
function profileName(icc: Buffer) {
  if (icc.length < 132) return;
  const count = icc.readUInt32BE(128);
  for (let i = 132; i + 12 <= icc.length && i < 132 + 12 * count; i += 12) {
    if (icc.toString('ascii', i, i + 4) !== 'desc') continue;
    const start = icc.readUInt32BE(i + 4),
      end = start + icc.readUInt32BE(i + 8);
    if (end > icc.length || start + 12 > end) continue;
    if (icc.toString('ascii', start, start + 4) === 'desc')
      return icc
        .toString('latin1', start + 12, Math.min(end, start + 12 + icc.readUInt32BE(start + 8), start + 524))
        .replace(/\0.*$/s, '');
    if (icc.toString('ascii', start, start + 4) === 'mluc' && start + 28 <= end) {
      const o = start + icc.readUInt32BE(start + 24),
        n = icc.readUInt32BE(start + 20);
      if (o + n <= end) return new TextDecoder('utf-16be').decode(icc.subarray(o, o + Math.min(512, n)));
    }
  }
}
// Raw libvips inputs have no embedded profile. Attach the original *input* profile before converting;
// withIccProfile(source) alone would do the opposite (transform to that output profile).
function profileChunk(icc: Buffer) {
  const payload = Buffer.concat([Buffer.from('iCCPPSD\0\0', 'latin1'), deflateSync(icc)]);
  const chunk = Buffer.alloc(payload.length + 8);
  chunk.writeUInt32BE(payload.length - 4);
  payload.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(payload), 4 + payload.length);
  return chunk;
}
async function toSrgb(p: PixelData, profile?: Buffer) {
  const data = rgba8(p);
  if (!profile) return data;
  const png = await sharp(data, { raw: { width: p.width, height: p.height, channels: 4 } })
    .png()
    .toBuffer();
  const tagged = Buffer.concat([png.subarray(0, 33), profile, png.subarray(33)]);
  return sharp(tagged).withIccProfile('srgb').ensureAlpha().raw().toBuffer();
}
export async function writeLayerAssets(dir: string, stem: string, data: Buffer, box: PsdBBox) {
  const width = box.right - box.left,
    height = box.bottom - box.top;
  let x0 = width,
    y0 = height,
    x1 = 0,
    y1 = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0, i = y * width * 4 + 3; x < width; x++, i += 4)
      if (data[i]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
      }
  if (x1 <= x0 || y1 <= y0) return { bbox: { ...box, right: box.left, bottom: box.top } };
  const cropped = sharp(data, { raw: { width, height, channels: 4 } }).extract({
    left: x0,
    top: y0,
    width: x1 - x0,
    height: y1 - y0,
  });
  const assets = { original: `${stem}_orig.png`, proxy: `${stem}_proxy.png`, thumbnail: `${stem}_thumb.png` };
  const original = psdAssetPath(dir, assets.original);
  await cropped.png().toFile(original);
  await sharp(original)
    .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toFile(psdAssetPath(dir, assets.proxy));
  await sharp(original)
    .resize(64, 64, { fit: 'contain', background: '#00000000' })
    .png()
    .toFile(psdAssetPath(dir, assets.thumbnail));
  return { bbox: { left: box.left + x0, top: box.top + y0, right: box.left + x1, bottom: box.top + y1 }, assets };
}
async function writeMask(dir: string, stem: string, m: LayerMaskData, p?: PixelData): Promise<PsdMaskMeta> {
  const meta: PsdMaskMeta = {
    bbox: bbox(m),
    defaultColor: m.defaultColor === 255 ? 255 : 0,
    disabled: !!m.disabled,
    fromVectorData: !!m.fromVectorData,
    density: m.userMaskDensity ?? m.vectorMaskDensity ?? 1,
    feather: m.userMaskFeather ?? m.vectorMaskFeather ?? 0,
  };
  if (p) {
    const image = sharp(rgba8(p), { raw: { width: p.width, height: p.height, channels: 4 } }).extractChannel(0);
    meta.originalAsset = `${stem}_orig.png`;
    meta.proxyAsset = `${stem}_proxy.png`;
    await image.clone().png().toFile(psdAssetPath(dir, meta.originalAsset));
    await image
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .png()
      .toFile(psdAssetPath(dir, meta.proxyAsset));
  }
  return meta;
}
const modeSet = new Set<string>([...PSD_BLEND_MODES, 'pass through']);
function metadata(obj: object) {
  return JSON.parse(JSON.stringify(obj, (_key, v: unknown) => (ArrayBuffer.isView(v) ? undefined : v))) as NonNullable<
    PsdLayerNode['effects']
  >;
}
function collectCompSettings(layer: Layer, id: string, map: Map<string, PsdLayerComp>) {
  for (const setting of layer.comps?.settings ?? [])
    for (const n of setting.compList) {
      const c = map.get(String(n));
      if (!c) continue;
      const { enabled, opacity, fillOpacity, blendMode } = setting;
      c.layerOverrides[id] = {
        ...c.layerOverrides[id],
        ...(enabled !== undefined && { visible: enabled }),
        ...(opacity !== undefined && { opacity }),
        ...(fillOpacity !== undefined && { fillOpacity }),
        ...(blendMode &&
          modeSet.has(blendMode) && { blendMode: blendMode as keyof typeof import('@sakkan/shared').PSD_BLEND_LABELS }),
      };
    }
}
async function convertTree(dir: string, layers: Layer[], comps: PsdLayerComp[], profile?: Buffer) {
  let count = 0;
  const map = new Map(comps.map((c) => [c.id, c]));
  async function visit(l: Layer): Promise<PsdLayerNode> {
    const id = `layer_${++count}`;
    const kind = l.children
      ? 'group'
      : l.adjustment
        ? 'adjustment'
        : l.placedLayer
          ? 'smartObject'
          : l.text
            ? 'text'
            : l.vectorFill || l.vectorStroke
              ? 'shape'
              : 'pixel';
    const node: PsdLayerNode = {
      id,
      name: l.name ?? '',
      kind,
      bbox: bbox(l),
      visible: !l.hidden,
      blendMode: l.blendMode ?? (l.children ? 'pass through' : 'normal'),
      opacity: l.opacity ?? 1,
      fillOpacity: l.fillOpacity ?? 1,
      clipping: !!l.clipping,
      transparencyShapesLayer: l.transparencyShapesLayer !== false,
      blendClippedElements: l.blendClippendElements !== false,
    };
    if (l.children) {
      node.children = [];
      for (const child of l.children) node.children.push(await visit(child));
      node.bbox = boundsOf(node.children);
    } else {
      const p = getLayerImageData(l);
      if (p) Object.assign(node, await writeLayerAssets(dir, id, await toSrgb(p, profile), node.bbox));
    }
    if (l.mask) node.mask = await writeMask(dir, `${id}_mask`, l.mask, getLayerMaskImageData(l));
    if (l.realMask) node.realMask = await writeMask(dir, `${id}_realmask`, l.realMask, getLayerRealMaskImageData(l));
    if (l.vectorMask) node.vectorMaskPaths = metadata(l.vectorMask);
    if (l.placedLayer) node.smartObjectMeta = metadata(l.placedLayer);
    if (l.effects) node.effects = metadata(l.effects);
    if (l.adjustment) node.adjustment = metadata(l.adjustment);
    collectCompSettings(l, id, map);
    delete l.rawData;
    return node;
  }
  const result = [];
  for (const layer of layers) result.push(await visit(layer));
  return result;
}
export function capabilities(layers: PsdLayerNode[]): PsdManifest['capabilitiesReport'] {
  const r = {
    hasAdjustmentLayers: false,
    hasUnsupportedEffects: false,
    hasUnflattenedLinkedSmartObjects: false,
    hasPassThroughWithAlphaOrMask: false,
  };
  for (const l of allLayers(layers)) {
    r.hasAdjustmentLayers ||= l.kind === 'adjustment';
    r.hasUnsupportedEffects ||=
      !!l.effects && Object.keys(l.effects).some((k) => !['disabled', 'scale', 'solidFill'].includes(k));
    r.hasUnflattenedLinkedSmartObjects ||= !!l.smartObjectMeta?.external && !l.assets;
    r.hasPassThroughWithAlphaOrMask ||=
      l.blendMode === 'pass through' && (l.opacity < 1 || l.fillOpacity < 1 || !!l.mask || !!l.realMask);
  }
  return r;
}
async function parse(dir: string, path: string, sha: string, psdMaxMb?: number) {
  const budget = psdBudget(psdMaxMb);
  const bytes = await readFile(path),
    header = inspectPsdHeader(bytes, bytes.length, budget.psdMaxMb);
  const psd = readPsd(bytes, {
    useRawData: true,
    useImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    totalMemoryLimit: budget.maxDecodedBytes,
    imageResourcesWhitelist: ['iccProfile', 'versionInfo', 'layerComps', 'xmpMetadata', 'effectsVisible'],
  });
  const res = psd.imageResources,
    layers = psd.children ?? [],
    depth = psd.bitsPerChannel ?? 8;
  header.media_json.layer_count = checkTree(layers, psd.width * psd.height, depth, budget);
  const info = res?.versionInfo,
    icc = res?.iccProfile && Buffer.from(res.iccProfile);
  let profile: Buffer | undefined;
  if (icc) {
    if (icc.length > 4 * 1024 ** 2) overBudget(budget);
    await writeFile(directPath(dir, 'source.icc'), icc);
    if (psd.colorMode === 3 && icc.toString('ascii', 16, 20) === 'RGB ') profile = profileChunk(icc);
  }
  const comps: PsdLayerComp[] = (res?.layerComps?.list ?? []).map((c) => ({
    id: String(c.id),
    name: c.name.slice(0, 512),
    source: 'psd-native',
    layerOverrides: {},
  }));
  const tree = await convertTree(dir, layers, comps, profile);
  if (res?.effectsVisible === false) for (const l of allLayers(tree)) if (l.effects) l.effects.disabled = true;
  const hasPreview = info?.hasRealMergedData !== false && (psd.rawCompositeData?.byteLength ?? 0) > 2;
  const m: PsdManifest = {
    schemaVersion: 1,
    rawAssetRef: sha,
    isPsb: header.media_json.is_psb,
    sourceSoftwareHint:
      info?.writerName ||
      res?.xmpMetadata
        ?.match(/<xmp:CreatorTool>([^<]{1,256})<|xmp:CreatorTool="([^"]{1,256})"/)
        ?.slice(1)
        .find(Boolean) ||
      'unknown',
    width: psd.width,
    height: psd.height,
    colorMode: ['Bitmap', 'Grayscale', 'Indexed', 'RGB', 'CMYK', '', '', 'Multichannel', 'Duotone', 'Lab'][
      psd.colorMode ?? 3
    ],
    bitsPerChannel: depth as PsdManifest['bitsPerChannel'],
    workingColorSpace: 'sRGB',
    ...(icc && { iccProfileRef: 'source.icc', iccProfileName: profileName(icc) ?? 'Embedded ICC' }),
    hasCompositePreview: hasPreview,
    ...(hasPreview && { compositePreviewAsset: 'composite.png' }),
    layers: tree,
    layerComps: comps,
    capabilitiesReport: capabilities(tree),
  };
  const state = initialPsdState(m);
  let poster: Buffer;
  if (hasPreview) {
    const p = getCompositeImageData(psd) ?? fail(400, '無法讀取 PSD 合併預覽');
    const data = await toSrgb(p, profile);
    poster = await sharp(data, { raw: { width: p.width, height: p.height, channels: 4 } })
      .png()
      .toBuffer();
    await writeFile(psdAssetPath(dir, 'composite.png'), poster);
    // A flattened document has no layer records. Keep it editable as a single pixel layer.
    if (!tree.length) {
      const base: PsdLayerNode = {
        id: 'layer_1',
        kind: 'pixel',
        name: '背景',
        visible: true,
        opacity: 1,
        fillOpacity: 1,
        transparencyShapesLayer: true,
        blendClippedElements: true,
        clipping: false,
        blendMode: 'normal',
        ...(await writeLayerAssets(dir, 'layer_1', data, { top: 0, left: 0, right: p.width, bottom: p.height })),
      };
      tree.push(base);
      header.media_json.layer_count = 1;
    }
  } else poster = await composePng(dir, m, state);
  const result = { manifest: psdManifestSchema.parse(m), meta: header, state, poster };
  if (Buffer.byteLength(JSON.stringify(result.manifest)) > 8 * 1024 ** 2) overBudget(budget);
  return result;
}
// The parser is synchronous and reads untrusted descriptors as well as bitmaps. Never run it
// on the HTTP event loop. Transfer the poster buffer back; raw channels never leave this worker.
type Parsed = Awaited<ReturnType<typeof parse>>;
type ImportMessage = { ok: true; value: Parsed } | { ok: false; status: number; message: string };
if (!isMainThread && workerData?.task === 'sakkan-psd-import') {
  const { dir, path, sha, psdMaxMb } = workerData as { dir: string; path: string; sha: string; psdMaxMb?: number };
  const budget = psdBudget(psdMaxMb);
  void parse(dir, path, sha, budget.psdMaxMb)
    .then((value) => {
      const buffer = value.poster.buffer as ArrayBuffer;
      parentPort!.postMessage(
        { ok: true, value } satisfies ImportMessage,
        isMarkedAsUntransferable(buffer) ? [] : [buffer],
      );
    })
    .catch((error: unknown) => {
      const explicitMessage = error instanceof Error && 'statusCode' in error ? error.message : undefined;
      const status =
        error instanceof Error && 'statusCode' in error
          ? Number(error.statusCode)
          : error instanceof Error &&
              /memory limit|Invalid (layer|mask) size|allocation|array length|call stack/i.test(error.message)
            ? 413
            : 400;
      parentPort!.postMessage({
        ok: false,
        status,
        message: status === 413 ? (explicitMessage ?? parseBudgetError(budget)) : 'PSD 結構、像素或色彩描述檔無法讀取',
      } satisfies ImportMessage);
    });
}
async function parseInWorker(dir: string, path: string, sha: string, psdMaxMb?: number): Promise<Parsed> {
  const budget = psdBudget(psdMaxMb);
  const entry = new URL(import.meta.url),
    ts = entry.pathname.endsWith('.ts');
  // The development and test entry is TypeScript; production loads plain compiled ESM.
  const module = ts
    ? `import(${JSON.stringify(pathToFileURL(createRequire(entry).resolve('tsx/esm/api')).href)}).then(m=>m.tsImport(${JSON.stringify(entry.href)},${JSON.stringify(entry.href)}))`
    : entry;
  const worker = new Worker(module, {
    eval: ts,
    execArgv: [],
    workerData: { task: 'sakkan-psd-import', dir, path, sha, psdMaxMb: budget.psdMaxMb },
    resourceLimits: { maxOldGenerationSizeMb: budget.workerHeapMb },
  });
  try {
    return await new Promise<Parsed>((resolve, reject) => {
      worker.once('message', (m: ImportMessage) => {
        if (m.ok) {
          const p = m.value.poster;
          resolve({ ...m.value, poster: Buffer.from(p.buffer, p.byteOffset, p.byteLength) });
        } else reject(Object.assign(new Error(m.message), { statusCode: m.status }));
      });
      worker.once('error', (e: Error & { code?: string }) =>
        reject(
          e.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? Object.assign(new Error(`${PSD_BUDGET_MESSAGES.memory}（目前上限 ${budget.psdMaxMb} MB）`), {
                statusCode: 413,
              })
            : e,
        ),
      );
      worker.once('exit', () => reject(new Error('PSD 解析程序意外結束')));
    });
  } finally {
    await worker.terminate();
  }
}
type Draft = Awaited<ReturnType<typeof parse>> & { versionId: string };
type Ready = { versionId: string; initial: PsdManifest; manifest: PsdManifest; state: PsdViewState; posterSha: string };
const active = new WeakMap<WorkHandle, Map<string, Ready>>();
export async function stagePsd<T>(h: WorkHandle, path: string, sha: string, run: (d: Draft) => T) {
  return psdJob(async () => {
    const versionId = ulid(),
      dir = psdDir(h.dir, versionId),
      { psdMaxMb } = workPsdBudget(h);
    await mkdir(dir, { recursive: true });
    try {
      const parsed = await parseInWorker(dir, path, sha, psdMaxMb);
      return run({ ...parsed, versionId });
    } finally {
      if (!h.db.prepare('SELECT 1 FROM psd_documents WHERE version_id=?').get(versionId))
        await rm(dir, { recursive: true, force: true });
    }
  });
}
export function withReadyPsd<T>(h: WorkHandle, sha: string, draft: Draft, posterSha: string, run: () => T) {
  let m = active.get(h);
  if (!m) {
    m = new Map();
    active.set(h, m);
  }
  m.set(sha, {
    versionId: draft.versionId,
    initial: draft.manifest,
    manifest: draft.manifest,
    state: draft.state,
    posterSha,
  });
  try {
    return run();
  } finally {
    m.delete(sha);
  }
}
// For a copied version, copy only immutable referenced assets; never share a mutable manifest or view state.
export function psdForVersion(h: WorkHandle, sha: string, copy?: string): Ready {
  const draft = active.get(h)?.get(sha);
  if (draft && !copy) return draft;
  const row = h.db
    .prepare(
      `SELECT d.*,v.poster_sha FROM psd_documents d JOIN versions v ON d.version_id=v.id WHERE v.blob_sha=? ${copy ? 'AND v.id=?' : ''} ORDER BY v.rowid LIMIT 1`,
    )
    .get(...(copy ? [sha, copy] : [sha]));
  if (!row) return draft ?? fail(409, 'PSD 原檔缺少拆層資料，請重新上傳');
  const initial = psdManifestSchema.parse(JSON.parse(String(row.initial_manifest_json))),
    manifest = copy ? psdManifestSchema.parse(JSON.parse(String(row.manifest_json))) : initial,
    state = copy ? (JSON.parse(String(row.state_json)) as PsdViewState) : initialPsdState(initial);
  const src = psdDir(h.dir, String(row.version_id)),
    versionId = ulid(),
    dst = psdDir(h.dir, versionId);
  mkdirSync(dst);
  try {
    const names = new Set<string>();
    for (const m of [initial, manifest]) {
      if (m.compositePreviewAsset) names.add(m.compositePreviewAsset);
      for (const l of allLayers(m.layers)) {
        for (const name of Object.values(l.assets ?? {})) names.add(name);
        for (const mask of [l.mask, l.realMask]) {
          if (mask?.originalAsset) names.add(mask.originalAsset);
          if (mask?.proxyAsset) names.add(mask.proxyAsset);
        }
      }
    }
    for (const name of names)
      copyFileSync(psdAssetPath(src, name), psdAssetPath(dst, name), constants.COPYFILE_FICLONE);
    if (initial.iccProfileRef && existsSync(directPath(src, 'source.icc')))
      copyFileSync(directPath(src, 'source.icc'), directPath(dst, 'source.icc'));
    onRollback(h.db, () => rmSync(dst, { recursive: true, force: true }));
    return { versionId, initial, manifest, state, posterSha: String(row.poster_sha) };
  } catch (e) {
    rmSync(dst, { recursive: true, force: true });
    throw e;
  }
}
