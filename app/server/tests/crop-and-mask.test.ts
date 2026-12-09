import { expect, vi } from 'vitest';
import { readPsd, writePsdBuffer } from 'ag-psd';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { rest } from '@sakkan/shared';
import { addLayer } from '../src/db/layers.js';
import { psdJob } from '../src/blobs/psd-composite.js';
import { rasterizeSoftMask, readSoftMask } from '../src/blobs/soft-mask.js';
import { test, type TestEnv } from './fixture.js';

vi.setConfig({ testTimeout: 30_000 });
const full = { x: 0, y: 0, w: 1, h: 1 };
const colors = [
  [244, 17, 33, 255],
  [18, 216, 32, 211],
  [22, 17, 251, 121],
  [255, 244, 32, 255],
];
function quadrants(width: number, height: number) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data.set(colors[Number(x >= width / 2) + 2 * Number(y >= height / 2)], 4 * (x + y * width));
  return sharp(data, { raw: { width, height, channels: 4 } });
}
const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();
async function upload(f: TestEnv, id: string, bytes: Buffer, name = 'art.png') {
  const r = await f.upload(id, bytes, name, 'file', {}, 'application/octet-stream');
  expect(r.statusCode, r.body).toBe(200);
  return rest.upload.response.parse(r.json());
}
async function pixels(bytes: Buffer) {
  const { info, data } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray(4 * (x + y * info.width), 4 * (x + y * info.width + 1))];
  return { info, data, at };
}
const blob = async (f: TestEnv, id: string, sha: string) => {
  const r = await f.call('getBlob', { id, sha });
  expect(r.statusCode).toBe(200);
  return r.rawPayload;
};

test('uploads a 2× PNG at the explicit compact canvas width while preserving its full pixel dimensions', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const response = await f.upload(id, await solid(520, 120, 'red'), 'palette.png', 'file', {
    x: '4',
    y: '9',
    w: '260',
  });
  expect(response.statusCode, response.body).toBe(200);
  const { item, version } = rest.upload.response.parse(response.json());
  expect(item).toMatchObject({ x: 4, y: 9, w: 260, h: 60 });
  expect(version).toMatchObject({ width: 520, height: 120 });
});

test('crops exact quadrant pixels at canvas scale, avoids the next card, and undoes just the new PNG', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const original = await upload(f, id, await quadrants(32, 24).png().toBuffer());
  const p = { id, item_id: original.item.id };
  await f.success('patchItem', p, { rev: original.item.rev, x: 7, y: 13, w: 128, h: 96 });
  const other = await f.success('createItem', { id }, { kind: 'note', x: 159, y: 15, w: 40, h: 50 });
  const before = await f.success('listHistory', { id }),
    itemsBefore = (await f.success('getWork', { id })).items;
  const crop = await f.success('cropItem', p, { rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } });
  expect(crop.version).toMatchObject({ mime: 'image/png', width: 16, height: 12, item_id: crop.item.id });
  expect(crop.item).toMatchObject({
    x: other.x + other.w + 24,
    y: 13,
    w: 64,
    h: 48,
    data_json: { name: 'art.png · 裁切' },
  });
  const out = await pixels(await blob(f, id, crop.version.blob_sha));
  expect(out.info).toMatchObject({ width: 16, height: 12 });
  for (let y = 0; y < 12; y++)
    for (let x = 0; x < 16; x++) expect(out.at(x, y)).toEqual(colors[Number(x >= 8) + 2 * Number(y >= 6)]);
  expect((await f.call('getThumb', { id, sha: crop.version.blob_sha, size: 320 })).statusCode).toBe(200);
  expect(await f.success('listHistory', { id })).toHaveLength(before.length + 1);
  await f.success('undo', { id });
  expect((await f.success('getWork', { id })).items).toEqual(itemsBefore);
  const tiny = await f.success('cropItem', p, { rect: { x: 1, y: 1, w: 0.0001, h: 0.0001 }, title: '角落' });
  expect(tiny.item).toMatchObject({ w: 24, h: 24, data_json: { name: '角落' } });
  expect(tiny.version).toMatchObject({ width: 1, height: 1 });
  expect((await pixels(await blob(f, id, tiny.version.blob_sha))).at(0, 0)).toEqual(colors[3]);
});

