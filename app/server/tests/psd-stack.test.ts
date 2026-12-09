import { expect, vi } from 'vitest';
import sharp from 'sharp';
import { readPsd } from 'ag-psd';
import { rest, psdMime } from '@sakkan/shared';
import * as compositor from '../src/blobs/psd-composite.js';
import { test, type TestEnv } from './fixture.js';
vi.setConfig({ testTimeout: 30_000 });
async function tile(
  f: TestEnv,
  id: string,
  name: string,
  color: string,
  width: number,
  height: number,
  x: number,
  y: number,
) {
  const png = await sharp({ create: { width, height, channels: 4, background: color } })
    .png()
    .toBuffer();
  return rest.upload.response.parse(
    (await f.upload(id, png, name + '.png', 'file', { x: String(x), y: String(y) })).json(),
  ).item;
}
async function setup(f: TestEnv) {
  const { id } = await f.success('createWork', {}, {}),
    base = await tile(f, id, 'base', '#ff8040', 12, 10, 100, 80);
  const over = await tile(f, id, 'over', '#0080ff', 4, 6, 98, 87);
  return { id, base, over, item_ids: [over.id, base.id] };
}
async function pixels(bytes: Buffer) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    info,
    at: (x: number, y: number) => Array.from(data.subarray((x + y * info.width) * 4, (x + y * info.width) * 4 + 4)),
  };
}
test('clips an overhanging layer without stretching it; union keeps the off-canvas pixels and transparency', async ({
  f,
}) => {
  const { id, item_ids, over } = await setup(f);
  await f.success(
    'patchItem',
    { id, item_id: over.id },
    { rev: over.rev, data_json: { ...over.data_json, blend_mode: 'multiply', opacity: 1 } },
  );
  const a = await f.call('exportCanvasStack', { id }, { item_ids });
  expect(a.statusCode).toBe(200);
  expect(a.headers['content-type']).toContain('image/png');
  const base = await pixels(a.rawPayload);
  expect(base.info).toMatchObject({ width: 12, height: 10 });
  expect(base.at(0, 7)).toEqual([0, 64, 64, 255]);
  expect(base.at(2, 7)).toEqual([255, 128, 64, 255]);
  const union = await pixels((await f.call('exportCanvasStack', { id }, { item_ids, bounds: 'union' })).rawPayload);
  expect(union.info).toMatchObject({ width: 14, height: 13 });
  expect(union.at(0, 0)[3]).toBe(0);
  expect(union.at(0, 12)).toEqual([0, 128, 255, 255]);
  const copy = await f.success('stackCanvasImages', { id }, { item_ids, bounds: 'union', mode: 'flatten' });
  expect(copy.item).toMatchObject({ x: 136, y: 80, w: 14, h: 13 });
  expect(copy.archived_ids).toEqual([]);
});
test('packs a genuine layered PSD, including a hidden rotated layer with a negative bbox, native assets and poster', async ({
  f,
}) => {
  const { id, item_ids, over } = await setup(f);
  await f.success(
    'patchItem',
    { id, item_id: over.id },
    {
      rev: over.rev,
      rotation: 90,
      hidden: true,
      x: 103,
      y: 79,
      data_json: { name: 'rotated', blend_mode: 'hard-light', opacity: 0.6 },
    },
  );
  const d = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
  expect(d.version).toMatchObject({
    mime: psdMime,
    poster_sha: expect.any(String),
    width: 12,
    height: 10,
    media_json: { format: 'psd', layer_count: 2 },
  });
  const params = { id, item_id: d.item.id },
    { manifest } = await f.success('getPsdManifest', params);
  expect(manifest.layers[1]).toMatchObject({
    name: 'rotated',
    visible: false,
    blendMode: 'hard light',
    opacity: 0.6,
    bbox: { left: -3, top: -1, right: 3, bottom: 3 },
  });
  const native = (await f.call('downloadItem', params)).rawPayload;
  expect(native.toString('ascii', 0, 4)).toBe('8BPS');
  const original = readPsd(native, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  expect(original.children?.[1]).toMatchObject({ left: -3, top: -1, right: 3, bottom: 3, hidden: true });
  for (const asset of Object.values(manifest.layers[1].assets!))
    expect((await f.call('psdAsset', { id, version_id: d.version.id, asset })).statusCode).toBe(200);
  const fromPsd = await f.call('exportCanvasStack', { id }, { item_ids: [d.item.id, over.id] });
  expect(fromPsd.statusCode).toBe(200);
});
test('keeps soft base alpha, hidden clipping bases, folder opacity, native children and remapped radio/comp IDs', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const bytes = Buffer.alloc(12 * 8 * 4);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) bytes.set([96, 144, 192, x < 4 ? 255 : 128], (y * 12 + x) * 4);
  const base = rest.upload.response.parse(
    (
      await f.upload(
        id,
        await sharp(bytes, { raw: { width: 12, height: 8, channels: 4 } })
          .png()
          .toBuffer(),
        'base.png',
      )
    ).json(),
  ).item;
  const over = await tile(f, id, 'over', '#e0a060', 12, 8, base.x, base.y);
  const spare = await tile(f, id, 'spare', '#ff0000', 12, 8, base.x, base.y);
  const g = { id: 'expression', name: '表情差分', radio: true, blend_mode: 'pass through', opacity: 0.5 };
  const item_ids = [base.id, over.id, spare.id];
  const saved = {
    id: 'blue',
    name: '無剪裁',
    overrides: {
      [base.id]: { hidden: true, opacity: 1, blend_mode: 'normal', clipping: false, group_hidden: false },
      [over.id]: { hidden: false, opacity: 1, blend_mode: 'screen', clipping: false, group_hidden: false },
      [spare.id]: { hidden: true, opacity: 1, blend_mode: 'normal', clipping: true, group_hidden: false },
    },
  };
  const current = [];
  for (const t of [base, over, spare])
    current.push(
      await f.success(
        'patchItem',
        { id, item_id: t.id },
        {
          rev: t.rev,
          hidden: t === spare,
          data_json: {
            ...t.data_json,
            layer_group: g,
            clipping: t !== base,
            blend_mode: t === over ? 'multiply' : 'normal',
            ...(t === base && { layer_comps: [saved] }),
          },
        },
      ),
    );
  const exported = async () => pixels((await f.call('exportCanvasStack', { id }, { item_ids })).rawPayload);
  const png = await exported();
  expect(png.at(1, 2)).toEqual([84, 90, 72, 128]);
  expect(png.at(6, 2)).toEqual([84, 90, 72, 64]);
  expect(png.at(10, 2)[3]).toBe(0);
  const flat = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'flatten' });
  expect((await pixels((await f.call('downloadItem', { id, item_id: flat.item.id })).rawPayload)).at(6, 2)).toEqual(
    png.at(6, 2),
  );
  const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' }),
    params = { id, item_id: packed.item.id };
  const raw = readPsd((await f.call('downloadItem', params)).rawPayload, {
    skipCompositeImageData: true,
    skipLayerImageData: true,
    skipThumbnail: true,
  });
  expect(raw.children).toHaveLength(1);
  expect(raw.children![0]).toMatchObject({
    name: '表情差分',
    opened: true,
    blendMode: 'pass through',
    children: [
      { name: 'base.png' },
      { name: 'over.png', clipping: true },
      { name: 'spare.png', hidden: true, clipping: true },
    ],
  });
  const { manifest, state } = await f.success('getPsdManifest', params),
    folder = manifest.layers[0],
    [b, u, s] = folder.children!;
  expect(folder).toMatchObject({ kind: 'group', visible: true, isRadioGroup: true });
  expect(Math.abs(folder.opacity - 0.5)).toBeLessThan(1 / 255);
  expect(state.radioGroups).toEqual({ [folder.id]: true });
  expect(manifest.layerComps).toMatchObject([
    {
      id: 'blue',
      name: '無剪裁',
      layerOverrides: {
        [b.id]: { visible: false },
        [u.id]: { visible: true, clipping: false, blendMode: 'screen' },
        [s.id]: { visible: false },
        [folder.id]: { visible: true },
      },
    },
  ]);
  const reset = await f.success('resetPsd', params);
  expect(reset.manifest.layerComps).toEqual(manifest.layerComps);
  expect(reset.state.radioGroups).toEqual(state.radioGroups);
  expect(
    (await pixels((await f.call('exportPsdPng', params, { comp_id: 'blue' })).rawPayload)).at(10, 2)[3],
  ).toBeGreaterThan(120);
  await f.success('patchItem', { id, item_id: base.id }, { rev: current[0].rev, hidden: true });
  expect((await exported()).at(1, 2)[3]).toBe(0);
  for (const t of current)
    await f.success(
      'patchItem',
      { id, item_id: t.id },
      {
        rev: t.rev + (t.id === base.id ? 1 : 0),
        hidden: t.id === spare.id,
        data_json: { ...t.data_json, layer_group: { ...g, hidden: true } },
      },
    );
  expect((await exported()).at(1, 2)[3]).toBe(0);
  const hidden = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd' });
  expect((await f.success('getPsdManifest', { id, item_id: hidden.item.id })).manifest.layers[0].visible).toBe(false);
});
test('applies sparse per-item and per-folder stack overrides without storing them or replacing orphan clips', async ({
  f,
}) => {
  const { id, item_ids, base, over } = await setup(f),
    group = { id: 'stack', name: 'overlap', blend_mode: 'pass-through' };
  for (const item of [base, over])
    await f.success(
      'patchItem',
      { id, item_id: item.id },
      { rev: item.rev, data_json: { ...item.data_json, layer_group: group } },
    );
  const originals = (await f.success('getWork', { id })).items;
  const overrides = {
    [over.id]: { opacity: 0.5, blend_mode: 'hard-light', group_opacity: 0.5, group_blend_mode: 'hard light' },
  };
  const exported = await f.call('exportCanvasStack', { id }, { item_ids, overrides });
  const expected = (await pixels(exported.rawPayload)).at(0, 7);
  expect(expected[3]).toBe(128);
  expect(expected.slice(0, 3)).not.toEqual([0, 128, 255]);
  const packed = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'psd', overrides });
  const { manifest } = await f.success('getPsdManifest', { id, item_id: packed.item.id });
  expect(manifest.layers[0].blendMode).toBe('hard light');
  expect(manifest.layers[0].opacity).toBeCloseTo(0.5, 2);
  expect(manifest.layers[0].children![1].blendMode).toBe('hard light');
  const flattened = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'flatten', overrides });
  expect(
    (await pixels((await f.call('downloadItem', { id, item_id: flattened.item.id })).rawPayload)).at(0, 7),
  ).toEqual(expected);
  const history = await f.success('listHistory', { id });
  for (const bottom of [{ clipping: true }, { hidden: true }]) {
    const result = await f.call(
      'stackCanvasImages',
      { id },
      { item_ids, replace: true, mode: 'flatten', overrides: { [base.id]: bottom, [over.id]: { clipping: true } } },
    );
    expect(result.statusCode, result.body).toBe(400);
  }
  expect((await f.success('getWork', { id })).items.filter((i) => item_ids.includes(i.id))).toEqual(originals);
  expect(await f.success('listHistory', { id })).toEqual(history);
});
test('uses oriented native width for EXIF-rotated base density', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const jpeg = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'red' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const { item } = rest.upload.response.parse((await f.upload(id, jpeg, 'rotated.jpg')).json());
  await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, w: 8, h: 12 });
  const top = await tile(f, id, 'top', 'blue', 2, 2, item.x, item.y);
  const output = await f.call('exportCanvasStack', { id }, { item_ids: [item.id, top.id] });
  expect(await sharp(output.rawPayload).metadata()).toMatchObject({ width: 8, height: 12 });
});
test('rejects a visible intervening tile at commit, without archiving anything, but permits save-as', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const base = await tile(f, id, 'base', 'red', 20, 20, 0, 0);
  const mid = await tile(f, id, 'mid', 'green', 20, 20, 20, 0); // only touches until moved during render
  const top = await tile(f, id, 'top', 'blue', 20, 20, 0, 0);
  const body = { item_ids: [top.id, base.id], mode: 'flatten', replace: true };
  expect(base.z < mid.z && mid.z < top.z).toBe(true);
  const h = f.works.get(id),
    inventory = () => ({
      history: h.db.prepare('SELECT id FROM history').all(),
      files: h.db.prepare('SELECT sha FROM files').all(),
    });
  let before = inventory();
  const png = compositor.composePng;
  const render = vi.spyOn(compositor, 'composePng').mockImplementationOnce(async (...args) => {
    await f.success('patchItem', { id, item_id: mid.id }, { rev: mid.rev, rotation: 90 });
    before = inventory();
    return png(...args);
  });
  try {
    const r = await f.call('stackCanvasImages', { id }, body);
    expect(r.statusCode, r.body).toBe(400);
    expect(r.json().reason).toBe('所選圖層之間夾有其他可見圖層，請改為另存或一併選取');
  } finally {
    render.mockRestore();
  }
  expect(inventory()).toEqual(before);
  expect((await f.success('getWork', { id })).items.map((t) => t.id).sort()).toEqual([base.id, mid.id, top.id].sort());
  const copy = await f.success('stackCanvasImages', { id }, { ...body, replace: false });
  expect(copy.archived_ids).toEqual([]);
  const parent = await f.success('createItem', { id }, { kind: 'group', hidden: true });
  for (const style of [
    { x: 40 }, // rotated bbox only touches the stack's right edge
    { x: 20, hidden: true },
    { hidden: false, data_json: { opacity: 0 } },
    { data_json: { layer_group: { id: 'off', hidden: true } } },
    { data_json: { layer_group: { id: 'clear', opacity: 0 } } },
    { data_json: { layer_group: { id: 'orphan' }, clipping: true } },
    { parent_id: parent.id, data_json: {} },
  ]) {
    const work = await f.success('getWork', { id });
    await f.success(
      'patchItem',
      { id, item_id: mid.id },
      { rev: work.items.find((i) => i.id === mid.id)!.rev, ...style },
    );
    expect((await f.success('stackCanvasImages', { id }, body)).archived_ids).toEqual([base.id, top.id]);
    await f.success('undo', { id });
  }
});
test('replaces at the base z in one undoable step, retaining unrelated images and rejecting locked/invalid sources', async ({
  f,
}) => {
  const { id, item_ids, over, base } = await setup(f),
    hidden = await tile(f, id, 'hidden', '#222', 2, 2, 100, 80);
  await f.success('patchItem', { id, item_id: hidden.id }, { rev: hidden.rev, hidden: true });
  const before = await f.success('getWork', { id });
  const r = await f.success('stackCanvasImages', { id }, { item_ids, mode: 'flatten', replace: true });
  expect(r.item).toMatchObject({ x: 100, y: 80, w: 12, h: 10, z: base.z });
  expect(r.archived_ids).toEqual([base.id, over.id]);
  expect((await f.success('getWork', { id })).items.map((t) => t.id).sort()).toEqual([hidden.id, r.item.id].sort());
  await f.success('undo', { id });
  const restored = (await f.success('getWork', { id })).items;
  expect(restored.map((t) => [t.id, t.x, t.y, t.z, t.hidden]).sort()).toEqual(
    before.items.map((t) => [t.id, t.x, t.y, t.z, t.hidden]).sort(),
  );
  await f.success(
    'patchItem',
    { id, item_id: over.id },
    { rev: restored.find((t) => t.id === over.id)!.rev, locked: true },
  );
  expect((await f.call('stackCanvasImages', { id }, { item_ids, replace: true, mode: 'flatten' })).statusCode).toBe(
    423,
  );
  expect((await f.success('getWork', { id })).items).toHaveLength(3);
  expect((await f.call('exportCanvasStack', { id }, { item_ids: [over.id, over.id] })).statusCode).toBe(400);
  const note = await f.success('createItem', { id }, { kind: 'note' });
  expect((await f.call('stackCanvasImages', { id }, { item_ids: [over.id, note.id], mode: 'psd' })).statusCode).toBe(
    400,
  );
});
