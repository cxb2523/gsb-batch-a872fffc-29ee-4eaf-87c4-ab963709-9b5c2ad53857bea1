import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { psdTools } from '../src/mcp/psd-tools.js';
import { toolsFor } from '../src/mcp/tools.js';
import * as compositor from '../src/blobs/psd-composite.js';
import * as assets from '../src/blobs/psd-parse.js';
import * as pages from '../src/blobs/pages.js';
import { readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writePsdBuffer } from 'ag-psd';
import { psdMime, type Item, type Version } from '@sakkan/shared';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import { psdJob } from '../src/blobs/psd-composite.js';
import { test, type TestEnv } from './fixture.js';
import { conversation, png } from './discussion-fixture.js';
import { connect, firstText, imageBytes, json } from './mcp-fixture.js';

vi.setConfig({ testTimeout: 60_000 });
type Call = Awaited<ReturnType<typeof connect>>['call'];
type Placed = { item: Item; version: Version };
const rgba = (w: number, h: number, color: number[]) => ({
  width: w,
  height: h,
  data: Buffer.alloc(w * h * 4, Buffer.from([...color, 255])),
});
function native(psb = false) {
  return writePsdBuffer(
    {
      width: 32,
      height: 16,
      // Green only occurs in the original merged preview; live layers are red and blue.
      imageData: rgba(32, 16, [0, 255, 0]),
      imageResources: {
        versionInfo: { hasRealMergedData: true, writerName: 'test', readerName: 'Photoshop', fileVersion: 1 },
        layerComps: { list: [{ id: 7, name: 'no blue', capturedInfo: 1 }] },
      },
      children: [
        { name: 'red', imageData: rgba(32, 16, [255, 0, 0]) },
        {
          name: 'folder',
          blendMode: 'pass through',
          children: [
            {
              name: 'blue',
              left: 8,
              top: 4,
              imageData: rgba(16, 8, [0, 0, 255]),
              comps: { settings: [{ compList: [7], enabled: false }] },
            },
          ],
        },
        { name: 'empty', children: [] },
      ],
    },
    { noBackground: true, psb },
  );
}
async function setup(f: TestEnv) {
  const { id, agent } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  return { id, agent, call };
}
async function placePsd(f: TestEnv, call: Call) {
  const path = join(f.dir, 'art.psd');
  await writeFile(path, native());
  const { item, version }: Placed = json(await call('place_item', { media: { path }, x: 0, y: 0 }));
  const target = { item_id: item.id };
  const inspect = async () => json(await call('inspect_psd', target));
  const edit = async (action: Record<string, unknown>) => json(await call('edit_psd', { ...target, action }));
  const view = (args: Record<string, unknown> = {}) => call('view_image', { ...target, ...args });
  return { item, version, target, inspect, edit, view };
}
async function media(color: string, w = 32, h = 16) {
  return { base64: (await png(w, h, color)).toString('base64'), mime: 'image/png' };
}
async function tile(call: Call, color: string, title: string): Promise<Placed> {
  return json(await call('place_item', { media: await media(color), title, x: 0, y: 0 }));
}
async function rgb(bytes: Buffer, x?: number, y?: number) {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const off = ((y ?? Math.floor(info.height / 2)) * info.width + (x ?? Math.floor(info.width / 2))) * info.channels;
  return Array.from(data.subarray(off, off + 3));
}
async function colorNear(bytes: Buffer, color: number[], x?: number, y?: number) {
  const sample = await rgb(bytes, x, y);
  color.forEach((v, i) => expect(Math.abs(v - sample[i]), `RGB ${sample}`).toBeLessThan(9));
}

