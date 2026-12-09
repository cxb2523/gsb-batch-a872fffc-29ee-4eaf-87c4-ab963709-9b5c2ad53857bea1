import { Readable } from 'node:stream';
import { join, isAbsolute } from 'node:path';
import { writeFile, readFile } from 'node:fs/promises';
import { ulid } from 'ulid';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import * as remote from '../src/blobs/download.js';
import { type Item, type Version } from '@sakkan/shared';
import { test } from './fixture.js';
import { conversation, png } from './discussion-fixture.js';
import { connect, json, firstText, imageBytes } from './mcp-fixture.js';

test('SDK discovers all 23 tools; only bearer auth is accepted and unknown targets return 404', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const { client, url, post } = await connect(f, id, agent.id);
  expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
    'add_layer',
    'add_note',
    'add_version',
    'archive_item',
    'arrange',
    'create_compare_card',
    'duplicate_item',
    'edit_psd',
    'get_feedback',
    'get_item',
    'group_items',
    'inspect_psd',
    'list_canvas',
    'place_item',
    'reply',
    'resolve',
    'sakkan_info',
    'set_layer',
    'set_status',
    'stack_canvas_images',
    'ungroup',
    'update_item',
    'view_image',
  ]);
  expect((await post(url, {})).status).toBe(401);
  expect((await post(url, { cookie: `sakkan=${f.cookie}` })).status).toBe(401);
  expect((await post(url, { authorization: `Bearer ${f.cookie}` })).status).toBe(401);
  expect((await post(url, { authorization: `Bearer ${f.agentToken}` })).status).toBe(401);
  expect((await post(url.replace(id, ulid()))).status).toBe(401);
  expect((await post(url.replace(agent.id, ulid()))).status).toBe(401);
  const missingWork = ulid(),
    missingAgent = ulid();
  expect(
    (await post(url.replace(id, missingWork), { authorization: `Bearer ${f.mcpToken(missingWork, agent.id)}` })).status,
  ).toBe(404);
  expect(
    (await post(url.replace(agent.id, missingAgent), { authorization: `Bearer ${f.mcpToken(id, missingAgent)}` }))
      .status,
  ).toBe(404);
});

test('SDK places paths and base64, lists six images and two layers, and reads cropped user ink', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  const bytes = await png(80, 40, '#ffffff');
  const path = join(f.dir, 'image.png');
  await writeFile(path, bytes);
  const images: { item: Item; version: Version }[] = [];
  for (let i = 0; i < 6; i++) {
    const url = 'https://example.org/sun.png';
    if (i === 2)
      vi.spyOn(remote, 'download').mockResolvedValueOnce({
        stream: Readable.from([bytes]),
        name: 'sun.png',
        mime: 'image/png',
      });
    const image = i === 0 ? { path } : i === 2 ? { url } : { base64: bytes.toString('base64'), mime: 'image/png' };
    images.push(
      json(
        await call('place_item', {
          media: image,
          x: (i % 3) * 96,
          y: Math.floor(i / 3) * 64,
          title: ['曙光', '正午', '林間', '暮色', '夜景', '月光'][i],
        }),
      ),
    );
  }
  vi.restoreAllMocks();
  expect(images[2].version.gen_meta_json).toMatchObject({ source_url: 'https://example.org/sun.png' });
  const { item, version } = images[0];
  const second = images[1].item.id;
  const group = json(await call('group_items', { item_ids: [item.id, second], title: '日景' }));
  expect(group.kind).toBe('group');
  for (const name of ['天空', '雲']) await call('add_layer', { item_id: item.id, image: { path }, name });
  await f.success(
    'createItem',
    { id },
    {
      kind: 'stroke',
      parent_id: item.id,
      data_json: { tool: 'pen', color: '#000000', width: 8, points: [0.25, 0.5, 0.75, 0.5] },
    },
  );
  const list = firstText(await call('list_canvas'));
  expect(list.split('\n')).toHaveLength(7);
  expect(list).toContain(`group=${group.id} layers=2 marks=1 flags=new feedback=0`);
  expect(list).not.toContain('stroke');
  const detail = json(await call('get_item', { item_id: item.id }));
  expect(detail).toMatchObject({
    item: { parent_id: group.id },
    annotation_count: 1,
    versions: [{ id: version.id, created_by: `agent:${agent.id}` }],
    layers: [{ name: '天空' }, { name: '雲' }],
    children: [{ kind: 'stroke' }],
  });
  const opts = { item_id: item.id, version: 1, max_size: 20, region: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } };
  const clean = await call('view_image', opts);
  expect(isAbsolute(json(clean).path)).toBe(true);
  expect(await readFile(json(clean).path)).toEqual(bytes);
  const marked = imageBytes(await call('view_image', { ...opts, annotations: true }));
  expect(await sharp(marked).metadata()).toMatchObject({ width: 20, height: 10 });
  const pixel = async (b: Buffer) =>
    (await sharp(b).extract({ left: 10, top: 5, width: 1, height: 1 }).raw().toBuffer())[0];
  expect(await pixel(imageBytes(clean))).toBeGreaterThan(240);
  expect(await pixel(marked)).toBeLessThan(25);
  await call('view_image', { ...opts, version: images[1].version.id }, true);
  await call('view_image', { ...opts, region: { x: 0.7, y: 0.5, w: 0.5, h: 0.5 } }, true);
});

