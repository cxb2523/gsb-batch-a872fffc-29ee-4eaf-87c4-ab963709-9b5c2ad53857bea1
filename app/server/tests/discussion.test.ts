import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { rest, THUMB_SIZES, type CanvasEvent } from '@sakkan/shared';
import { test, host } from './fixture.js';
import { replay } from '../src/db/events.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';
import { filePath, fileRecord } from '../src/blobs/store.js';
import { agentReply } from '../src/db/discussion.js';
import { claimMessages } from '../src/db/feedback.js';
import { dropThreadAnchors } from './migration-fixture.js';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

test('replaying a client key reads only its message and selections from an existing conversation', async ({ f }) => {
  const { id, body } = await conversation(f);
  const request = {
    ...body,
    selections: [
      { kind: 'area', world_rect_json: { x: 0, y: 0, w: 8, h: 8 }, images: [], screenshot: await screenshot() },
    ],
  };
  const first = await f.success('createMessage', { id }, request);
  const other = await f.success('createMessage', { id }, { ...body, text: 'later', client_key: ulid() });
  const h = f.works.get(id);
  // If deduplication hydrates the unrelated row, its malformed legacy value fails validation.
  h.db.prepare("UPDATE messages SET text='' WHERE id=?").run(other.message.id);
  const duplicate = await f.success('createMessage', { id }, request);
  expect(duplicate.message).toEqual(first.message);
  expect(duplicate.selections).toEqual(first.selections);
  expect(h.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE thread_id=?').get(first.thread.id)?.n).toBe(2);
});

test('upload renders both thumbnail sizes with one asynchronous read of the original', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const uploaded = await uploadImage(f, id, 'shared-input.png');
  const h = f.works.get(id);
  const file = fileRecord(h, uploaded.version.blob_sha);
  const source = filePath(h, file);
  await f.thumbs.drain();
  expect(vi.mocked(readFile).mock.calls.filter(([path]) => path === source)).toHaveLength(1);
  for (const size of THUMB_SIZES)
    expect(readFileSync(join(f.env.thumbs, `${file.sha}_${size}.webp`)).length).toBeGreaterThan(0);
});

test('merges a session into one thread, moves its anchor and keeps the first title', async ({ f }) => {
  const { id, session, agent, body } = await conversation(f);
  const events: CanvasEvent[] = [];
  f.works.get(id).listeners.add((e) => events.push(e));
  const firstText = '一起來畫一張新的插畫設計，開始🌷今天的創作';
  const first = await f.success('createMessage', { id }, { ...body, text: firstText });
  expect(first.message).toMatchObject({ role: 'user', status: 'queued', author: null });
  expect(first.selections).toEqual([]);
  expect(events.map((e) => e.type)).toEqual(['session.updated', 'thread.updated', 'message.created']);
  const title = Array.from(firstText).slice(0, 16).join('');
  expect((await f.success('getWork', { id })).sessions[0].title).toBe(title);
  const second = await f.success('createMessage', { id }, { ...body, client_key: ulid(), anchor_x: 2, anchor_y: 6 });
  const anchor = { anchor_x: 2, anchor_y: 6 };
  expect(second.thread).toMatchObject({ id: first.thread.id, ...anchor });
  expect(events.at(-2)).toMatchObject({ type: 'thread.updated', payload: { id: first.thread.id, ...anchor } });
  const snap = await f.success('getWork', { id });
  expect(snap.threads).toEqual([
    {
      ...second.thread,
      last_user_message_at: second.message.created_at,
      agent_id: agent.id,
      state: 'waiting',
      working_since: null,
      last_message: { role: 'user', text: second.message.text, created_at: second.message.created_at },
    },
  ]);
  const handle = f.works.get(id);
  handle.db
    .prepare("UPDATE events SET payload_json=json_remove(payload_json,'$.last_message') WHERE type='thread.updated'")
    .run();
  expect(replay(handle, 0).filter((e) => e.type === 'snapshot.reset')).toHaveLength(2);
  expect(snap.sessions[0]).toMatchObject({ id: session.id, title });
  const params = { id, thread_id: first.thread.id };
  const changed = await f.success('patchThread', params, { anchor_x: 30, anchor_y: 80 });
  expect(changed).toMatchObject({ anchor_x: 30, anchor_y: 80 });
  const replyAnchor = { anchor_x: changed.anchor_x, anchor_y: changed.anchor_y };
  const reply = await f.success('createMessage', { id }, { ...body, client_key: ulid(), ...replyAnchor });
  expect(reply.thread).toMatchObject(replyAnchor);
  f.works.get(id).close();
  expect(await f.success('getThread', params)).toEqual({
    thread: reply.thread,
    handoff: null,
    messages: [first, second, reply].map(({ message, selections }) => ({ message, selections })),
    archived_items: [],
    permissions: [],
  });
});