test('uses visual coordinates for an asymmetric orientation-6 JPEG and composites only visible internal layers', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const bytes = await quadrants(32, 16)
    .removeAlpha()
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toBuffer();
  const { item } = await upload(f, id, bytes, 'rotated.jpg'),
    p = { id, item_id: item.id };
  const rect = { x: 0, y: 0.5, w: 0.5, h: 0.5 };
  const take = async () => {
    const { version } = await f.success('cropItem', p, { rect });
    expect(version).toMatchObject({ width: 8, height: 16 });
    return pixels(await blob(f, id, version.blob_sha));
  };
  const cropped = await take();
  // Lower-left of the upright view is lower-right of the raw camera sensor, rotated clockwise.
  const original = await pixels(bytes);
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 8; x++) expect(cropped.at(x, y)).toEqual(original.at(16 + y, 15 - x));
  const { layer } = await addLayer(f.works.get(id), 'user', item.id, () => solid(16, 32, '#f05aa1'), 'pink');
  expect((await take()).at(0, 0)).toEqual([240, 90, 161, 255]);
  await f.success('patchLayer', { id, layer_id: layer.id }, { visible: false });
  expect((await take()).data).toEqual(cropped.data);
});

for (const psb of [false, true])
  test(`crops both the original preview and the live edited ${psb ? 'PSB' : 'PSD'}`, async ({ f }) => {
    const { id } = await f.success('createWork', {}, {});
    const row = (pixels: number[][]) => ({ width: 2, height: 1, data: Uint8Array.from(pixels.flat()) });
    const imageData = row([
      [230, 50, 17, 255],
      [41, 188, 92, 255],
    ]);
    const data = writePsdBuffer(
      {
        width: 2,
        height: 1,
        imageData,
        children: [
          {
            name: 'bottom',
            imageData: row([
              [4, 7, 10, 255],
              [22, 55, 99, 255],
            ]),
          },
          {
            name: 'top',
            imageData: row([
              [17, 20, 23, 255],
              [31, 45, 180, 255],
            ]),
          },
        ],
        imageResources: {
          versionInfo: { hasRealMergedData: true, writerName: 'fixture', readerName: 'PS', fileVersion: 1 },
        },
      },
      { psb, noBackground: true },
    );
    const { item } = await upload(f, id, data, psb ? 'layers.psb' : 'layers.psd'),
      p = { id, item_id: item.id };
    const { manifest, state } = await f.success('getPsdManifest', p);
    expect(state.useOriginalComposite).toBe(true);
    const take = async () => {
      const { version } = await f.success('cropItem', p, { rect: { x: 0.5, y: 0, w: 0.5, h: 1 } });
      return (await pixels(await blob(f, id, version.blob_sha))).at(0, 0);
    };
    expect(await take()).toEqual([41, 188, 92, 255]);
    await f.success('patchPsdState', p, { overrides: { [manifest.layers[1].id]: { visible: false } } });
    expect(await take()).toEqual([22, 55, 99, 255]);
  });

test('rejects bad rectangles, missing, non-image, empty and SVG cards without writing anything', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {}),
    { item } = await upload(f, id, await solid(4, 4, 'red'));
  const note = await f.success('createItem', { id }, { kind: 'note' });
  const empty = await f.success('createItem', { id }, { kind: 'image' });
  const svg = await upload(
    f,
    id,
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"/>'),
    'v.svg',
  );
  const before = await f.success('listHistory', { id });
  const call = (item_id: string, rect: unknown) => f.call('cropItem', { id, item_id }, { rect });
  for (const rect of [
    { ...full, w: 0 },
    { ...full, x: -1 },
    { ...full, y: '0' },
    { ...full, h: 0.6, y: 0.5 },
    { ...full, w: 2 },
    {},
  ])
    expect((await call(item.id, rect)).statusCode).toBe(400);
  expect((await call(ulid(), full)).statusCode).toBe(404);
  for (const bad of [note, empty, svg.item]) expect((await call(bad.id, full)).statusCode).toBe(400);
  expect(await f.success('listHistory', { id })).toEqual(before);
});

const point = (x: number, y: number) => [(x + 0.5) / 64, (y + 0.5) / 48];
const strokes = [
  { mode: 'erase', size: 0.5, softness: 0.5, points: [...point(21, 24), ...point(42, 24)] },
  { mode: 'restore', size: 0.1, softness: 0, points: point(23, 24) },
];
async function maskedScene(f: TestEnv) {
  const { id } = await f.success('createWork', {}, {});
  const { item: base } = await upload(f, id, await solid(64, 48, '#00000000'), 'clear.png');
  const { item } = await upload(f, id, await solid(64, 48, '#cd562d'), 'ink.png');
  return { id, item, item_ids: [base.id, item.id], p: { id, item_id: item.id } };
}
test('crops the active mask in upright EXIF coordinates and leaves a disabled mask out', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  // Stored sensor is 40×20; the upright translucent 20×40 image has the dab at (5.5,30.5).
  const sensor = await sharp({ create: { width: 40, height: 20, channels: 4, background: '#6e512c80' } })
    .withMetadata({ orientation: 6 })
    .png()
    .toBuffer();
  const { item } = await upload(f, id, sensor);
  const p = { id, item_id: item.id },
    rect = { x: 0, y: 0.5, w: 0.5, h: 0.5 };
  const dot = { mode: 'erase', size: 0.3, softness: 0, points: [5.5 / 20, 30.5 / 40] };
  let rev = item.rev;
  for (const disabled of [false, true]) {
    const soft_mask = { disabled, strokes: [dot, dot] };
    rev = (await f.success('patchItem', p, { rev, data_json: { soft_mask } })).rev;
    const { version } = await f.success('cropItem', p, { rect });
    const image = await pixels(await blob(f, id, version.blob_sha));
    expect(image.info).toMatchObject({ width: 10, height: 20 });
    expect(image.at(0, 0)).toEqual([110, 81, 44, 128]);
    expect(image.at(5, 10)[3]).toBe(disabled ? 128 : 1);
  }
});