test('SDK reads native layers and previews original, live, comp and individual layers without changing state', async ({
  f,
}) => {
  const { id, call } = await setup(f);
  const { item, version, target, inspect, edit, view } = await placePsd(f, call);
  expect(version).toMatchObject({ mime: psdMime, poster_sha: expect.any(String) });
  expect(firstText(await call('list_canvas'))).toMatch(
    new RegExp(`^${item.id} psd "art.psd" v=1/1 .* layers=4 marks=0 flags=new feedback=0$`),
  );
  const doc = await inspect();
  const [red, folder, empty] = doc.layers,
    [blue] = folder.children;
  expect(doc).toMatchObject({
    ...target,
    version_id: version.id,
    width: 32,
    height: 16,
    is_psb: false,
    manifest_modified: false,
    capabilities: { hasAdjustmentLayers: false },
    state: { useOriginalComposite: true },
    layer_comps: [{ id: '7', source: 'psd-native' }],
  });
  expect(blue).toMatchObject({
    name: 'blue',
    kind: 'pixel',
    visible: true,
    effective_visible: true,
    opacity: 1,
    effective_opacity: 1,
    fill_opacity: 1,
    effective_fill_opacity: 1,
    blend_mode: 'normal',
    effective_blend_mode: 'normal',
    clipping: false,
    effective_clipping: false,
    has_mask: false,
    is_radio_group: false,
    bbox: { left: 8, top: 4, right: 24, bottom: 12 },
    children: [],
  });
  expect(json(await call('get_item', target)).psd).toEqual({
    version_id: version.id,
    width: 32,
    height: 16,
    is_psb: false,
    manifest_modified: false,
    use_original_composite: true,
    active_comp_id: null,
    layer_count: 4,
    comps: [{ id: '7', name: 'no blue', source: 'psd-native' }],
  });
  await colorNear(imageBytes(await view()), [0, 255, 0]);
  await edit({ op: 'patch_state', overrides: { [blue.id]: { visible: true, opacity: 0.5, blendMode: 'multiply' } } });
  const leaf = await sharp(imageBytes(await view({ layer_id: blue.id })))
    .ensureAlpha()
    .raw()
    .toBuffer();
  expect(leaf[3]).toBe(128);
  await colorNear(imageBytes(await view()), [128, 0, 0]);
  expect((await inspect()).layers[1].children[0]).toMatchObject({
    opacity: 1,
    effective_opacity: 0.5,
    effective_blend_mode: 'multiply',
  });
  await edit({ op: 'patch_state', overrides: { [blue.id]: { visible: false } } });
  await colorNear(imageBytes(await view()), [255, 0, 0]);
  await edit({ op: 'patch_state', replace_overrides: true });
  await colorNear(imageBytes(await view()), [0, 0, 255]);
  const before = (await inspect()).state;
  await colorNear(imageBytes(await view({ comp_id: '7' })), [255, 0, 0]);
  await colorNear(imageBytes(await view({ layer_id: folder.id })), [0, 0, 255]);
  const isolated = await view({ layer_id: blue.id, region: { x: 0.5, y: 0, w: 0.5, h: 1 }, max_size: 4 });
  expect(json(isolated)).toMatchObject({ kind: 'psd', layer_id: blue.id, layer_name: 'blue' });
  expect(await sharp(imageBytes(isolated)).metadata()).toMatchObject({ format: 'webp', width: 4, height: 4 });
  await colorNear(imageBytes(isolated), [0, 0, 255]);
  await f.success(
    'createItem',
    { id },
    {
      kind: 'stroke',
      parent_id: item.id,
      data_json: { tool: 'pen', color: '#000000', width: 6, points: [0.625, 0.5] },
    },
  );
  await colorNear(imageBytes(await view({ layer_id: blue.id, annotations: true })), [0, 0, 0], 12, 4);
  for (const opts of [
    { comp_id: 'not found' },
    { layer_id: 'not found' },
    { comp_id: '7', layer_id: red.id },
    { layer_id: empty.id },
  ]) {
    expect(firstText(await call('view_image', { ...target, ...opts }, true))).toMatch(/PSD|同時/);
  }
  expect((await inspect()).state).toEqual(before);
  // Add a native PSB to this item; version 1 must still refer to its own edited tree and files.
  const path = join(f.dir, 'family.psb');
  await writeFile(path, native(true));
  const next = json(await call('add_version', { ...target, media: { path } }));
  expect(next.version).toMatchObject({ num: 2, mime: psdMime, poster_sha: expect.any(String) });
  expect((await inspect()).is_psb).toBe(true);
  await colorNear(imageBytes(await view({ version: version.id })), [0, 0, 255]);
  await colorNear(imageBytes(await view()), [0, 255, 0]);
  const plain = { item_id: (await tile(call, '#123456', 'plain')).item.id };
  expect(json(await call('get_item', plain))).not.toHaveProperty('psd');
  for (const opt of [{ layer_id: blue.id }, { comp_id: '7' }])
    expect(firstText(await call('view_image', { ...plain, ...opt }, true))).toContain('只有 PSD');
});