test('D16: a manual retry reuses the original text, selections and anchor, once per interrupted input', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const h = f.works.get(id),
    actor = `agent:${agent.id}` as const;
  const text = '  原來的縮排\n\n';
  const original = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      text,
      selections: [
        { kind: 'area', world_rect_json: { x: 4, y: 8, w: 3, h: 2 }, images: [], screenshot: await screenshot() },
      ],
    },
  );
  const params = { id, message_id: original.message.id };
  const threadParams = { id, thread_id: original.thread.id };
  expect((await f.call('retryMessage', params)).statusCode).toBe(409);
  claimMessages(h, actor, [params.message_id]);
  agentReply(h, `subagent:${agent.id}:Sakkan`, original.thread.id, '這一輪中斷', { interrupted: params.message_id });
  const changed = await f.success('patchThread', threadParams, { anchor_x: 999, anchor_y: 888 });
  expect((await f.success('getThread', threadParams)).messages[0]).toMatchObject({
    can_retry: true,
    message: { status: 'claimed' },
  });
  const [retry, repeated] = await Promise.all([f.success('retryMessage', params), f.success('retryMessage', params)]);
  expect(retry).toEqual(repeated);
  expect(retry).toMatchObject({ role: 'user', text, status: 'queued', claimed_at: null });
  expect(retry.id).not.toBe(params.message_id);
  h.close();
  const detail = await f.success('getThread', threadParams);
  expect(detail.thread).toMatchObject({ anchor_x: changed.anchor_x, anchor_y: changed.anchor_y });
  expect(detail.messages).toHaveLength(3);
  expect(detail.messages[0]).not.toHaveProperty('can_retry');
  expect(detail.messages[0].message.status).toBe('claimed');
  expect(detail.messages[2].selections).toEqual(
    original.selections.map((s) => ({ ...s, id: expect.any(String), message_id: retry.id })),
  );
  const anchor = (m: string) =>
    h.db
      .prepare('SELECT anchor_x,anchor_y,anchor_item_id,anchor_u,anchor_v FROM message_anchors WHERE message_id=?')
      .get(m);
  expect(anchor(retry.id)).toEqual(anchor(original.message.id));
  expect(anchor(retry.id)).toMatchObject({ anchor_x: body.anchor_x, anchor_y: body.anchor_y });
});

test('migrates existing claims and their replayed events with null timestamps', async ({ f }) => {
  const { id, body } = await conversation(f);
  const { thread, message } = await f.success('createMessage', { id }, body);
  const h = f.works.get(id);
  h.db.exec(`${dropThreadAnchors} DROP TABLE permission_requests;
    ALTER TABLE messages DROP COLUMN claimed_at;
    UPDATE messages SET status='claimed';
    UPDATE events SET payload_json=json_remove(payload_json,'$.working_since','$.claimed_at');
    DELETE FROM schema_version WHERE version>=11;`);
  h.close();
  expect((await f.success('getWork', { id })).threads[0]).toMatchObject({ state: 'working', working_since: null });
  expect((await f.success('getThread', { id, thread_id: thread.id })).messages[0].message).toMatchObject({
    id: message.id,
    claimed_at: null,
  });
  const events = replay(f.works.get(id), 0);
  expect(events.find((e) => e.type === 'message.created')?.payload.claimed_at).toBeNull();
  expect(events.find((e) => e.type === 'thread.updated')?.payload.working_since).toBeNull();
});

test('rejects foreign sessions and missing threads, invalid input for each discussion endpoint', async ({ f }) => {
  const { id, agent, body } = await conversation(f);
  const foreign = await f.success('createWork', {}, {});
  expect((await f.call('createMessage', { id: foreign.id }, body)).statusCode).toBe(404);
  expect((await f.call('createMessage', { id }, { ...body, text: ' ' })).statusCode).toBe(400);
  expect((await f.call('createAgent', { id }, { kind: 'pi', name: ' ' })).statusCode).toBe(400);
  expect((await f.call('patchAgent', { id, agent_id: agent.id }, {})).statusCode).toBe(400);
  expect((await f.call('createSession', { id: foreign.id, agent_id: agent.id })).statusCode).toBe(404);
  const missing = { id, thread_id: ulid() };
  expect((await f.call('getThread', missing)).statusCode).toBe(404);
  expect((await f.call('patchThread', missing, { unread: false })).statusCode).toBe(404);
  expect((await f.success('getWork', { id: foreign.id })).threads).toEqual([]);
});