test('rejects a crop if the mask changed while queued, without creating an item or file', async ({ f }) => {
  const { id, item, p } = await maskedScene(f),
    h = f.works.get(id);
  const pending = h.pending;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const slot = psdJob(() => gate);
  const crop = f.call('cropItem', p, { rect: { x: 0.1, y: 0.1, w: 0.7, h: 0.7 } });
  const files = h.db.prepare('SELECT sha FROM files ORDER BY sha').all();
  try {
    await vi.waitFor(() => expect(h.pending).toBe(pending + 1));
    await f.success('patchItem', p, { rev: item.rev, data_json: { soft_mask: { strokes } } });
  } finally {
    release();
    await slot;
  }
  const r = await crop;
  expect(r.statusCode, r.body).toBe(409);
  expect(r.json().reason).toBe('裁切中的圖片已更新，請重試');
  expect((await f.success('getWork', { id })).items).toHaveLength(2);
  expect(h.db.prepare('SELECT sha FROM files ORDER BY sha').all()).toEqual(files);
});

test('a square source dab stretches to an ellipse on a 2:1 card in both flat and editable outputs', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const { item: base } = await upload(f, id, await solid(200, 100, '#00000000'));
  const { item: top } = await upload(f, id, await solid(100, 100, 'red'));
  const dot = { mode: 'erase', size: 0.4, softness: 0, points: [0.5, 0.5] };
  await f.success(
    'patchItem',
    { id, item_id: top.id },
    { rev: top.rev, w: 200, h: 100, data_json: { soft_mask: { strokes: [dot] } } },
  );
  const item_ids = [base.id, top.id];
  const image = await pixels((await f.call('exportCanvasStack', { id }, { item_ids })).rawPayload);
  expect(image.at(130, 50)[3]).toBe(20); // inside radius 40 on x, outside a world-space circle of radius 20
  expect(image.at(100, 77)[3]).toBe(255);
  const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
  const native = readPsd(await blob(f, id, packed.version.blob_sha), { useImageData: true, skipThumbnail: true });
  const layer = native.children![1];
  expect(layer.mask!.imageData!.data[4 * (130 + 50 * 200)]).toBe(20);
  expect(layer.imageData!.data[4 * (130 + 50 * 200) + 3]).toBe(255);
});

test('flattens erase + restore with feathered alpha; packs the same preview, an editable native mask and untouched RGBA', async ({
  f,
}) => {
  const { id, item, item_ids, p } = await maskedScene(f);
  await f.success('patchItem', p, {
    rev: item.rev,
    data_json: {
      ...item.data_json,
      soft_mask: { strokes: [null, {}, { ...strokes[0], points: [0, 'bad'] }, ...strokes] },
    },
  });
  const flat = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'flatten' });
  const png = await pixels(await blob(f, id, flat.version.blob_sha));
  expect(png.at(32, 24)[3]).toBeLessThan(20);
  expect(png.at(20, 34)[3]).toBeGreaterThan(80);
  expect(png.at(20, 34)[3]).toBeLessThan(200);
  expect(png.at(23, 24)[3]).toBe(235);
  expect(png.at(0, 0)).toEqual([205, 86, 45, 255]);
  const exp = await f.call('exportCanvasStack', { id }, { item_ids });
  expect((await pixels(exp.rawPayload)).data).toEqual(png.data);
  const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
  const bytes = await blob(f, id, packed.version.blob_sha);
  const native = readPsd(bytes, { useImageData: true, skipThumbnail: true });
  const ink = native.children![1],
    bounds = { left: 0, top: 0, right: 64, bottom: 48 };
  expect(ink.mask).toMatchObject({
    ...bounds,
    defaultColor: 255,
    disabled: false,
    imageData: { width: 64, height: 48 },
  });
  for (const [x, y] of [
    [32, 24],
    [20, 34],
    [23, 24],
    [0, 0],
  ]) {
    const i = (x + y * 64) * 4,
      a = png.at(x, y)[3];
    expect([...ink.imageData!.data.slice(i, i + 4)]).toEqual([205, 86, 45, 255]);
    expect([...ink.mask!.imageData!.data.slice(i, i + 4)]).toEqual([a, a, a, 255]);
    expect(native.imageData!.data[i + 3]).toBe(a);
  }
  const poster = await pixels(await blob(f, id, packed.version.poster_sha!));
  expect(poster.at(20, 34)[3]).toBe(png.at(20, 34)[3]);
  // Upload just the PSD bytes to a fresh work; no staging metadata or geometry from the source cards survives.
  const other = (await f.success('createWork', {}, {})).id;
  const imported = await upload(f, other, bytes, 'roundtrip.psd'),
    params = { id: other, item_id: imported.item.id };
  const { manifest, state } = await f.success('getPsdManifest', params),
    layer = manifest.layers[1];
  expect(layer.mask).toMatchObject({
    bbox: bounds,
    defaultColor: 255,
    disabled: false,
    originalAsset: expect.any(String),
  });
  const source = await f.call('psdAsset', {
    id: other,
    version_id: imported.version.id,
    asset: layer.assets!.original,
  });
  expect((await pixels(source.rawPayload)).at(32, 24)).toEqual([205, 86, 45, 255]);
  const rendered = await f.call('exportPsdPng', params, { state: { ...state, useOriginalComposite: false } });
  expect((await pixels(rendered.rawPayload)).data).toEqual(png.data);
});

