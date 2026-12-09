import Fastify from 'fastify';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { test } from './fixture.js';
import { scene } from './agent-fixture.js';
import { png } from './discussion-fixture.js';
import { turnInput } from '../src/agents/input.js';
import { agentReply, claimedThread } from '../src/db/discussion.js';
import { claimMessages, resolveMessages } from '../src/db/feedback.js';
import { mcpRoute } from '../src/mcp/route.js';

test('051/063/140: queued prompts and both placement tools use the same message anchor after the bubble moves', async ({
  f,
}) => {
  const { id, body, agent, session, h, actor } = await scene(f);
  const item = await f.success('createItem', { id }, { kind: 'image', x: 10, y: 20, w: 80, h: 40 });
  const first = await f.success(
    'createMessage',
    { id },
    { ...body, anchor_item_id: item.id, anchor_x: 50, anchor_y: 30 },
  );
  claimMessages(h, actor, [first.message.id]);
  const next = await f.success('createMessage', { id }, { ...body, client_key: ulid(), anchor_x: 900, anchor_y: -500 });
  await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, x: 100, y: 200 });
  h.close();
  const prompt = async (message: string, managed: boolean) =>
    JSON.parse((await turnInput(h, first.thread.id, message, managed, managed)).text.split('\n\n')[0]);
  for (const managed of [true, false]) {
    expect(await prompt(first.message.id, managed)).toMatchObject({ position: { x: 140, y: 210 } });
    expect(await prompt(next.message.id, managed)).toMatchObject({ position: { x: 900, y: -500 } });
  }
  expect(claimedThread(h, agent.id, session.id)).toMatchObject({
    anchor_x: 50,
    anchor_y: 30,
    anchor_item_id: item.id,
    anchor_u: 0.5,
    anchor_v: 0.25,
  });

  // Exercise the production MCP route in memory without opening a port or starting an agent.
  const app = Fastify();
  mcpRoute(app, f.works);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const response = await app.inject({
      method: 'POST',
      url: `/mcp/works/${id}/agents/${agent.id}?session=${session.id}`,
      headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    expect(response.statusCode, response.body).toBe(200);
    const { result } = response.json();
    expect(result?.isError, response.body).not.toBe(true);
    return JSON.parse(result.content[0].text);
  };
  try {
    const text = '    indented Markdown\n';
    const note = (await tool('add_note', { text })).note;
    expect(note).toMatchObject({ x: 100 + 80 + 24, y: 200, data_json: { text } });
    const media = { base64: (await png(16, 8, 'blue')).toString('base64'), mime: 'image/png' };
    expect((await tool('place_item', { media, w: 25 })).item).toMatchObject({
      x: 100 + 80 + 24 + note.w + 24,
      y: 200,
    });
  } finally {
    await app.close();
  }
});

test('051/063: pre-migration messages still use the live thread binding', async ({ f }) => {
  const { id, body, agent, session, h, actor } = await scene(f);
  const { thread, message } = await f.success('createMessage', { id }, body);
  claimMessages(h, actor, [message.id]);
  const item = await f.success('createItem', { id }, { kind: 'image', x: 8, y: 20, w: 50, h: 60 });
  await f.success(
    'createMessage',
    { id },
    { ...body, client_key: ulid(), anchor_item_id: item.id, anchor_x: 8, anchor_y: 20 },
  );
  // Open the last schema that could have created these rows, with no per-message data.
  h.db.exec('DROP TABLE message_anchors; DELETE FROM schema_version WHERE version>=17');
  h.close();
  expect(claimedThread(h, agent.id, session.id)).toMatchObject({ anchor_item_id: item.id, anchor_x: 8, anchor_y: 20 });
  await f.success('patchItem', { id, item_id: item.id }, { rev: item.rev, x: 35, y: 45 });
  const input = await turnInput(h, thread.id, message.id);
  expect(JSON.parse(input.text.split('\n\n')[0]).position).toEqual({ x: 35, y: 45 });
});

test('159: card reply keeps the server anchor and snapshots it without reviving the stale tab binding', async ({
  f,
}) => {
  const { id, body, h } = await scene(f);
  const { thread } = await f.success('createMessage', { id }, body);
  const item = await f.success('createItem', { id }, { kind: 'image', x: 10, y: 20, w: 80, h: 40 });
  await f.success('createMessage', { id }, { ...body, client_key: ulid(), anchor_item_id: item.id });
  const live = await f.success(
    'patchThread',
    { id, thread_id: thread.id },
    { anchor_x: 30, anchor_y: -10, hidden: true },
  );
  const reply = await f.success('createMessage', { id }, { ...body, client_key: ulid(), keep_anchor: true });
  expect(reply.thread).toEqual({ ...live, updated_at: reply.message.created_at, hidden: false });
  await f.success('patchThread', { id, thread_id: thread.id }, { anchor_x: 900, anchor_y: 800 });
  expect(JSON.parse((await turnInput(h, thread.id, reply.message.id)).text.split('\n\n')[0]).position).toEqual({
    x: 30,
    y: -10,
  });
});

test('074/218: resolving without a reply emits the completed state; body survives storage and title stays a label', async ({
  f,
}) => {
  const { id, body, h, actor } = await scene(f);
  const text = '\n                    first line\n  second line  \n';
  const { thread, message } = await f.success('createMessage', { id }, { ...body, text });
  expect(message.text).toBe(text);
  expect((await f.success('getWork', { id })).sessions[0].title).toBe(text.trim().slice(0, 16));
  const changed = vi.fn();
  const unsubscribe = h.observe(changed);
  resolveMessages(h, actor, [message.id]);
  unsubscribe();
  const snapshot = (await f.success('getWork', { id })).threads[0];
  expect(snapshot).toMatchObject({
    state: 'resolved',
    working_since: null,
    last_message: { role: 'user', text },
    unread: false,
  });
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ type: 'thread.updated', payload: snapshot }));
  const reply = agentReply(h, actor, thread.id, text);
  h.close();
  const detail = await f.success('getThread', { id, thread_id: thread.id });
  expect(detail.messages.map(({ message: m }) => [m.id, m.text])).toEqual([
    [message.id, text],
    [reply.id, text],
  ]);
});

test('160: delayed, unqualified and duplicate read acknowledgments cannot clear a newer reply', async ({ f }) => {
  const { id, body, h, actor } = await scene(f);
  const { thread } = await f.success('createMessage', { id }, body);
  const params = { id, thread_id: thread.id };
  const first = agentReply(h, actor, thread.id, 'seen');
  const displayed = await f.success('getThread', params);
  expect(displayed.messages.at(-1)?.message.id).toBe(first.id);
  const latest = agentReply(h, actor, thread.id, 'unseen');
  const send = (seen_reply_id?: string) => f.success('patchThread', params, { unread: false, seen_reply_id });
  expect((await send(first.id)).unread).toBe(true);
  expect(
    await f.success('patchThread', params, { unread: false, seen_reply_id: first.id, anchor_x: 22 }),
  ).toMatchObject({ unread: true, anchor_x: 22 });
  expect((await send()).unread).toBe(true);
  expect((await f.success('listWorks'))[0].unread_count).toBe(1);
  const user = await f.success('createMessage', { id }, { ...body, client_key: ulid() });
  expect((await send(user.message.id)).unread).toBe(true);
  expect((await send(latest.id)).unread).toBe(false);
  expect((await f.success('listWorks'))[0].unread_count).toBe(0);
  agentReply(h, actor, thread.id, 'later');
  expect((await send(latest.id)).unread).toBe(true);
});