test('duplicate agent names are allowed; creation, rename, permissions and sessions publish typed events', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const events: CanvasEvent[] = [];
  f.works.get(id).listeners.add((e) => events.push(e));
  const agent = await f.success('createAgent', { id }, { kind: 'pi', name: '相同' });
  const other = await f.success('createAgent', { id }, { kind: 'claude-code', name: '相同' });
  expect(agent.permission).toBe('edit');
  const p = { id, agent_id: agent.id };
  const renamed = await f.success('patchAgent', p, { name: ' 主 agent ' });
  expect(renamed.name).toBe('主 agent');
  const changed = await f.success('patchAgent', p, { permission: 'view' });
  const session = await f.success('createSession', p);
  expect(session).toMatchObject({ agent_id: agent.id, title: '新的對話', writer_mode: 'idle' });
  expect(events.map(({ type, payload }) => [type, payload])).toEqual([
    ['agent.updated', agent],
    ['agent.updated', other],
    ['agent.updated', renamed],
    ['agent.updated', changed],
    ['session.updated', session],
  ]);
});

test('waiting, working and replied snapshots; agent bearer only, ordinary routes cookie only', async ({ f }) => {
  const { id, body } = await conversation(f);
  const first = await f.success('createMessage', { id }, body);
  const state = async () => (await f.success('getWork', { id })).threads[0].state;
  expect(await state()).toBe('waiting');
  f.works.get(id).db.prepare("UPDATE messages SET status='claimed' WHERE id=?").run(first.message.id);
  expect(await state()).toBe('working');
  const params = { id, thread_id: first.thread.id };
  const url = rest.agentReply.path.replace(':id', id).replace(':thread_id', first.thread.id);
  const payload = { text: '🌷'.repeat(79) + '完成', author: '小助手' };
  expect((await f.call('agentReply', params, payload)).statusCode).toBe(401);
  const opts = { url, method: 'POST' as const, payload };
  expect((await f.app.inject({ ...opts, headers: { host } })).statusCode).toBe(401);
  expect((await f.inject({ ...opts, headers: { authorization: 'Basic invalid' } })).statusCode).toBe(401);
  const agentCredential = readFileSync(join(f.env.platform, 'token'), 'utf8');
  expect(
    (await f.app.inject({ url: rest.health.path, headers: { host, cookie: `sakkan=${agentCredential}` } })).statusCode,
  ).toBe(401);
  const headers = { host, authorization: `Bearer ${agentCredential}` };
  expect((await f.app.inject({ url: rest.health.path, headers })).statusCode).toBe(401);
  expect((await f.app.inject({ ...opts, headers, payload: { text: '' } })).statusCode).toBe(400);
  expect((await f.app.inject({ ...opts, url: url.replace(first.thread.id, ulid()), headers })).statusCode).toBe(404);
  const events: CanvasEvent[] = [];
  f.works.get(id).listeners.add((e) => events.push(e));
  const reply = await f.app.inject({ ...opts, headers });
  expect(reply.statusCode).toBe(200);
  const message = rest.agentReply.response.parse(reply.json());
  expect(message).toMatchObject({ ...payload, role: 'agent', status: null });
  expect(events.map((e) => e.type)).toEqual(['session.updated', 'thread.updated', 'message.created']);
  const summary = (await f.success('getWork', { id })).threads[0];
  expect(summary).toMatchObject({
    state: 'replied',
    last_message: { role: 'agent', text: '🌷'.repeat(79) + '完', created_at: message.created_at },
  });
  expect(events[1].payload).toEqual(summary);
  const detail = await f.success('getThread', params);
  expect(detail.thread.unread).toBe(true);
  expect(detail.messages[1]).toEqual({ message, selections: [] });
  expect((await f.success('listWorks'))[0].unread_count).toBe(1);
  expect((await f.success('patchThread', params, { unread: false, seen_reply_id: message.id })).unread).toBe(false);
  expect((await f.success('listWorks'))[0].unread_count).toBe(0);
});