test('rotates the mask after non-uniform scaling and retains the editable mask when disabled', async ({ f }) => {
  const { id, item, item_ids, p } = await maskedScene(f);
  const dot = { mode: 'erase', size: 0.4, softness: 0, points: [6.5 / 30, 2.5 / 10] };
  // Compute the unrotated reference in the actual source frame. Filtering a 64×48 mask down to
  // 30×10 changes its alpha even at the centre of this tiny dab.
  const source = rasterizeSoftMask(readSoftMask({ strokes: [dot, dot] })!, 64, 48);
  const reference = await sharp(source, { raw: { width: 64, height: 48, channels: 1 } })
    .resize(30, 10, { fit: 'fill' })
    .extractChannel(0)
    .raw()
    .toBuffer();
  const centre = reference[2 * 30 + 6];
  let rev = item.rev;
  for (const disabled of [false, true]) {
    const soft_mask = { disabled, strokes: [dot, dot] };
    rev = (
      await f.success('patchItem', p, {
        rev,
        x: 18,
        y: 5,
        rotation: 90,
        w: 30,
        h: 10,
        data_json: { ...item.data_json, soft_mask },
      })
    ).rev;
    const exp = await f.call('exportCanvasStack', { id }, { item_ids });
    const preview = await pixels(exp.rawPayload);
    expect(preview.at(15, 11)[3]).toBe(disabled ? 255 : centre);
    expect(preview.at(9, 11)[3]).toBe(255);
    const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
    const native = readPsd(await blob(f, id, packed.version.blob_sha), { useImageData: true, skipThumbnail: true });
    const m = native.children![1].mask!;
    expect(m).toMatchObject({ left: 8, top: 5, bottom: 35, right: 18, disabled, imageData: { width: 10, height: 30 } });
    for (let y = 0; y < 30; y++)
      for (let x = 0; x < 10; x++) expect(m.imageData!.data[4 * (y * 10 + x)]).toBe(reference[(9 - x) * 30 + y]);
    expect(native.imageData!.data[(15 + 11 * 64) * 4 + 3]).toBe(disabled ? 255 : centre);
  }
});

test('ignores malformed strokes and bounds input counts and interpolation work before publishing', async ({ f }) => {
  expect(
    readSoftMask({
      strokes: [null, [], false, { mode: 'erase', points: [0, 0] }, { ...strokes[0], points: [1, 1, 5] }],
    }),
  ).toBeUndefined();
  expect(() => readSoftMask({ strokes: Array(501).fill(strokes[0]) })).toThrow('上限');
  expect(() => readSoftMask({ strokes: [{ ...strokes[0], points: Array(20_002).fill(0) }] })).toThrow('上限');
  const mask = readSoftMask({ strokes })!;
  expect(() => rasterizeSoftMask(mask, 64, 48, { dabs: 2, pixels: 10_000 })).toThrow('上限');
  const { id, item, item_ids, p } = await maskedScene(f);
  await f.success('patchItem', p, {
    rev: item.rev,
    data_json: { soft_mask: { strokes: Array(501).fill(strokes[0]) } },
  });
  const before = await f.success('listHistory', { id });
  expect((await f.call('stackCanvasImages', { id }, { item_ids, mode: 'psd' })).statusCode).toBe(413);
  expect(await f.success('listHistory', { id })).toEqual(before);
});
