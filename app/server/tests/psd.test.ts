import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { writePsdBuffer, type Layer, type Psd, type PixelData } from 'ag-psd';
import sharp from 'sharp';
import { psdMime, rest } from '@sakkan/shared';
import * as compositor from '../src/blobs/psd-composite.js';
import { test as it, type TestEnv } from './fixture.js';

vi.setConfig({ testTimeout: 60_000 });

const rgba = (...pixels: number[][]): PixelData => ({
  width: pixels.length,
  height: 1,
  data: new Uint8ClampedArray(pixels.flat()),
});
const gray = (v: number, a = 255) => [v, v, v, a];
const solid = (v: number, a = 255) => rgba(gray(v, a));
const pixel = (name: string, imageData: PixelData, options: Partial<Layer> = {}): Layer => ({
  name,
  imageData,
  ...options,
});
const versionInfo = (preview: boolean) => ({
  hasRealMergedData: preview,
  writerName: 'Sakkan fixture',
  readerName: 'Photoshop',
  fileVersion: 1,
});
const comp = (id: number, name: string) => ({ id, name, capturedInfo: 1 });
const source = (children: Layer[], width = 1, options: Partial<Psd> = {}): Psd => ({
  width,
  height: 1,
  children,
  imageResources: { versionInfo: versionInfo(false) },
  ...options,
});
async function upload(f: TestEnv, doc: Psd, psb = false, compress = false) {
  const bytes = writePsdBuffer(doc, { psb, compress, noBackground: true });
  const { id } = await f.success('createWork', {}, {});
  const r = await f.upload(id, bytes, psb ? 'layered.PSB' : 'layered.PSD', 'file', {}, 'application/octet-stream');
  expect(r.statusCode, r.body).toBe(200);
  const { item, version } = rest.upload.response.parse(r.json()),
    params = { id, item_id: item.id },
    result = await f.success('getPsdManifest', params);
  return { bytes, id, item, version, params, ...result };
}
async function pixels(png: Buffer) {
  const { info, data } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: Array.from(data) };
}
async function exportPixels(f: TestEnv, p: { id: string; item_id: string }, body?: unknown) {
  const r = await f.call('exportPsdPng', p, body);
  expect(r.statusCode, r.body).toBe(200);
  expect(r.headers['content-type']).toMatch(/image\/png/);
  return pixels(r.rawPayload);
}
for (const psb of [false, true])
  it(`imports a real ${psb ? 'PSB' : 'PSD'}, retains original/ICC-free preview and scoped assets`, async ({ f }) => {
    const doc = source(
      [
        pixel('red / ../', rgba(gray(0, 0), [215, 19, 100, 240], gray(0, 0)), {
          comps: { settings: [{ compList: [17], enabled: false }] },
        }),
      ],
      3,
      {
        imageData: rgba(gray(42), gray(45), gray(48)),
        imageResources: { versionInfo: versionInfo(true), layerComps: { list: [comp(17, '無紅色')] } },
      },
    );
    const d = await upload(f, doc, psb, true),
      l = d.manifest.layers[0];
    expect(d.item.kind).toBe('image');
    expect(d.version).toMatchObject({
      mime: psdMime,
      poster_sha: expect.any(String),
      media_json: { format: 'psd', is_psb: psb, layer_count: 1 },
      blob_sha: createHash('sha256').update(d.bytes).digest('hex'),
    });
    expect(d.manifest).toMatchObject({
      isPsb: psb,
      sourceSoftwareHint: 'Sakkan fixture',
      width: 3,
      height: 1,
      workingColorSpace: 'sRGB',
      bitsPerChannel: 8,
      hasCompositePreview: true,
      layerComps: [{ id: '17', name: '無紅色', source: 'psd-native', layerOverrides: { [l.id]: { visible: false } } }],
    });
    expect(l.bbox).toEqual({ left: 1, top: 0, right: 2, bottom: 1 });
    const original = await f.call('downloadItem', d.params);
    expect(original.rawPayload).toEqual(d.bytes);
    expect(original.headers['content-disposition']).toContain(`layered_v1.${psb ? 'psb' : 'psd'}`);
    await f.success('revealItem', d.params);
    expect(f.revealed.at(-1)?.path).toMatch(psb ? /\.psb$/ : /\.psd$/);
    const byAsset = (asset: string) => f.call('psdAsset', { id: d.id, version_id: d.version.id, asset });
    for (const name of Object.values(l.assets!)) expect((await byAsset(name)).statusCode).toBe(200);
    expect(await pixels((await byAsset(l.assets!.original)).rawPayload)).toEqual({
      width: 1,
      height: 1,
      rgba: [215, 19, 100, 240],
    });
    expect(await sharp((await byAsset(l.assets!.thumbnail)).rawPayload).metadata()).toMatchObject({
      width: 64,
      height: 64,
    });
    expect((await byAsset('missing.png')).statusCode).toBe(404);
    expect((await byAsset('..%2Fsecret.png')).statusCode).toBeGreaterThanOrEqual(400);
    const other = await f.success('createWork', {}, {});
    expect(
      (await f.call('psdAsset', { id: other.id, version_id: d.version.id, asset: l.assets!.original })).statusCode,
    ).toBe(404);
    expect((await exportPixels(f, d.params)).rgba).toEqual([42, 42, 42, 255, 45, 45, 45, 255, 48, 48, 48, 255]);
    expect((await f.call('getBlob', { id: d.id, sha: d.version.poster_sha! })).rawPayload).toEqual(
      (await byAsset('composite.png')).rawPayload,
    );
    expect((await f.call('getThumb', { id: d.id, sha: d.version.poster_sha!, size: 320 })).statusCode).toBe(200);
    const patch = await f.success('patchPsdState', d.params, { activeCompId: '17' });
    expect(patch.state.useOriginalComposite).toBe(false);
    await f.thumbs.drain();
    f.works.get(d.id).close();
    expect((await f.success('getPsdManifest', d.params)).state).toEqual(patch.state);
    expect((await exportPixels(f, d.params)).rgba).toEqual(Array(12).fill(0));
  });
