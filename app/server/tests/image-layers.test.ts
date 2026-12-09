import { expect } from 'vitest';
import sharp from 'sharp';
import { test, type TestEnv } from './fixture.js';
import { scene } from './agent-fixture.js';
import { dropThreadAnchors } from './migration-fixture.js';
import { uploadImage, png } from './discussion-fixture.js';
import { addLayer } from '../src/db/layers.js';
import { fileRecord, filePath } from '../src/blobs/store.js';
import { connect, firstText, json, imageBytes } from './mcp-fixture.js';
async function setup(f: TestEnv) {
  const ctx = await scene(f);
  const base = await uploadImage(f, ctx.id, '立繪', '#000000');
  return { ...ctx, ...base, itemParams: { id: ctx.id, item_id: base.item.id } };
}
test('layer import rejects aspect ratio mismatch, resizes matching input and clears pixels outside region', async ({
  f,
}) => {
  const { h, actor, item } = await setup(f);
  await expect(addLayer(h, actor, item.id, () => png(50, 36, 'red'), 'wrong')).rejects.toThrow('寬高比');
  const { layer } = await addLayer(h, actor, item.id, () => png(50, 40, 'red'), 'half', { x: 0.5, y: 0, w: 0.5, h: 1 });
  const file = fileRecord(h, layer.blob_sha);
  expect(file).toMatchObject({
    width: 100,
    height: 80,
    mime: 'image/png',
    rel_path: expect.stringMatching(/^images\/layer_\d{6}_\d+\.png$/),
  });
  const pixels = await sharp(filePath(h, file)).raw().toBuffer();
  expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  expect([...pixels.subarray(200, 204)]).toEqual([255, 0, 0, 255]);
});
test('v6 migration preserves existing layer rows and their base version', async ({ f }) => {
  const { h, id, item, version } = await setup(f);
  h.db.exec(
    `${dropThreadAnchors} DROP TABLE permission_requests; DROP INDEX layers_by_version; ALTER TABLE image_layers DROP COLUMN archived_at; ALTER TABLE messages DROP COLUMN claimed_at; DELETE FROM schema_version WHERE version>=7;`,
  );
  h.db
    .prepare('INSERT INTO image_layers VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(version.id, item.id, version.id, '舊候選', 'a', version.blob_sha, 0.4, 1, 'user', version.created_at);
  h.close();
  expect((await f.success('getWork', { id })).layers).toMatchObject([
    { id: version.id, archived_at: null, opacity: 0.4, base_version_id: version.id },
  ]);
});
test('MCP add_layer enforces view permission before reading and creates marked copy on protected target', async ({
  f,
}) => {
  const { h, id, item, itemParams, version, actor, agent, permission } = await setup(f);
  const { call } = await connect(f, id, agent.id);
  const args = {
    item_id: item.id,
    image: { base64: (await png(50, 40, 'red')).toString('base64'), mime: 'image/png' },
    name: '暖光',
  };
  await permission('view');
  expect(firstText(await call('add_layer', args, true))).toContain('只能看');
  expect(h.db.prepare('SELECT count(*) n FROM files').get()?.n).toBe(1);
  await permission('edit');
  await f.success('patchItem', itemParams, { rev: item.rev, locked: true });
  const copy = json(await call('add_layer', args));
  expect(copy).toMatchObject({
    copied_from: item.id,
    item: { owner: actor, new_by: actor, x: item.x + item.w + 24 },
    layer: { created_by: actor, item_id: copy.item.id, base_version_id: copy.item.current_version_id },
  });
  expect(json(await call('get_item', { item_id: item.id })).layers).toEqual([]);
  expect(json(await call('get_item', { item_id: copy.item.id }))).toMatchObject({
    versions: [{ blob_sha: version.blob_sha }],
    layers: [{ id: copy.layer.id }],
  });
  const pix = await sharp(imageBytes(await call('view_image', { item_id: copy.item.id })))
    .raw()
    .toBuffer();
  expect(pix[0]).toBeGreaterThan(240);
  expect(pix[1]).toBeLessThan(15);
  const history = await f.success('listHistory', { id });
  await f.success('revert', { id, history_id: history[0].id });
  expect((await f.success('getWork', { id })).layers).toHaveLength(0);
  await f.success('reapply', { id, history_id: history[0].id });
  expect((await f.success('getWork', { id })).layers).toHaveLength(1);
});
test('layer visibility and opacity skip history; rename/order and archive restore through user undo', async ({ f }) => {
  const { id, h, actor, item } = await setup(f);
  const { layer } = await addLayer(h, actor, item.id, () => png(100, 80, 'blue'), '天空');
  const p = { id, layer_id: layer.id };
  const steps = () => f.success('listHistory', { id });
  const original = await steps();
  await f.success('patchLayer', p, { visible: false, opacity: 0.5 });
  expect(await steps()).toEqual(original);
  await f.success('patchLayer', p, { name: '山谷', z: 'A' });
  expect(await steps()).toHaveLength(original.length + 1);
  await f.success('archiveLayer', p);
  expect(await steps()).toHaveLength(original.length + 2);
  expect((await f.success('getWork', { id })).layers).toEqual([]);
  await f.success('undo', { id });
  expect((await f.success('getWork', { id })).layers[0]).toMatchObject({
    id: layer.id,
    name: '山谷',
    archived_at: null,
    opacity: 0.5,
    visible: false,
  });
  await f.success('undo', { id });
  expect((await f.success('getWork', { id })).layers[0]).toMatchObject({
    name: '天空',
    z: layer.z,
    opacity: 0.5,
    visible: false,
  });
  const events = h.db
    .prepare("SELECT type FROM events WHERE type LIKE 'layer.%' ORDER BY seq")
    .all()
    .map((r) => r.type);
  expect(events).toEqual([
    'layer.created',
    'layer.updated',
    'layer.updated',
    'layer.archived',
    'layer.restored',
    'layer.updated',
  ]);
});
test('compose blends two half-opacity colors in order, records edit_from and part snapshots, switches versions in one step', async ({
  f,
}) => {
  const { id, h, actor, item, itemParams, version, agent } = await setup(f);
  const { call } = await connect(f, id, agent.id);
  const add = async (color: string) => (await addLayer(h, actor, item.id, () => png(100, 80, color), color)).layer;
  const red = await add('red'),
    blue = await add('blue'),
    green = await add('green');
  for (const l of [red, blue]) await f.success('patchLayer', { id, layer_id: l.id }, { opacity: 0.5 });
  await f.success('patchLayer', { id, layer_id: green.id }, { visible: false });
  const before = await f.success('listHistory', { id });
  const v = await f.success('composeLayers', itemParams);
  const history = await f.success('listHistory', { id });
  expect(history).toHaveLength(before.length + 1);
  expect(history[0].summary).toContain('合成了');
  expect(v).toMatchObject({
    num: 2,
    parent_version_id: version.id,
    gen_meta_json: {
      composite: [red, blue].map((l) => ({
        layer_id: l.id,
        name: l.name,
        blob_sha: l.blob_sha,
        opacity: 0.5,
        z: l.z,
        created_by: actor,
      })),
    },
  });
  expect(h.db.prepare('SELECT source_version_id,relation FROM lineage WHERE child_version_id=?').all(v.id)).toEqual([
    { source_version_id: version.id, relation: 'edit_from' },
  ]);
  const pix = await sharp(filePath(h, fileRecord(h, v.blob_sha)))
    .raw()
    .toBuffer();
  expect(Math.abs(pix[0] - 64)).toBeLessThanOrEqual(1);
  expect(pix[1]).toBe(0);
  expect(Math.abs(pix[2] - 128)).toBeLessThanOrEqual(1);
  const detail = async () => json(await call('get_item', { item_id: item.id }));
  expect(await detail()).toMatchObject({ item: { current_version_id: v.id }, layers: [] });
  await f.success('undo', { id });
  expect(await detail()).toMatchObject({
    item: { current_version_id: version.id },
    layers: [{ id: red.id }, { id: blue.id }, { id: green.id }],
  });
});
