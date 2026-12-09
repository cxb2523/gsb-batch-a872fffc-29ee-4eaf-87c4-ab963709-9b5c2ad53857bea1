import { ulid } from 'ulid';
import { expect } from 'vitest';
import { test } from './fixture.js';
import { scene } from './agent-fixture.js';
import { png } from './discussion-fixture.js';
import { claimMessages, resolveMessages } from '../src/db/feedback.js';
import { connect, json } from './mcp-fixture.js';
import type { TestEnv } from './fixture.js';

async function media() {
  return { base64: (await png(80, 40, '#ffffff')).toString('base64'), mime: 'image/png' };
}
async function comment(f: TestEnv, work: Awaited<ReturnType<typeof scene>>, fields: Record<string, unknown> = {}) {
  const { message, thread } = await f.success('createMessage', { id: work.id }, { ...work.body, ...fields });
  return { message, thread, claim: () => claimMessages(work.h, work.actor, [message.id]) };
}
const place = (call: Awaited<ReturnType<typeof connect>>['call'], args: Record<string, unknown> = {}) =>
  media().then(async (image) => json(await call('place_item', { media: image, ...args })).item);

test('place_item and add_note use the comment position of the turn the session is processing', async ({ f }) => {
  const work = await scene(f);
  const { message, claim } = await comment(f, work);
  claim();
  const { call } = await connect(f, work.id, work.agent.id, work.session.id);
  expect(await place(call)).toMatchObject({ x: 40, y: -12, w: 80 });
  expect(await place(call, { w: 200 })).toMatchObject({ x: 40 + 80 + 24, y: -12, w: 200 });
  expect(json(await call('add_note', { text: 'hello' })).note).toMatchObject({
    x: 40 + 80 + 24 + 200 + 24,
    y: -12,
    w: 220,
  });
  resolveMessages(work.h, work.actor, [message.id]);
  expect((await place(call)).y).toBe(0);
});

test('an anchor bound to an item follows the current item position', async ({ f }) => {
  const work = await scene(f);
  const { call: plain } = await connect(f, work.id, work.agent.id);
  const target = await place(plain, { x: 100, y: 20 });
  const { claim } = await comment(f, work, {
    anchor_item_id: target.id,
    anchor_x: 220,
    anchor_y: 20,
  });
  claim();
  const { call } = await connect(f, work.id, work.agent.id, work.session.id);
  await call('update_item', { item_id: target.id, x: 500, y: 300 });
  expect(await place(call, { w: 50 })).toMatchObject({ x: 500 + 80 + 24, y: 300, w: 50 });
  expect(json(await call('add_note', { text: 'moved' })).note).toMatchObject({
    x: 500 + 80 + 24 + 50 + 24,
    y: 300,
    w: 220,
  });
});

test('place_item and add_note keep their old placement without a usable session or without both coordinates', async ({
  f,
}) => {
  const work = await scene(f);
  const other = await f.success('createAgent', { id: work.id }, { kind: 'codex', name: 'other' });
  const otherSession = await f.success('createSession', { id: work.id, agent_id: other.id });
  const idle = await f.success('createSession', { id: work.id, agent_id: work.agent.id });
  const { claim } = await comment(f, work);
  claim();
  await comment(f, work, { client_key: ulid(), session_id: idle.id });
  const target = await place((await connect(f, work.id, work.agent.id)).call, { x: 0, y: 0 });
  const blind = [
    await connect(f, work.id, work.agent.id),
    await connect(f, work.id, work.agent.id, otherSession.id),
    await connect(f, work.id, work.agent.id, idle.id),
    await connect(f, work.id, work.agent.id, ulid()),
    await connect(f, work.id, work.agent.id, `${work.session.id}&session=${otherSession.id}`),
  ];
  for (const { call } of blind) {
    const item = await place(call);
    expect(item.y).toBe(0);
    expect(item.x).toBeGreaterThanOrEqual(target.x + target.w);
    expect(json(await call('add_note', { text: 'plain' })).note.y).toBe(0);
  }
  const { call } = await connect(f, work.id, work.agent.id, work.session.id);
  const onlyX = await place(call, { x: 700 });
  expect(onlyX).toMatchObject({ x: 700, y: 0 });
  const onlyY = await place(call, { y: 900 });
  expect(onlyY.y).toBe(900);
  expect(onlyY.x).not.toBe(40 - 24 - onlyY.w);
  expect(json(await call('add_note', { text: 'x only', x: 5 })).note).toMatchObject({ x: 5, y: 0 });
  expect(json(await call('add_note', { text: 'y only', y: 7 })).note).toMatchObject({ x: 0, y: 7 });
  expect(json(await call('add_note', { text: 'pointing', item_id: target.id })).note.x).toBe(target.x + target.w + 16);
});

test('a claimed message left by a failed turn does not hide the current turn; the thread anchor is the newest comment', async ({
  f,
}) => {
  const work = await scene(f);
  const old = await comment(f, work);
  old.claim();
  const current = await comment(f, work, { client_key: ulid(), anchor_x: 300, anchor_y: 50 });
  expect(current.thread.id).toBe(old.thread.id);
  current.claim();
  const { call } = await connect(f, work.id, work.agent.id, work.session.id);
  expect(await place(call, { w: 100 })).toMatchObject({ x: 300, y: 50, w: 100 });
});