test('SDK edits override maps, user comps, folders, clipping and merge targets, materializes both modes and resets', async ({
  f,
}) => {
  const { call, agent } = await setup(f);
  const { target, inspect, edit } = await placePsd(f, call);
  const initial = await inspect(),
    [red, folder, empty] = initial.layers,
    [blue] = folder.children;
  const display = await edit({ op: 'patch_state', active_comp_id: '7', overrides: { [blue.id]: { opacity: 0.7 } } });
  const fromNative = await edit({ op: 'save_comp', name: 'no-blue with opacity' });
  expect(fromNative.state.userComps[0].layerOverrides[blue.id]).toEqual({ visible: false, opacity: 0.7 });
  expect(fromNative.state.overrides).toEqual({});
  const detached = await edit({ op: 'delete_comp', comp_id: fromNative.active_comp_id });
  expect(detached.state.overrides[blue.id]).toEqual({ ...display.state.overrides[blue.id], visible: false });
  await edit({ op: 'reset' });
  await edit({
    op: 'patch_state',
    overrides: { [red.id]: { opacity: 0.8 }, [blue.id]: { opacity: 0.5 } },
    radio_groups: { [folder.id]: true },
  });
  const saved = await edit({
    op: 'patch_state',
    overrides: { [red.id]: null, [blue.id]: { fillOpacity: 0.75, visible: false } },
    radio_groups: { [empty.id]: false },
  });
  expect(saved.state.overrides).toEqual({ [blue.id]: { opacity: 0.5, fillOpacity: 0.75, visible: false } });
  expect(saved.state.radioGroups).toEqual({ [folder.id]: true, [empty.id]: false });
  const comp = await edit({ op: 'save_comp', name: 'draft' }),
    compId = comp.active_comp_id;
  expect(compId).toMatch(/^comp_/);
  const renamed = await edit({ op: 'save_comp', comp_id: compId, name: 'sky' });
  expect(renamed.state.userComps).toEqual([
    { id: compId, name: 'sky', source: 'sakkan-user', layerOverrides: saved.state.overrides },
  ]);
  expect((await edit({ op: 'materialize' })).items[0].owner).toBe(`agent:${agent.id}`);
  const tiled = await edit({ op: 'materialize', mode: 'tile-comps', comp_ids: ['7', compId] });
  expect(tiled.items).toHaveLength(2);
  expect(tiled.items.map((i: Item) => i.data_json.name)).toEqual(['art.psd · no blue', 'art.psd · sky']);
  const deleted = await edit({ op: 'delete_comp', comp_id: compId });
  expect(deleted).toMatchObject({ active_comp_id: null, state: { userComps: [] } });
  await call('edit_psd', { ...target, action: { op: 'delete_comp', comp_id: '7' } }, true);
  await edit({
    op: 'patch_state',
    active_comp_id: null,
    use_original_composite: false,
    replace_overrides: true,
    user_comps: [],
  });
  expect((await edit({ op: 'ungroup', layer_id: folder.id })).layer_count).toBe(3);
  const grouped = await edit({ op: 'group', layer_ids: [red.id, blue.id], radio: true, name: 'expressions' });
  expect(grouped).toMatchObject({ layer_count: 4, manifest_modified: true });
  const g = (await inspect()).layers[0];
  expect(g).toMatchObject({
    name: 'expressions',
    is_radio_group: true,
    kind: 'group',
    children: [{ effective_visible: false }, { effective_visible: true }],
  });
  await edit({ op: 'patch_state', overrides: { [red.id]: { visible: true } } });
  expect((await inspect()).layers[0].children.map((c: { effective_visible: boolean }) => c.effective_visible)).toEqual([
    true,
    false,
  ]);
  await edit({ op: 'rename', layer_id: g.id, name: 'two faces' });
  await edit({ op: 'clip', layer_id: blue.id, clipping: true });
  expect((await inspect()).layers[0]).toMatchObject({
    name: 'two faces',
    children: [{ id: red.id }, { id: blue.id, effective_clipping: true }],
  });
  await edit({ op: 'ungroup', layer_id: g.id });
  await edit({ op: 'patch_state', replace_overrides: true });
  for (const action of [
    { op: 'merge', mode: 'merge-down' },
    { op: 'merge', mode: 'merge-selected', layer_ids: [blue.id] },
  ])
    await call('edit_psd', { ...target, action }, true);
  expect((await edit({ op: 'merge', mode: 'merge-down', layer_id: blue.id })).layer_count).toBe(2);
  expect((await edit({ op: 'merge', mode: 'merge-visible' })).layer_count).toBe(1);
  expect(
    firstText(await call('list_canvas'))
      .split('\n')
      .find((line) => line.startsWith(target.item_id)),
  ).toContain('layers=1');
  expect(await edit({ op: 'reset' })).toMatchObject({ manifest_modified: false, layer_count: 4 });
  expect(await inspect()).toEqual(initial);
});