test('SDK edits layout, notes, duplication and archive through shared canvas services', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  const note = json(await call('add_note', { text: 'Move these together', author: 'layout' })).note;
  const copy = json(await call('duplicate_item', { item_id: note.id, x: 120, y: 30 }));
  expect(copy).toMatchObject({ x: 120, y: 30, kind: 'note' });
  await call('update_item', { item_id: copy.id, title: 'Copy', rotation: 8 });
  await call('arrange', {
    moves: [
      { item_id: note.id, x: -20, y: 0 },
      { item_id: copy.id, x: 160, y: 5 },
    ],
  });
  const group = json(await call('group_items', { item_ids: [note.id, copy.id], title: 'Notes' }));
  let snap = await f.success('getWork', { id });
  expect(snap.items.find((i) => i.id === note.id)).toMatchObject({
    x: -20,
    parent_id: group.id,
    owner: `subagent:${agent.id}:layout`,
  });
  expect(snap.items.find((i) => i.id === copy.id)).toMatchObject({
    x: 160,
    y: 5,
    rotation: 8,
    data_json: { name: 'Copy' },
  });
  await call('ungroup', { group_id: group.id });
  const before = (await f.success('getWork', { id })).items.find((i) => i.id === copy.id)!;
  await call('set_layer', { item_id: copy.id, order: 'back', hidden: true });
  snap = await f.success('getWork', { id });
  const moved = snap.items.find((i) => i.id === copy.id)!;
  expect(moved).toMatchObject({ hidden: true, parent_id: null });
  expect(moved.z).not.toBe(before.z);
  expect(firstText(await call('archive_item', { item_id: copy.id }, true))).toBe('這個 agent 的權限不能封存物件');
  await f.success('patchAgent', { id, agent_id: agent.id }, { permission: 'full' });
  await call('archive_item', { item_id: copy.id });
  expect((await f.success('getWork', { id })).items.map((i) => i.id)).toEqual([note.id]);
});

test('SDK refuses unauthorized or invalid imports and writes a new version to a protected copy', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  const actor = { id, agent_id: agent.id };
  const image = { base64: (await png(60, 40, 'red')).toString('base64'), mime: 'image/png' };
  await f.success('patchAgent', actor, { permission: 'view' });
  expect(firstText(await call('place_item', { media: image }, true))).toBe('這個 agent 的權限是只能看');
  expect(f.works.get(id).db.prepare('SELECT count(*) n FROM files').get()?.n).toBe(0);
  await f.success('patchAgent', actor, { permission: 'edit' });
  const missing = { path: join(f.dir, 'unreadable.png') };
  expect(firstText(await call('place_item', { media: missing }, true))).toContain('無法讀取');
  await writeFile(missing.path, 'not image bytes');
  expect(firstText(await call('place_item', { media: missing }, true))).toContain('圖片');
  await call('place_item', { media: { ...image, ...missing } }, true);
  expect(firstText(await call('place_item', { media: { url: 'http://127.0.0.1/p.png' } }, true))).toContain('公開網路');
  const source = json(await call('place_item', { media: image, title: '立繪' }));
  const item_id = source.item.id;
  await f.success('putPresence', { id }, { item_ids: [item_id] });
  const next = json(
    await call('add_version', {
      item_id,
      media: image,
      author: 'ink',
      parent_version_id: source.version.id,
      source_tool: 'painter',
      gen_meta: { seed: 42 },
    }),
  );
  expect(next.copied_from).toBe(item_id);
  expect(next.reason).toContain('正在操作');
  expect(next.item.id).not.toBe(item_id);
  expect((await f.success('listVersions', { id, item_id: next.item.id }))[1]).toMatchObject({
    num: 2,
    created_by: `subagent:${agent.id}:ink`,
    source_tool: 'painter',
    gen_meta_json: { seed: 42 },
  });
  expect(await f.success('listVersions', { id, item_id })).toEqual([source.version]);
});
