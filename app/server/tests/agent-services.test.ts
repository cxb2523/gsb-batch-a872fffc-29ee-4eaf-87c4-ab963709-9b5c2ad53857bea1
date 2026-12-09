import { DEFAULT_DISPLAY_SETTINGS, type CanvasEvent } from '@sakkan/shared';
import { expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './fixture.js';
import { scene } from './agent-fixture.js';
import { setStatus } from '../src/db/runtime.js';
import { latest, replay } from '../src/db/events.js';
import { Catalog } from '../src/works/catalog.js';
import { agentReply } from '../src/db/discussion.js';
import { claimMessages, resolveMessages, retainClaim } from '../src/db/feedback.js';

const defaultSettings = { ...DEFAULT_DISPLAY_SETTINGS, user_name: 'User', avatars: {} };

test('settings merge each snap switch and preserve them on unrelated PATCH', async ({ f }) => {
  expect((await f.success('getSettings')).snap).toBeUndefined();
  const snap = { guides: false, grid: true };
  expect(await f.success('patchSettings', {}, { snap })).toEqual({
    ...defaultSettings,
    new_mark: 'click',
    snap,
  });
  expect(await f.success('getSettings')).toEqual({ ...defaultSettings, new_mark: 'click', snap });
  await f.success('patchSettings', {}, { new_mark: 'seen' });
  expect(await f.success('getSettings')).toEqual({ ...defaultSettings, new_mark: 'seen', snap });
  expect((await f.success('patchSettings', {}, { snap: { grid: false } })).snap).toEqual({
    guides: false,
    grid: false,
  });
  const reversed = { guides: true, grid: false };
  expect(await f.success('patchSettings', {}, { snap: reversed })).toEqual({
    ...defaultSettings,
    new_mark: 'seen',
    snap: reversed,
  });
  expect(JSON.parse(readFileSync(join(f.env.platform, 'settings.json'), 'utf8'))).toEqual({
    ...defaultSettings,
    new_mark: 'seen',
    snap: reversed,
  });
});

test('settings default to click; atomic updates persist across works and reject unknown values', async ({ f }) => {
  expect(await f.success('getSettings')).toEqual({ ...defaultSettings, new_mark: 'click' });
  await f.success('patchSettings', {}, { new_mark: 'seen' });
  await f.success('createWork', {}, {});
  expect(await f.success('getSettings')).toEqual({ ...defaultSettings, new_mark: 'seen' });
  expect((await f.call('patchSettings', {}, { new_mark: 'always' })).statusCode).toBe(400);
  expect(JSON.parse(readFileSync(join(f.env.platform, 'settings.json'), 'utf8'))).toEqual({
    ...defaultSettings,
    new_mark: 'seen',
  });
  expect(readdirSync(f.env.platform).filter((name) => name.endsWith('.tmp'))).toEqual([]);
});

test('settings round-trip unknown input IDs and keep inputs when only new_mark is patched', async ({ f }) => {
  const modifiers = { ctrl: false, shift: false, alt: false, meta: false };
  const inputs = {
    duplicate: [],
    future_action: [{ type: 'mouse', button: 'middle', gesture: 'drag', ...modifiers, hold: 'KeyH' }],
  } as const;
  const saved = { duplicate: [], future_action: [...inputs.future_action] };
  expect(await f.success('patchSettings', {}, { inputs: saved })).toEqual({
    ...defaultSettings,
    new_mark: 'click',
    inputs: saved,
  });
  await f.success('patchSettings', {}, { new_mark: 'seen' });
  expect(await f.success('getSettings')).toEqual({ ...defaultSettings, new_mark: 'seen', inputs: saved });
  expect(JSON.parse(readFileSync(join(f.env.platform, 'settings.json'), 'utf8'))).toEqual({
    ...defaultSettings,
    new_mark: 'seen',
    inputs: saved,
  });
  expect(
    (await f.call('patchSettings', {}, { inputs: { duplicate: [{ type: 'key', key: 'KeyJ' }] } })).statusCode,
  ).toBe(400);
});

test('agent status emits working and idle, combines multiple agents with session busy, and resets on restart', async ({
  f,
}) => {
  const { id, h, actor, agent, session } = await scene(f),
    seq = latest(h);
  const other = await f.success('createAgent', { id }, { name: '助手', kind: 'claude-code' });
  const live: CanvasEvent[] = [];
  h.observe((event) => live.push(event));
  setStatus(h, actor, 'working', '上色');
  expect((await f.success('listWorks'))[0].busy).toBe(true);
  const restarted = new Catalog(f.env);
  try {
    expect(restarted.list()[0].busy).toBe(false);
  } finally {
    restarted.close();
  }
  setStatus(h, `agent:${other.id}`, 'working');
  setStatus(h, actor, 'idle');
  expect((await f.success('listWorks'))[0].busy).toBe(true);
  setStatus(h, `agent:${other.id}`, 'idle');
  expect((await f.success('listWorks'))[0].busy).toBe(false);
  expect(replay(h, seq).some((event) => event.type === 'agent.status')).toBe(false);
  expect(h.db.prepare("SELECT 1 FROM events WHERE type='agent.status'").get()).toBeUndefined();
  expect(live.filter((e) => e.type === 'agent.status').map((e) => e.payload)).toEqual([
    { agent_id: agent.id, state: 'working', text: '上色' },
    { agent_id: other.id, state: 'working' },
    { agent_id: agent.id, state: 'idle' },
    { agent_id: other.id, state: 'idle' },
  ]);
  h.db.prepare("UPDATE sessions SET writer_mode='managed' WHERE id=?").run(session.id);
  expect((await f.success('listWorks'))[0].busy).toBe(true);
});

test('view agents claim, reply and resolve their own feedback only', async ({ f }) => {
  const { id, h, actor, sub, body, permission } = await scene(f);
  await permission('view');
  const { thread, message } = await f.success('createMessage', { id }, body),
    ids = [message.id];
  const other = await f.success('createAgent', { id }, { kind: 'codex', name: '另一位' });
  const outsider = `agent:${other.id}` as const;
  for (const action of [
    () => agentReply(h, outsider, thread.id, '文字'),
    () => claimMessages(h, outsider, ids),
    () => resolveMessages(h, outsider, ids),
  ])
    expect(action).toThrow(expect.objectContaining({ statusCode: 403 }));
  expect(claimMessages(h, actor, ids)).toEqual(ids);
  expect(claimMessages(h, actor, ids)).toEqual([]);
  expect((await f.success('getWork', { id })).threads[0].state).toBe('working');
  expect(agentReply(h, sub, thread.id, '完成')).toMatchObject({ role: 'agent', author: '小助手', text: '完成' });
  expect(resolveMessages(h, sub, ids)).toEqual(ids);
  expect(claimMessages(h, actor, ids)).toEqual([]);
  expect((await f.success('getThread', { id, thread_id: thread.id })).messages[0].message.status).toBe('resolved');
});

test('uses the first claim time for the latest working message and preserves it on retainClaim', async ({ f }) => {
  const { id, h, actor, body } = await scene(f);
  const { thread, message } = await f.success('createMessage', { id }, body);
  const params = { id, thread_id: thread.id },
    ids = [message.id];
  const summary = async () => (await f.success('getWork', { id })).threads[0];
  const stored = async () => (await f.success('getThread', params)).messages[0].message;
  const time = '2026-11-25T17:00:00.000Z';
  vi.setSystemTime(new Date(time));
  try {
    claimMessages(h, actor, ids);
    expect(await stored()).toMatchObject({ status: 'claimed', claimed_at: time });
    expect(await summary()).toMatchObject({ state: 'working', working_since: time });
    expect(replay(h, 0).at(-1)).toMatchObject({ type: 'thread.updated', payload: { working_since: time } });
    resolveMessages(h, actor, ids);
    expect((await summary()).working_since).toBeNull();
    vi.setSystemTime(new Date('2026-11-25T17:01:00.000Z'));
    retainClaim(h, actor, message.id);
    expect(await stored()).toMatchObject({ status: 'claimed', claimed_at: time });
    h.close();
    expect(await summary()).toMatchObject({ state: 'working', working_since: time });
    agentReply(f.works.get(id), actor, thread.id, '完成');
    expect(await summary()).toMatchObject({ state: 'replied', working_since: null });
  } finally {
    vi.useRealTimers();
  }
});