test('a queued materialization rejects a stale snapshot before placing an image; original posters need no render slot', async ({
  f,
}) => {
  const { call, id } = await setup(f),
    { target, edit, view } = await placePsd(f, call);
  const h = f.works.get(id),
    pending = h.pending;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const slot = psdJob(() => gate);
  const queued = call('edit_psd', { ...target, action: { op: 'materialize' } }, true);
  try {
    await vi.waitFor(() => expect(h.pending).toBe(pending + 1), { timeout: 5000 });
    await colorNear(imageBytes(await view()), [0, 255, 0]);
    await edit({ op: 'patch_state', use_original_composite: false });
  } finally {
    release();
    await slot;
  }
  expect(firstText(await queued)).toContain('PSD 已更新');
  expect(h.pending).toBe(pending);
  expect((await f.success('getWork', { id })).items).toHaveLength(1);
});

test('propagates MCP cancellation at the render slot and after staging without publishing any items or PSD assets', async ({
  f,
}) => {
  const { call, id, agent } = await setup(f),
    { item, version, target, edit } = await placePsd(f, call),
    top = await tile(call, 'blue', 'top');
  await f.success('patchAgent', { id, agent_id: agent.id }, { permission: 'full' });
  await edit({ op: 'rename', layer_id: 'layer_1', name: 'keep' });
  const h = f.works.get(id),
    server = new McpServer({ name: 'cancel', version: '1' }),
    client = new Client({ name: 'test', version: '1' });
  let abort = new AbortController();
  const tool = toolsFor(server, agent.id, 'test', () => abort.signal);
  psdTools(tool, h);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await tool.connect(b);
  await client.connect(a);
  const stopped = async (name: string, args: Record<string, unknown>) => {
    const r = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    expect(r.isError).toBe(true);
    expect(firstText(r)).toContain('cancel after render');
  };
  function stop() {
    abort.abort(Error('cancel after render'));
  }
  const inventory = () => ({
    history: h.db.prepare('SELECT id FROM history').all(),
    items: h.db.prepare('SELECT id,archived_at FROM items').all(),
    files: h.db.prepare('SELECT sha FROM files ORDER BY sha').all(),
    doc: h.db.prepare('SELECT * FROM psd_documents WHERE version_id=?').get(version.id),
    assets: readdirSync(join(h.dir, 'psd', version.id)).sort(),
    temps: readdirSync(h.dir).filter(
      (n) => n.startsWith('.stack-') || n.startsWith('.materialize-') || n.startsWith('pagetmp'),
    ),
  });
  const before = inventory(),
    png = compositor.composePng,
    write = assets.writeLayerAssets,
    page = pages.stagePage;
  try {
    let release!: () => void;
    const gate = psdJob(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const reset = stopped('edit_psd', { ...target, action: { op: 'reset' } });
    try {
      await vi.waitFor(() => expect(h.pending).toBeGreaterThan(0));
      stop();
    } finally {
      release();
      await gate;
    }
    await reset;
    abort = new AbortController();
    vi.spyOn(assets, 'writeLayerAssets').mockImplementationOnce(async (...args) => {
      const v = await write(...args);
      stop();
      return v;
    });
    await stopped('edit_psd', { ...target, action: { op: 'merge', mode: 'merge-visible' } });
    abort = new AbortController();
    vi.spyOn(compositor, 'composePng').mockImplementationOnce(async (...args) => {
      const v = await png(...args);
      stop();
      return v;
    });
    await stopped('edit_psd', { ...target, action: { op: 'materialize' } });
    abort = new AbortController();
    vi.spyOn(compositor, 'composePng').mockImplementationOnce(async (...args) => {
      const v = await png(...args);
      stop();
      return v;
    });
    await stopped('stack_canvas_images', { item_ids: [item.id, top.item.id], mode: 'flatten', replace: true });
    abort = new AbortController();
    vi.spyOn(pages, 'stagePage').mockImplementationOnce(async (...args) => {
      const v = await page(...args);
      stop();
      return v;
    });
    await stopped('create_compare_card', { left_item_id: item.id, right_item_id: top.item.id });
    expect(inventory()).toEqual(before);
  } finally {
    vi.restoreAllMocks();
    await client.close();
  }
});
test('SDK enforces permission, operating and lock protections; full replacement and undo cover all sources and descendants', async ({
  f,
}) => {
  const { call, id, agent } = await setup(f);
  const { item, target } = await placePsd(f, call);
  const other = (await tile(call, 'blue', 'blue')).item;
  const item_ids = [item.id, other.id],
    stack = { item_ids, replace: true };
  const edit = { ...target, action: { op: 'reset' } };
  const permit = (permission: string) => f.success('patchAgent', { id, agent_id: agent.id }, { permission });
  const lock = async (item_id: string, locked: boolean) => {
    const i = json(await call('get_item', { item_id })).item;
    return f.success('patchItem', { id, item_id }, { rev: i.rev, locked });
  };
  await permit('view');
  expect(json(await call('inspect_psd', target)).layers).toHaveLength(3);
  await colorNear(imageBytes(await call('view_image', target)), [0, 255, 0]);
  const denied: [string, Record<string, unknown>][] = [
    ['edit_psd', edit],
    ['stack_canvas_images', { item_ids }],
    ['create_compare_card', { left_item_id: item.id, right_item_id: other.id }],
    ['update_item', { ...target, clipping: true }],
  ];
  for (const [name, args] of denied) expect(firstText(await call(name, args, true))).toContain('只能看');
  await permit('edit');
  expect(firstText(await call('stack_canvas_images', stack, true))).toContain('不能封存');
  await permit('full');
  await lock(item.id, true);
  for (const action of [
    { op: 'reset' },
    { op: 'materialize' },
    { op: 'patch_state', use_original_composite: false },
    { op: 'merge', mode: 'merge-visible' },
  ])
    expect(firstText(await call('edit_psd', { ...target, action }, true))).toContain('鎖定');
  expect(firstText(await call('stack_canvas_images', stack, true))).toContain('鎖定');
  await lock(item.id, false);
  const stroke = await f.success(
    'createItem',
    { id },
    {
      kind: 'stroke',
      parent_id: other.id,
      locked: true,
      data_json: { tool: 'pen', color: '#000', width: 1, points: [0.5, 0.5] },
    },
  );
  expect(firstText(await call('stack_canvas_images', stack, true))).toContain('鎖定');
  await lock(stroke.id, false);
  const snapshot = async () => (await f.success('getWork', { id })).items.map((i) => [i.id, i.z, i.parent_id]).sort();
  const before = await snapshot();
  const historyBefore = await f.success('listHistory', { id });
  const replaced = json(await call('stack_canvas_images', { ...stack, author: 'layout' }));
  expect(replaced.archived_ids).toEqual(item_ids);
  expect(replaced.item.owner).toBe(`subagent:${agent.id}:layout`);
  expect(await snapshot()).toEqual([[replaced.item.id, item.z, null]]);
  const [step, ...earlier] = await f.success('listHistory', { id });
  expect(earlier).toEqual(historyBefore);
  expect(step).toMatchObject({
    actor: `subagent:${agent.id}:layout`,
    item_ids: expect.arrayContaining([...item_ids, stroke.id, replaced.item.id]),
  });
  // The user's shortcut only undoes user steps; the history panel reverts the agent step by ID.
  await f.success('revert', { id, history_id: step.id });
  expect(await snapshot()).toEqual(before);
  await f.success('putPresence', { id }, { item_ids: [item.id] });
  expect(firstText(await call('edit_psd', edit, true))).toContain('正在操作');
  expect(firstText(await call('stack_canvas_images', stack, true))).toContain('正在操作');
});

test('SDK overlap settings merge atomically, flatten to expected pixels, and pack native PSD folder, clip, radio and comps', async ({
  f,
}) => {
  const { call, id } = await setup(f),
    base = await tile(call, '#ff8040', 'base'),
    top = await tile(call, '#0080ff', 'top');
  const bottom = base.item.id,
    upper = top.item.id,
    item_ids = [upper, bottom];
  const group = { id: 'faces', name: 'Faces', radio: true, hidden: false, opacity: 1, blend_mode: 'pass through' };
  const comp = {
    id: 'alternate',
    name: 'Alternate',
    overrides: {
      [upper]: {
        opacity: 0.25,
        blend_mode: 'screen',
        clipping: false,
        group_opacity: 0.6,
        group_blend_mode: 'overlay',
      },
      [bottom]: { hidden: false },
    },
  };
  const update = async (item_id: string, patch: Record<string, unknown>) =>
    json(await call('update_item', { item_id, ...patch }));
  await update(bottom, { layer_group: group, layer_comps: [comp] });
  const cleared = await update(bottom, { title: '底圖', layer_group: null, layer_comps: null });
  expect(cleared.data_json).toEqual({ name: '底圖' });
  await update(bottom, { layer_group: group, layer_comps: [comp] });
  expect(
    (await update(upper, { layer_group: group, blend_mode: 'multiply', opacity: 0.5, clipping: true })).data_json,
  ).toMatchObject({ name: 'top', layer_group: group, blend_mode: 'multiply', opacity: 0.5, clipping: true });
  const note = json(await call('add_note', { text: 'no layer styles' })).note;
  expect(
    firstText(await call('update_item', { item_id: note.id, title: 'do not apply', opacity: 0.1 }, true)),
  ).toContain('只有圖片');
  expect(json(await call('get_item', { item_id: note.id })).item.data_json).toEqual(note.data_json);
  for (const fields of [
    { blend_mode: 'unknown' },
    { opacity: -1 },
    { clipping: 1 },
    { layer_group: { ...group, extra: true } },
    { layer_comps: [{ ...comp, overrides: { [upper]: { group_opacity: 2 } } }] },
  ])
    await call('update_item', { item_id: upper, ...fields }, true);
  await call('stack_canvas_images', { item_ids: [upper, upper] }, true);
  const flat = json(await call('stack_canvas_images', { item_ids }));
  expect(flat).toMatchObject({ version: { mime: 'image/png' }, archived_ids: [] });
  const pixels = (await f.call('getBlob', { id, sha: flat.version.blob_sha })).rawPayload;
  // Multiply [255,128,64] by [0,128,255] and interpolate at 50%.
  expect(await rgb(pixels)).toEqual([128, 96, 64]);
  const packed = json(await call('stack_canvas_images', { item_ids, mode: 'psd', bounds: 'union' }));
  const p = json(await call('inspect_psd', { item_id: packed.item.id }));
  const [folder] = p.layers,
    [b, u] = folder.children;
  expect(folder).toMatchObject({
    kind: 'group',
    name: 'Faces',
    is_radio_group: true,
    children: [{ name: '底圖' }, { name: 'top', blend_mode: 'multiply', effective_clipping: true }],
  });
  expect(u.opacity).toBeCloseTo(0.5, 2);
  expect(p.state.radioGroups).toEqual({ [folder.id]: true });
  expect(p.layer_comps[0].layerOverrides[b.id]).toEqual({ visible: true });
  expect(p.layer_comps).toMatchObject([
    {
      id: 'alternate',
      source: 'psd-native',
      layerOverrides: {
        [b.id]: { visible: true },
        [u.id]: { opacity: 0.25, blendMode: 'screen', clipping: false },
        [folder.id]: { opacity: 0.6, blendMode: 'overlay' },
      },
    },
  ]);
});

test('SDK comparison cards resolve current versions or explicit versions of one item and return a real split poster', async ({
  f,
}) => {
  const { call, id, agent } = await setup(f),
    a = await tile(call, 'red', 'warm'),
    b = await tile(call, 'blue', 'cool');
  const create = async (left_item_id: string, right_item_id: string, options: Record<string, unknown> = {}) =>
    json(await call('create_compare_card', { left_item_id, right_item_id, ...options }));
  const one = await create(a.item.id, b.item.id);
  const next = json(await call('add_version', { item_id: a.item.id, media: await media('blue') }));
  const two = await create(a.item.id, a.item.id, {
    left_version_id: a.version.id,
    right_version_id: next.version.id,
    anchor_item_id: b.item.id,
  });
  expect(two.item.data_json.name).toContain('warm · v1 vs warm · v2');
  for (const { item, version } of [one, two]) {
    expect(item).toMatchObject({ kind: 'html', owner: `agent:${agent.id}` });
    expect(version).toMatchObject({ mime: 'text/html', poster_sha: expect.any(String) });
    const poster = (await f.call('getBlob', { id, sha: version.poster_sha })).rawPayload;
    const { format, width } = await sharp(poster).metadata();
    expect(format).toBe('png');
    expect(await rgb(poster, width / 4)).toEqual([255, 0, 0]);
    expect(await rgb(poster, width / 2)).toEqual([242, 245, 252]);
    expect(await rgb(poster, (width * 3) / 4)).toEqual([0, 0, 255]);
    const preview = imageBytes(await call('view_image', { item_id: item.id, max_size: 128 }));
    await colorNear(preview, [255, 0, 0], 32);
    await colorNear(preview, [0, 0, 255], 96);
  }
  const note = json(await call('add_note', { text: 'no versions' })).note;
  expect(
    firstText(await call('create_compare_card', { left_item_id: note.id, right_item_id: b.item.id }, true)),
  ).toContain('缺少目前版本');
});
