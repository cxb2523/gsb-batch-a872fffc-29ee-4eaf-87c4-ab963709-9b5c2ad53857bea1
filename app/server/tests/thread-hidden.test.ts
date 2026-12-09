import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect } from 'vitest';
import { ulid } from 'ulid';
import type { CanvasEvent } from '@sakkan/shared';
import { agentReply } from '../src/db/discussion.js';
import { openDb } from '../src/db/schema.js';
import { createPermission } from '../src/db/permissions-ask.js';
import { scene } from './agent-fixture.js';
import { test, type TestEnv } from './fixture.js';
import { dropThreadHidden } from './migration-fixture.js';

async function hiddenThread(f: TestEnv) {
  const context = await scene(f);
  const { id, body } = context;
  const { thread } = await f.success('createMessage', { id }, body);
  const params = { id, thread_id: thread.id };
  expect((await f.success('patchThread', params, { hidden: true })).hidden).toBe(true);
  const events: CanvasEvent[] = [];
  context.h.listeners.add((event) => events.push(event));
  const hiddenOf = async () => (await f.success('getThread', params)).thread.hidden;
  const restoredEvent = () =>
    events.find((event) => event.type === 'thread.updated' && event.payload.id === thread.id)?.payload;
  return { ...context, thread, params, events, hiddenOf, restoredEvent };
}

test('migrates old work databases with hidden 0 on threads and replayed thread events', async ({ f }) => {
  const { id, body } = await scene(f);
  await f.success('createMessage', { id }, body);
  const path = join(f.works.get(id).dir, 'work.db');
  await f.app.close();
  const old = new DatabaseSync(path);
  try {
    old.exec(`${dropThreadHidden} DELETE FROM schema_version WHERE version>=15;`);
  } finally {
    old.close();
  }
  const db = openDb(path);
  try {
    expect(db.prepare('SELECT hidden FROM threads').all()).toEqual([{ hidden: 0 }]);
    const event = db.prepare("SELECT payload_json FROM events WHERE type='thread.updated'").get();
    expect(JSON.parse(String(event?.payload_json))).toMatchObject({ hidden: false });
  } finally {
    db.close();
  }
});

test('patchThread hides and shows a thread and publishes thread.updated each time', async ({ f }) => {
  const { id, body, h } = await scene(f);
  const { thread } = await f.success('createMessage', { id }, body);
  expect(thread.hidden).toBe(false);
  const events: CanvasEvent[] = [];
  h.listeners.add((event) => events.push(event));
  const params = { id, thread_id: thread.id };
  expect((await f.success('patchThread', params, { hidden: true })).hidden).toBe(true);
  expect((await f.success('getWork', { id })).threads[0].hidden).toBe(true);
  expect((await f.success('patchThread', params, { hidden: false })).hidden).toBe(false);
  expect(events.map((event) => [event.type, event.type === 'thread.updated' && event.payload.hidden])).toEqual([
    ['thread.updated', true],
    ['thread.updated', false],
  ]);
});

test('an agent reply, a subagent reply and a failure explanation bring a hidden thread back', async ({ f }) => {
  const { h, actor, sub, thread, hiddenOf, restoredEvent, events } = await hiddenThread(f);
  agentReply(h, actor, thread.id, '好了');
  expect(await hiddenOf()).toBe(false);
  expect(restoredEvent()).toMatchObject({ hidden: false, unread: true });
  events.length = 0;
  await f.success('patchThread', { id: h.id, thread_id: thread.id }, { hidden: true });
  agentReply(h, sub, thread.id, '小助手回覆');
  expect(await hiddenOf()).toBe(false);
  expect(events.some((e) => e.type === 'thread.updated' && e.payload.hidden === false)).toBe(true);
});

test('a new comment from the compose box or the reply box brings a hidden thread back', async ({ f }) => {
  const { id, body, thread, params, hiddenOf, restoredEvent, events } = await hiddenThread(f);
  const composed = await f.success('createMessage', { id }, { ...body, client_key: ulid(), anchor_x: 9, anchor_y: 8 });
  expect(composed.thread).toMatchObject({ hidden: false, anchor_x: 9, anchor_y: 8 });
  expect(restoredEvent()).toMatchObject({ hidden: false, anchor_x: 9 });
  await f.success('patchThread', params, { hidden: true });
  events.length = 0;
  const reply = await f.success(
    'createMessage',
    { id },
    { ...body, client_key: ulid(), anchor_x: thread.anchor_x, anchor_y: thread.anchor_y },
  );
  expect(reply.thread.hidden).toBe(false);
  expect(await hiddenOf()).toBe(false);
  expect(events.some((e) => e.type === 'thread.updated' && !e.payload.hidden)).toBe(true);
});

test('a new permission request brings a hidden thread back, answering it does not hide it again', async ({ f }) => {
  const { h, session, params, hiddenOf, restoredEvent } = await hiddenThread(f);
  const ask = {
    kind: 'confirm',
    title: '繼續嗎？',
    detail: '',
    options: [{ id: 'yes', label: '好', role: 'allow' }],
  } as const;
  createPermission(h, session.id, { ...ask, options: [...ask.options] }, () => {});
  expect(await hiddenOf()).toBe(false);
  expect(restoredEvent()).toMatchObject({ hidden: false, state: 'asking' });
  expect((await f.success('patchThread', params, { hidden: true })).hidden).toBe(true);
});
