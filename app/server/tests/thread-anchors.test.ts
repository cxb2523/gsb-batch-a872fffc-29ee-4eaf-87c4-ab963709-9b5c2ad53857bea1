import { expect } from 'vitest';
import { ulid } from 'ulid';
import type { CanvasEvent } from '@sakkan/shared';
import { test } from './fixture.js';
import { conversation, screenshot } from './discussion-fixture.js';
import { connect } from './mcp-fixture.js';
import { latest, replay } from '../src/db/events.js';
import { dropThreadAnchors } from './migration-fixture.js';

test('item anchors store relative coordinates; drag, MCP arrange, undo and redo publish the new world position', async ({
  f,
}) => {
  const { id, body, agent } = await conversation(f);
  const item = await f.success('createItem', { id }, { kind: 'image', x: 100, y: 20, w: 80, h: 40 });
  const params = { id, item_id: item.id };
  const region = { x: 120, y: 30, w: 20, h: 10 };
  const { thread } = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      anchor_item_id: item.id,
      anchor_x: 220,
      anchor_y: 10,
      selections: [
        { kind: 'area', item_id: item.id, images: [], world_rect_json: region, screenshot: await screenshot() },
      ],
    },
  );
  expect(thread).toMatchObject({ anchor_item_id: item.id, anchor_u: 1.5, anchor_v: -0.25 });
  const threadParams = { id, thread_id: thread.id };
  const events: CanvasEvent[] = [];
  const h = f.works.get(id);
  h.listeners.add((event) => events.push(event));
  const at = async (x: number, y: number) => {
    const moved = { id: thread.id, anchor_x: expect.closeTo(x), anchor_y: expect.closeTo(y) };
    expect(events.filter((event) => event.type === 'thread.updated')).toMatchObject([{ payload: moved }]);
    expect((await f.success('getThread', threadParams)).thread).toMatchObject(moved);
    events.length = 0;
  };
  await f.success('patchItem', params, { rev: item.rev, x: 140, y: 60, rotation: 90 });
  await at(150, 180);
  const { call } = await connect(f, id, agent.id);
  await call('arrange', { moves: [{ item_id: item.id, x: 220, y: -60, w: 100, h: 80 }] });
  await at(240, 90);
  const history_id = (await f.success('listHistory', { id }))[0].id;
  await f.success('revert', { id, history_id });
  await at(150, 180);
  await f.success('reapply', { id, history_id });
  await at(240, 90);
  const dragged = await f.success('patchThread', threadParams, { anchor_x: 180, anchor_y: -10 });
  expect(dragged).toMatchObject({
    anchor_item_id: item.id,
    anchor_u: expect.closeTo(0.5),
    anchor_v: expect.closeTo(0.5),
  });
  events.length = 0;
  await f.success('archiveItem', params);
  expect(events.filter((event) => event.type === 'thread.updated')).toEqual([]);
  const archived = await f.success('getThread', threadParams);
  expect(archived.thread).toMatchObject({ anchor_x: 180, anchor_y: -10, anchor_item_id: item.id });
  expect(archived.archived_items).toEqual([{ id: item.id, x: 220, y: -60, w: 100, h: 80, rotation: 90 }]);
  expect(archived.messages[0].selections[0].world_rect_json).toEqual(region);
  await f.success('restoreItem', params);
  const reply = await f.success('createMessage', { id }, { ...body, client_key: ulid() });
  expect(reply.thread).toMatchObject({ anchor_item_id: null, anchor_u: null, anchor_v: null, anchor_x: body.anchor_x });
});

test('legacy thread events replay with empty item anchors after migration', async ({ f }) => {
  const { id, body } = await conversation(f);
  await f.success('createMessage', { id }, body);
  const h = f.works.get(id);
  const seq = latest(h);
  h.db.exec(`${dropThreadAnchors} DELETE FROM schema_version WHERE version>=13;`);
  h.close();
  const empty = { anchor_item_id: null, anchor_u: null, anchor_v: null };
  expect((await f.success('getWork', { id })).threads[0]).toMatchObject(empty);
  expect(replay(f.works.get(id), seq - 2).find((event) => event.type === 'thread.updated')?.payload).toMatchObject(
    empty,
  );
});
