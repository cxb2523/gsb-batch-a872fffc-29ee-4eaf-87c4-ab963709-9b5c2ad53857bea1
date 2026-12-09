import { expect } from 'vitest';
import { ulid } from 'ulid';
import type { RequestOf } from '@sakkan/shared';
import { test } from './fixture.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';
import { connect, json } from './mcp-fixture.js';
import { getItem } from '../src/db/records.js';
import { latest, replay } from '../src/db/events.js';
import { turnInput } from '../src/agents/input.js';

test('group feedback validates direct or nested membership, preserves canonical name and reaches turnInput and MCP', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const { item, version } = await uploadImage(f, id, '畫稿');
  const plain = await f.success('createItem', { id }, { kind: 'note' });
  const outside = await f.success('createGroup', { id }, { item_ids: [plain.id] });
  const inner = await f.success('createGroup', { id }, { item_ids: [item.id], title: '內組' });
  const outer = await f.success('createGroup', { id }, { item_ids: [inner.id], title: '大組' });
  await f.success('patchItem', { id, item_id: outer.id }, { rev: outer.rev, title: '送出時的名稱' });
  const selection: RequestOf<'createMessage'>['body']['selections'][number] = {
    kind: 'element',
    item_id: item.id,
    images: [{ item_id: item.id, version_id: version.id }],
    screenshot: await screenshot(),
    world_rect_json: { x: item.x, y: item.y, w: item.w, h: item.h },
  };
  const selected = (groupId: string) => ({
    ...selection,
    context: { frame: 0, group: { id: groupId, name: '用戶傳來的錯誤名稱' } },
  });
  const h = f.works.get(id);
  const seq = latest(h);
  for (const groupId of [item.id, outside.id, ulid()]) {
    const invalid = await f.call('createMessage', { id }, { ...body, selections: [selected(groupId)] });
    expect(invalid.statusCode).toBe(400);
  }
  expect(latest(h)).toBe(seq);
  const { thread, message, selections } = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [selected(outer.id), selected(inner.id), selection],
    },
  );
  expect(selections.map((s) => s.context_json)).toEqual([
    { frame: 0, group: { id: outer.id, name: '送出時的名稱' } },
    { frame: 0, group: { id: inner.id, name: '內組' } },
    null,
  ]);
  const currentGroup = getItem(h.db, id, outer.id);
  await f.success('patchItem', { id, item_id: outer.id }, { rev: currentGroup.rev, title: '後來改名' });
  const turn = await turnInput(h, thread.id, message.id);
  expect(turn.images).toHaveLength(3);
  const meta = JSON.parse(turn.text.split('\n\n')[0]!);
  expect(meta.selections.map((s: { group?: string }) => s.group)).toEqual(['送出時的名稱', '內組', undefined]);
  const { call } = await connect(f, id, agent.id);
  const feedback = await call('get_feedback');
  const texts = feedback.content.filter((c) => c.type === 'text').map((c) => JSON.parse(c.text));
  expect(texts.filter((entry) => entry.selection_id).map((entry) => entry.group)).toEqual([
    '送出時的名稱',
    '內組',
    undefined,
  ]);
});

test('MCP update_item, arrange and archive_item recompute group frames and preserve permission rules', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const h = f.works.get(id);
  const a = await f.success('createItem', { id }, { kind: 'note', x: 30, y: 10, w: 30, h: 20 });
  const b = await f.success('createItem', { id }, { kind: 'note', x: 90, y: 60, w: 50, h: 40 });
  const { call } = await connect(f, id, agent.id);
  const group = json(await call('group_items', { item_ids: [a.id, b.id] }));
  const read = () => getItem(h.db, id, group.id);
  const seq = latest(h);
  await call('update_item', { item_id: a.id, x: 10, y: 20, w: 40, h: 30, rotation: 90 });
  expect(read()).toMatchObject({ x: -44, y: -4, w: 208, h: 128 });
  expect(replay(h, seq).map((event) => event.type)).toEqual(['item.updated', 'item.updated', 'history.updated']);
  await call('arrange', {
    moves: [
      { item_id: a.id, x: 0, y: 0 },
      { item_id: b.id, x: 60, y: -10, w: 20, h: 10 },
    ],
  });
  expect(read()).toMatchObject({ x: -54, y: -34, w: 158, h: 98 });
  await call('archive_item', { item_id: b.id }, true);
  await f.success('patchAgent', { id, agent_id: agent.id }, { permission: 'full' });
  await call('archive_item', { item_id: b.id });
  expect(read()).toMatchObject({ x: -54, y: -24, w: 78, h: 88 });
  await call('archive_item', { item_id: a.id });
  expect(read().archived_at).not.toBeNull();
  const history_id = (await f.success('listHistory', { id }))[0].id;
  await f.success('revert', { id, history_id });
  expect(read().archived_at).toBeNull();
  await f.success('reapply', { id, history_id });
  expect(read().archived_at).not.toBeNull();
});