it('honours pass-through backdrop/mask interpolation, nested isolated folders, multiple clips and the union of a group base', async ({
  f,
}) => {
  const d = await upload(
    f,
    source(
      [
        pixel('backdrop', rgba(gray(100), gray(100), gray(100), gray(100))),
        {
          name: 'pass',
          blendMode: 'pass through',
          opacity: 128 / 255,
          mask: { left: 1, top: 0, defaultColor: 0, imageData: solid(255) },
          children: [pixel('times', rgba(gray(128), gray(128), gray(128), gray(128)), { blendMode: 'multiply' })],
        },
        {
          name: 'nested',
          blendMode: 'normal',
          children: [
            {
              name: 'clip base',
              blendMode: 'normal',
              children: [pixel('p1', solid(100), { left: 2 }), pixel('p2', solid(128, 128), { left: 3 })],
            },
            pixel('red', rgba([255, 0, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255], [255, 0, 0, 255]), {
              clipping: true,
            }),
            pixel('blue', rgba([0, 0, 255, 128], [0, 0, 255, 128], [0, 0, 255, 128], [0, 0, 255, 128]), {
              clipping: true,
            }),
          ],
        },
      ],
      4,
    ),
  );
  expect(d.manifest.capabilitiesReport.hasPassThroughWithAlphaOrMask).toBe(true);
  expect(d.manifest.layers[1].mask).toMatchObject({ defaultColor: 0, bbox: { left: 1, right: 2 } });
  const out = await exportPixels(f, d.params);
  expect(out.rgba).toEqual([...gray(100), ...gray(75), 127, 0, 128, 255, 114, 50, 114, 255]);
  expect((await pixels((await f.call('getBlob', { id: d.id, sha: d.version.poster_sha! })).rawPayload)).rgba).toEqual(
    out.rgba,
  );
});
it('converts embedded Display P3 to sRGB using the input profile and keeps its original bytes', async ({ f }) => {
  const reference = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#2f9eb2' } })
    .withIccProfile('p3')
    .png()
    .toBuffer();
  const profile = (await sharp(reference).metadata()).icc!;
  const original = await sharp(reference, { ignoreIcc: true }).ensureAlpha().raw().toBuffer();
  const expected = await sharp(reference).withIccProfile('srgb').ensureAlpha().raw().toBuffer();
  expect(original).not.toEqual(expected);
  const image = rgba([...original]);
  const d = await upload(
    f,
    source([pixel('Wide gamut', image)], 1, {
      imageData: image,
      imageResources: { iccProfile: profile, versionInfo: versionInfo(true) },
    }),
  );
  expect(d.manifest.iccProfileName).toMatch(/P3/i);
  expect(readFileSync(join(f.works.get(d.id).dir, 'psd', d.version.id, 'source.icc'))).toEqual(profile);
  for (const useOriginalComposite of [true, false])
    expect((await exportPixels(f, d.params, { state: { ...d.state, useOriginalComposite } })).rgba).toEqual([
      ...expected,
    ]);
});
it('preserves every row across strip boundaries while exporting the original rather than 2048px proxy', async ({
  f,
}) => {
  const width = 2057,
    height = 260;
  const base = new Uint8Array(width * height * 4),
    expected = Buffer.alloc(base.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      base.set([x % 240, y % 240, 10, 255], offset);
      expected.set([x % 240, y % 240, 10, 255], offset);
    }
  const overlay = { width: 2, height: 5, data: Buffer.alloc(2 * 5 * 4, Buffer.from([5, 7, 11, 255])) };
  for (let y = 30; y < 35; y++)
    for (let x = 2054; x < 2056; x++) {
      const p = (y * width + x) * 4;
      expected[p] += 5;
      expected[p + 1] += 7;
      expected[p + 2] += 11;
    }
  const d = await upload(
    f,
    source(
      [
        pixel('full', { width, height, data: base }),
        pixel('across tile', overlay, { left: 2054, top: 30, blendMode: 'linear dodge' }),
      ],
      width,
      { height },
    ),
  );
  const proxy = await f.call('psdAsset', {
    id: d.id,
    version_id: d.version.id,
    asset: d.manifest.layers[0].assets!.proxy,
  });
  expect((await sharp(proxy.rawPayload).metadata()).width).toBe(2048);
  const out = await f.call('exportPsdPng', d.params);
  expect(out.statusCode).toBe(200);
  const { data, info } = await sharp(out.rawPayload).raw().toBuffer({ resolveWithObject: true });
  expect(info).toMatchObject({ width, height, channels: 4 });
  expect(data.equals(expected)).toBe(true);
});
it('intersects independent raster and real mask coordinates with outside defaults and density', async ({ f }) => {
  const d = await upload(
    f,
    source(
      [
        pixel('mask pair', rgba(gray(250), gray(250), gray(250)), {
          mask: { left: 0, defaultColor: 0, imageData: rgba(gray(0), gray(255)), userMaskDensity: 128 / 255 },
          realMask: { left: 1, defaultColor: 255, imageData: solid(0), fromVectorData: true },
        }),
      ],
      3,
    ),
  );
  const l = d.manifest.layers[0];
  expect(l.mask).toMatchObject({ density: 128 / 255, defaultColor: 0, bbox: { left: 0, right: 2 } });
  expect(l.realMask).toMatchObject({ fromVectorData: true, defaultColor: 255, bbox: { left: 1, right: 2 } });
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(250, 127), ...gray(0, 0), ...gray(250, 127)]);
});
it('computes original-resolution PS shadow, source-over halo and Special 8 tsly from decompressed channels', async ({
  f,
}) => {
  const d = await upload(
    f,
    source(
      [
        pixel('pixels', rgba(gray(5), gray(102, 153), gray(153), gray(153))),
        pixel('shadow', solid(255), { blendMode: 'soft light' }),
        pixel('glow', rgba([204, 153, 51, 153]), { left: 1, blendMode: 'linear dodge' }),
        pixel('Fill', solid(204), { left: 2, blendMode: 'linear dodge', fillOpacity: 128 / 255 }),
        pixel('tsly off', solid(204, 128), { left: 3, blendMode: 'linear dodge', transparencyShapesLayer: false }),
      ],
      4,
    ),
  );
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(36), 197, 182, 109, 214, ...gray(255), ...gray(255)]);
});
it('supports Color Overlay and disabled mask with an external clipping base blend mode', async ({ f }) => {
  const d = await upload(
    f,
    source([
      pixel('canvas', solid(128)),
      pixel('base', solid(255), { blendMode: 'multiply', blendClippendElements: false }),
      pixel('clip', solid(190), {
        clipping: true,
        mask: { defaultColor: 0, disabled: true, imageData: solid(0) },
        effects: { solidFill: [{ enabled: true, blendMode: 'normal', opacity: 1, color: { r: 244, g: 80, b: 10 } }] },
      }),
    ]),
  );
  expect(d.manifest.layers[1].blendClippedElements).toBe(false);
  expect((await exportPixels(f, d.params)).rgba).toEqual([244, 80, 10, 255]);
});
it('materializes current and multiple named comps as undoable canvas images with history and SSE', async ({ f }) => {
  const d = await upload(
    f,
    source(
      [
        {
          name: 'set',
          blendMode: 'normal',
          children: [
            pixel('base', solid(30)),
            pixel('top', solid(203), { comps: { settings: [{ compList: [1], enabled: false }] } }),
          ],
        },
      ],
      1,
      { imageResources: { versionInfo: versionInfo(false), layerComps: { list: [comp(1, 'base')] } } },
    ),
  );
  const group = d.manifest.layers[0],
    id = group.children![1].id;
  const patch = {
    ...d.state,
    radioGroups: { [group.id]: true },
    overrides: { [id]: { opacity: 0.5, blendMode: 'normal', fillOpacity: 1 } },
    userComps: [
      { id: 'user', source: 'sakkan-user' as const, name: 'top', layerOverrides: { [id]: { visible: true } } },
    ],
  };
  await f.success('patchPsdState', d.params, patch);
  const result = await f.success('materializePsd', d.params, { mode: 'canvas' });
  const tiles = await f.success('materializePsd', d.params, { mode: 'tile-comps', comp_ids: ['1', 'user'] });
  expect(result.items).toHaveLength(1);
  expect(tiles.items.map((x) => [x.x, x.y])).toEqual([
    [50, 0],
    [75, 0],
  ]);
  for (const [i, item] of [result.items[0], ...tiles.items].entries()) {
    const v = (await f.success('listVersions', { id: d.id, item_id: item.id }))[0];
    expect((await pixels((await f.call('getBlob', { id: d.id, sha: v.blob_sha })).rawPayload)).rgba).toEqual(
      gray([117, 30, 203][i]),
    );
  }
  const db = f.works.get(d.id).db;
  expect(db.prepare("SELECT COUNT(*) n FROM events WHERE type='item.created'").get()?.n).toBe(4);
  await f.success('undo', { id: d.id });
  expect((await f.success('getWork', { id: d.id })).items.some((i) => i.id === tiles.items[1].id)).toBe(false);
});
it('bakes all five merge operations, rejects cross-group selection and resets exact initial tree + original bytes', async ({
  f,
}) => {
  const d = await upload(
    f,
    source(
      [
        pixel('base', solid(50)),
        pixel('second', solid(30), { blendMode: 'linear dodge' }),
        {
          name: 'group',
          blendMode: 'normal',
          children: [pixel('in', solid(90), { left: 1 }), pixel('hidden', solid(255), { hidden: true })],
        },
      ],
      2,
    ),
  );
  const [base, second, group] = d.manifest.layers;
  expect(
    (await f.call('mergePsdLayers', d.params, { op: 'merge-selected', layer_ids: [base.id, group.children![0].id] }))
      .statusCode,
  ).toBe(400);
  for (const body of [
    { op: 'merge-down', layer_id: second.id },
    { op: 'merge-up', layer_id: base.id },
    { op: 'merge-selected', layer_ids: [base.id, second.id] },
    { op: 'merge-group', layer_id: group.id },
    { op: 'merge-visible' },
  ]) {
    const before = await exportPixels(f, d.params);
    const result = await f.success('mergePsdLayers', d.params, { ...body, state: d.state });
    const fresh = result.manifest.layers.find((l) => l.id.startsWith('merged_'))!;
    expect(fresh.assets?.original).toContain('merged_');
    expect(
      (await f.call('psdAsset', { id: d.id, version_id: d.version.id, asset: fresh.assets!.original })).statusCode,
    ).toBe(200);
    expect(await exportPixels(f, d.params)).toEqual(before);
    if (body.op === 'merge-visible')
      expect(result.manifest.layers.find((l) => l.id === group.id)?.children?.map((c) => c.name)).toEqual(['hidden']);
    const reset = await f.success('resetPsd', d.params);
    expect(reset).toEqual({
      manifest: d.manifest,
      state: d.state,
      version_id: d.version.id,
      updated_at: expect.any(String),
    });
    expect((await f.call('downloadItem', d.params)).rawPayload).toEqual(d.bytes);
  }
});
it('groups non-contiguous siblings in paint order, preserves descendants, rejects invalid targets and resets exact source bytes', async ({
  f,
}) => {
  const d = await upload(
    f,
    source(
      [
        { name: 'set', blendMode: 'pass through', children: [pixel('in', solid(30))] },
        pixel('unselected', solid(60)),
        pixel('upper', solid(90), { left: 1 }),
        pixel('foreground', solid(40)),
      ],
      2,
    ),
  );
  const [set, other, upper, fg] = d.manifest.layers;
  const organize = (body: unknown) => f.success('organizePsdLayers', d.params, body);
  for (const body of [
    { op: 'group', layer_ids: [upper.id, set.children![0].id] },
    { op: 'group', layer_ids: [set.id, 'missing'] },
    { op: 'rename', layer_id: 'missing', name: 'new' },
    { op: 'ungroup', layer_id: upper.id },
  ])
    expect((await f.call('organizePsdLayers', d.params, body)).statusCode).toBe(400);
  const grouped = await organize({ op: 'group', layer_ids: [upper.id, set.id] }),
    folder = grouped.manifest.layers[1];
  expect(folder).toMatchObject({
    id: expect.stringMatching(/^grp_/),
    name: '新群組',
    kind: 'group',
    isRadioGroup: false,
    visible: true,
    opacity: 1,
    fillOpacity: 1,
    blendMode: 'pass through',
    clipping: false,
    transparencyShapesLayer: true,
    blendClippedElements: true,
    bbox: { left: 0, top: 0, right: 2, bottom: 1 },
    children: [set, upper],
  });
  expect(grouped.manifest.layers).toEqual([other, folder, fg]);
  expect(grouped.manifest_modified).toBe(true);
  const named = await organize({ op: 'rename', layer_id: folder.id, name: ' 色票 ' });
  expect(named.manifest.layers[1].name).toBe('色票');
  const renamed = await organize({ op: 'rename', layer_id: upper.id, name: 'lit' });
  expect(renamed.manifest.layers[1].children?.[1].name).toBe('lit');
  const popped = await organize({ op: 'ungroup', layer_id: folder.id });
  expect(popped.manifest.layers.map((l) => l.name)).toEqual(['unselected', 'set', 'lit', 'foreground']);
  expect(await f.success('getPsdManifest', d.params)).toEqual(popped);
  expect(await f.success('resetPsd', d.params)).toEqual({
    version_id: d.version.id,
    updated_at: expect.any(String),
    manifest: d.manifest,
    state: d.state,
  });
  expect((await f.call('downloadItem', d.params)).rawPayload).toEqual(d.bytes);
});
it('normalizes radio children against the active comp and state; ungroup prunes references without losing child edits', async ({
  f,
}) => {
  const d = await upload(
    f,
    source(
      [
        pixel('a', solid(3)),
        pixel('b', solid(5), { hidden: true }),
        pixel('c', solid(7), { comps: { settings: [{ compList: [17], enabled: false }] } }),
      ],
      1,
      {
        imageData: solid(7),
        imageResources: { versionInfo: versionInfo(true), layerComps: { list: [comp(17, 'no c')] } },
      },
    ),
  );
  const [a, b, c] = d.manifest.layers;
  const grouped = await f.success('organizePsdLayers', d.params, {
    op: 'group',
    layer_ids: [b.id, c.id, a.id],
    name: '差分',
    radio: true,
    state: { ...d.state, activeCompId: '17', overrides: { [a.id]: { opacity: 0.8 }, [b.id]: { visible: true } } },
  });
  const g = grouped.manifest.layers[0];
  expect(g).toMatchObject({ name: '差分', isRadioGroup: true, children: [a, b, c] });
  expect(grouped.state.radioGroups).toEqual({ [g.id]: true });
  expect(grouped.state.useOriginalComposite).toBe(false);
  expect(grouped.state.overrides).toEqual({ [a.id]: { opacity: 0.8, visible: false }, [b.id]: { visible: true } });
  expect((await exportPixels(f, d.params)).rgba).toEqual(gray(5));
  const result = await f.success('organizePsdLayers', d.params, {
    op: 'ungroup',
    layer_id: g.id,
    state: {
      ...grouped.state,
      overrides: { ...grouped.state.overrides, [g.id]: { visible: false } },
      userComps: [
        {
          id: 'u',
          name: 'group',
          source: 'sakkan-user',
          layerOverrides: { [g.id]: { visible: false }, [a.id]: { visible: true } },
        },
      ],
    },
  });
  expect(result.manifest).toEqual(d.manifest);
  expect(result.manifest_modified).toBeUndefined();
  expect(result.state.radioGroups).toEqual({});
  expect(result.state.overrides).toEqual(grouped.state.overrides);
  expect(result.state.userComps[0].layerOverrides).toEqual({ [a.id]: { visible: true } });
});
it('creates and releases clipping, refuses a bottom clip, and restores the original embedded composite and state', async ({
  f,
}) => {
  const d = await upload(
    f,
    source([pixel('base', solid(10)), pixel('top', rgba(gray(20), gray(40)))], 2, {
      imageData: rgba(gray(80), gray(90)),
      imageResources: { versionInfo: versionInfo(true) },
    }),
  );
  const [base, top] = d.manifest.layers,
    clip = (layer_id: string, clipping: boolean) => ({ op: 'clip', layer_id, clipping });
  expect((await f.call('organizePsdLayers', d.params, clip(base.id, true))).statusCode).toBe(400);
  const result = await f.success('organizePsdLayers', d.params, clip(top.id, true));
  expect(result.manifest.layers[1].clipping).toBe(true);
  expect(result.state.useOriginalComposite).toBe(false);
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(20), ...gray(0, 0)]);
  await f.success('organizePsdLayers', d.params, clip(top.id, false));
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(20), ...gray(40)]);
  const savedComp = {
    id: 'packed',
    name: '保留未剪裁',
    source: 'sakkan-user',
    layerOverrides: { [top.id]: { clipping: false } },
  };
  const edited = await f.success('organizePsdLayers', d.params, {
    ...clip(top.id, true),
    state: {
      ...d.state,
      activeCompId: 'packed',
      userComps: [savedComp],
      overrides: { [top.id]: { opacity: 1 } },
    },
  });
  expect(edited.state.overrides[top.id]).toEqual({ opacity: 1, clipping: true });
  expect(edited.state.userComps).toEqual([savedComp]);
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(20), ...gray(0, 0)]);
  expect((await exportPixels(f, d.params, { comp_id: 'packed' })).rgba).toEqual([...gray(20), ...gray(40)]);
  expect(await f.success('resetPsd', d.params)).toEqual({
    version_id: d.version.id,
    updated_at: expect.any(String),
    manifest: d.manifest,
    state: d.state,
  });
  expect((await exportPixels(f, d.params)).rgba).toEqual([...gray(80), ...gray(90)]);
});
it('refuses to wrap a group or leaf beyond 32 nested folders and leaves the last valid tree intact', async ({ f }) => {
  const leaf = pixel('leaf', solid(10));
  let nested = leaf;
  for (let i = 0; i < 31; i++) nested = { name: `folder ${i}`, children: [nested] };
  const d = await upload(f, source([nested]));
  const root = await f.success('organizePsdLayers', d.params, { op: 'group', layer_ids: [d.manifest.layers[0].id] });
  let node = root.manifest.layers[0];
  while (node.children) node = node.children[0];
  for (const n of [root.manifest.layers[0], node]) {
    expect((await f.call('organizePsdLayers', d.params, { op: 'group', layer_ids: [n.id] })).statusCode).toBe(400);
  }
  expect(await f.success('getPsdManifest', d.params)).toEqual(root);
});
it('organizes a Sakkan-packed PSD through the same endpoint and restores its exact original manifest and bytes', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  async function tile(name: string, color: number) {
    const png = await sharp(Buffer.from(gray(color)), { raw: { width: 1, height: 1, channels: 4 } })
      .png()
      .toBuffer();
    const r = await f.upload(id, png, `${name}.png`, 'file', { x: '0', y: '0' });
    return rest.upload.response.parse(r.json()).item.id;
  }
  const item_ids = [await tile('base', 30), await tile('top', 160)];
  const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
  const params = { id, item_id: packed.item.id },
    original = await f.success('getPsdManifest', params),
    bytes = (await f.call('downloadItem', params)).rawPayload;
  const [a, b] = original.manifest.layers;
  const grouped = await f.success('organizePsdLayers', params, { op: 'group', layer_ids: [a.id, b.id], radio: true });
  expect(grouped.manifest.layers[0].children).toEqual([a, b]);
  expect(grouped.state.overrides[a.id]).toEqual({ visible: false });
  const clipped = await f.success('organizePsdLayers', params, { op: 'clip', layer_id: b.id, clipping: true });
  expect(clipped.manifest.layers[0].children?.[1].clipping).toBe(true);
  expect(await f.success('resetPsd', params)).toEqual({ ...original, updated_at: expect.any(String) });
  expect((await f.call('downloadItem', params)).rawPayload).toEqual(bytes);
});
it('copies PSD documents into independent versions and does not publish a partial item on failure', async ({ f }) => {
  const d = await upload(f, source([pixel('a', solid(4)), pixel('b', solid(6))]));
  await f.success('mergePsdLayers', d.params, { op: 'merge-visible' });
  const { id, item_id, num, created_at, created_by, poster_sha, ...fields } = d.version;
  const copied = await f.success('createVersion', d.params, {
    ...fields,
    parent_version_id: id,
    copy_from_version_id: id,
  });
  expect(copied.poster_sha).toBe(poster_sha);
  expect((await f.success('getPsdManifest', d.params)).manifest.layers).toHaveLength(1);
  await f.success('resetPsd', d.params);
  expect((await f.success('getPsdManifest', d.params)).manifest.layers).toHaveLength(2);
  await f.success('patchItem', d.params, { rev: 2, current_version_id: id });
  expect((await f.success('getPsdManifest', d.params)).manifest.layers).toHaveLength(1);
  const h = f.works.get(d.id),
    folder = join(h.dir, 'psd'),
    before = readdirSync(folder);
  const fail = await f.upload(d.id, d.bytes, 'again.psd', 'file', { source_version_id: id });
  expect(fail.statusCode).toBe(400);
  expect(readdirSync(folder)).toEqual(before);
  h.db.exec(
    `CREATE TEMP TRIGGER reject_copy BEFORE INSERT ON psd_documents BEGIN SELECT RAISE(ABORT, 'test rollback'); END`,
  );
  const rejected = await f.call('createVersion', d.params, {
    ...fields,
    parent_version_id: id,
    copy_from_version_id: id,
  });
  expect(rejected.statusCode).toBeGreaterThanOrEqual(400);
  expect(readdirSync(folder)).toEqual(before);
});
it('checks version and monotonic state stamps on every PSD mutation and refuses orphan bottom overrides', async ({
  f,
}) => {
  const d = await upload(f, source([pixel('base', solid(1)), pixel('top', solid(2))]));
  const [base] = d.manifest.layers;
  const updated = await f.success('patchPsdState', d.params, {
    expected_version_id: d.version.id,
    expected_updated_at: d.updated_at,
    useOriginalComposite: true,
  });
  expect(updated.updated_at! > d.updated_at!).toBe(true);
  expect(updated.state.useOriginalComposite).toBe(false);
  for (const [endpoint, body] of [
    ['patchPsdState', { useOriginalComposite: true }],
    ['organizePsdLayers', { op: 'rename', layer_id: base.id, name: 'stale' }],
    ['mergePsdLayers', { op: 'merge-visible' }],
    ['resetPsd', {}],
    ['materializePsd', { mode: 'canvas' }],
    ['exportPsdPng', {}],
  ] as const)
    for (const expected of [{ expected_updated_at: d.updated_at }, { expected_version_id: d.item.id }]) {
      const response = await f.call(endpoint, d.params, { ...body, ...expected });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().reason).toBe('PSD 已更新，請重新讀取後再試');
    }
  expect((await f.call('patchPsdState', d.params, { overrides: { [base.id]: { clipping: true } } })).statusCode).toBe(
    400,
  );
  expect((await f.success('getPsdManifest', d.params)).updated_at).toBe(updated.updated_at);
});
it('binds queued PNG exports to the PSD version and state at request time, even without expected fields', async ({
  f,
}) => {
  const d = await upload(f, source([pixel('ink', solid(84))]));
  const { id, item_id, num, created_at, created_by, poster_sha, ...fields } = d.version;
  const v2 = await f.success('createVersion', d.params, { ...fields, parent_version_id: id, copy_from_version_id: id });
  const v1 = await f.success('patchItem', d.params, { rev: 2, current_version_id: id });
  const h = f.works.get(d.id);
  await vi.waitFor(() => expect(h.pending).toBe(0));
  // A stale client is rejected before even trying to acquire a render slot.
  const jobs = vi.spyOn(compositor, 'psdJob');
  try {
    for (const expected of [{ expected_version_id: v2.id }, { expected_updated_at: 'stale' }]) {
      expect((await f.call('exportPsdPng', d.params, expected)).statusCode).toBe(409);
    }
    expect(jobs).not.toHaveBeenCalled();
  } finally {
    jobs.mockRestore();
  }
  for (const change of ['state', 'version']) {
    const pending = h.pending;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slot = compositor.psdJob(() => gate);
    const queued = f.call(
      'exportPsdPng',
      d.params,
      change === 'state' ? { expected_updated_at: d.updated_at } : undefined,
    );
    try {
      await vi.waitFor(() => expect(h.pending).toBe(pending + 1));
      if (change === 'state') await f.success('patchPsdState', d.params, { useOriginalComposite: false });
      else await f.success('patchItem', d.params, { rev: v1.rev, current_version_id: v2.id, locked: true });
    } finally {
      release();
      await slot;
    }
    const response = await queued;
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().reason).toBe('PSD 已更新，請重新讀取後再試');
  }
  expect((await exportPixels(f, d.params, { expected_version_id: v2.id })).rgba).toEqual(gray(84));
});
it('discards every staged tile when the version changes during the second render or the final insert rolls back', async ({
  f,
}) => {
  const d = await upload(f, source([pixel('source', solid(13))]));
  const { id, item_id, num, created_at, created_by, poster_sha, ...fields } = d.version;
  const v2 = await f.success('createVersion', d.params, { ...fields, parent_version_id: id, copy_from_version_id: id });
  let current = await f.success('patchItem', d.params, { rev: 2, current_version_id: id });
  const h = f.works.get(d.id);
  const patch = await f.success('patchPsdState', d.params, {
    userComps: [
      { id: 'a', name: 'A', source: 'sakkan-user', layerOverrides: { [d.manifest.layers[0].id]: { opacity: 0.3 } } },
      { id: 'b', name: 'B', source: 'sakkan-user', layerOverrides: {} },
    ],
  });
  const materialize = () =>
    f.call('materializePsd', d.params, {
      mode: 'tile-comps',
      expected_version_id: id,
      expected_updated_at: patch.updated_at,
    });
  const inventory = () => ({
    files: h.db.prepare('SELECT * FROM files ORDER BY sha').all(),
    disk: readdirSync(join(h.dir, 'images')).sort(),
    items: h.db.prepare('SELECT id FROM items').all(),
    staging: readdirSync(h.dir).filter((n) => n.startsWith('.materialize-')),
  });
  const before = inventory(),
    compose = compositor.composePng;
  const renders = vi.spyOn(compositor, 'composePng');
  try {
    renders.mockImplementationOnce(compose).mockImplementationOnce(async (...args) => {
      expect(inventory().items).toEqual(before.items);
      current = await f.success('patchItem', d.params, { rev: current.rev, current_version_id: v2.id });
      return compose(...args);
    });
    const response = await materialize();
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().reason).toContain('PSD 已更新');
    expect(renders).toHaveBeenCalledTimes(2);
    expect(inventory()).toEqual(before);
  } finally {
    renders.mockRestore();
  }
  await f.success('patchItem', d.params, { rev: current.rev, current_version_id: id });
  h.db.exec(
    `CREATE TEMP TRIGGER reject_last BEFORE INSERT ON items WHEN NEW.data_json->>'name' LIKE '% · B' BEGIN SELECT RAISE(ABORT,'last tile'); END`,
  );
  const history = h.db.prepare('SELECT id FROM history').all();
  expect((await materialize()).statusCode).toBeGreaterThanOrEqual(400);
  expect(inventory()).toEqual(before);
  expect(h.db.prepare('SELECT id FROM history').all()).toEqual(history);
});
it('preserves an effectively clipped hidden branch and rejects clips without their true base', async ({ f }) => {
  const d = await upload(
    f,
    source([
      pixel('hidden base', solid(1), { hidden: true }),
      pixel('override', solid(2)),
      pixel('clip', solid(3), { clipping: true }),
      pixel('visible', solid(4)),
    ]),
  );
  const [base, one, two] = d.manifest.layers;
  const patch = await f.success('patchPsdState', d.params, { overrides: { [one.id]: { clipping: true } } });
  expect(
    (await f.call('mergePsdLayers', d.params, { op: 'merge-selected', layer_ids: [one.id, two.id] })).statusCode,
  ).toBe(400);
  expect((await f.success('getPsdManifest', d.params)).updated_at).toBe(patch.updated_at);
  const merged = await f.success('mergePsdLayers', d.params, { op: 'merge-visible' });
  expect(merged.manifest.layers.slice(0, 3).map((l) => l.id)).toEqual([base.id, one.id, two.id]);
  expect((await exportPixels(f, d.params)).rgba).toEqual(gray(4));
});
it('keeps single-mode pass-through blends over an external backdrop and rejects mixed dependent modes', async ({
  f,
}) => {
  const d = await upload(
    f,
    source([
      pixel('back', solid(120)),
      {
        name: 'shading',
        blendMode: 'pass through',
        children: [
          pixel('a', solid(128), { blendMode: 'multiply' }),
          pixel('b', solid(191), { blendMode: 'multiply' }),
        ],
      },
    ]),
  );
  const folder = d.manifest.layers[1],
    body = { op: 'merge-group', layer_id: folder.id };
  const before = await exportPixels(f, d.params);
  const merged = await f.success('mergePsdLayers', d.params, body);
  expect(merged.manifest.layers[1].blendMode).toBe('multiply');
  expect(await exportPixels(f, d.params)).toEqual(before);
  await f.success('resetPsd', d.params);
  const updated = await f.success('patchPsdState', d.params, {
    overrides: { [folder.children![1].id]: { blendMode: 'screen' } },
  });
  expect((await f.call('mergePsdLayers', d.params, body)).statusCode).toBe(400);
  expect((await f.success('getPsdManifest', d.params)).updated_at).toBe(updated.updated_at);
});
it('applies CMYK overlay with zero fill while retaining the overall opacity and mask', async ({ f }) => {
  const d = await upload(
    f,
    source([
      pixel('overlay', solid(120), {
        fillOpacity: 0,
        opacity: 128 / 255,
        mask: { defaultColor: 255, imageData: solid(128) },
        effects: {
          solidFill: [{ enabled: true, opacity: 1, blendMode: 'normal', color: { c: 255, m: 0, y: 0, k: 0 } }],
        },
      }),
    ]),
  );
  expect((await exportPixels(f, d.params)).rgba).toEqual([0, 255, 255, 64]);
});
it('finishes deeply nested pass-through clip bases without repainting each subtree twice', async ({ f }) => {
  let child: Layer = pixel('dot', solid(128, 128), { blendMode: 'multiply' });
  for (let i = 0; i < 17; i++)
    child = {
      name: `pass${i}`,
      blendMode: 'pass through',
      children: [child, pixel('clip', solid(200), { clipping: true })],
    };
  const d = await upload(f, source([pixel('back', solid(100)), child]));
  expect((await exportPixels(f, d.params)).rgba).toEqual(gray(150));
});
it('rejects canvas and independently oversized layer budgets before decoding or publishing any files', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {}),
    h = f.works.get(id);
  const doc = writePsdBuffer(source([pixel('test', solid(4))]));
  for (const [width, height] of [
    [30001, 1],
    [10000, 10000],
  ]) {
    const large = Buffer.from(doc);
    large.writeUInt32BE(width, 18);
    large.writeUInt32BE(height, 14);
    const r = await f.upload(id, large, 'big.psb');
    expect(r.statusCode, r.body).toBe(413);
    expect(r.json().reason).toContain('上限');
  }
  const section = 26 + 4 + doc.readUInt32BE(26),
    records = section + 4 + doc.readUInt32BE(section) + 4 + 4 + 2;
  const bad = Buffer.from(doc);
  bad.writeInt32BE(10000, records + 8);
  bad.writeInt32BE(10000, records + 12);
  const r = await f.upload(id, bad, 'layer.psd');
  expect(r.statusCode, r.body).toBe(413);
  expect(r.json().reason).toContain('512 MB');
  expect(h.db.prepare('SELECT count(*) n FROM files').get()?.n).toBe(0);
  expect(h.db.prepare('SELECT count(*) n FROM psd_documents').get()?.n).toBe(0);
  expect(existsSync(join(h.dir, 'psd')) ? readdirSync(join(h.dir, 'psd')) : []).toEqual([]);

  // Lowering psd_max_mb tightens single-canvas pixel budget (128 MB -> 16 MP maxPixels); raising it relaxes it.
  await f.success('patchSettings', {}, { psd_max_mb: 128 });
  const medium = Buffer.from(doc);
  medium.writeUInt32BE(5000, 18);
  medium.writeUInt32BE(5000, 14);
  const tight = await f.upload(id, medium, 'medium.psd');
  expect(tight.statusCode, tight.body).toBe(413);
  expect(tight.json().reason).toContain('128 MB');
});
