import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { type CanvasEvent } from '@sakkan/shared';
import { AgentRunner } from '../src/agents/runner.js';
import { adapters } from '../src/agents/registry.js';
import { createSession, getAgent } from '../src/db/agents.js';
import { createMessage } from '../src/db/discussion.js';
import { test } from './fixture.js';
import { conversation, uploadImage } from './discussion-fixture.js';
import { connect, firstText } from './mcp-fixture.js';

test('PATH-only discovery accepts installed commands, not directories, and caches for 30 seconds', async ({ f }) => {
  const bin = join(f.dir, 'fake commands');
  const emptyHome = join(f.dir, 'empty-home');
  await mkdir(bin);
  await mkdir(emptyHome);
  const add = async (name: string, extension: string) => {
    const path = join(bin, name + (process.platform === 'win32' ? extension : ''));
    await writeFile(path, '');
    await chmod(path, 0o755);
  };
  await add('pi', '.CmD');
  await add('codex', '.ps1');
  await mkdir(join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude'));
  vi.stubEnv('PATH', bin);
  vi.stubEnv('PATHEXT', '.EXE;.CMD;.BAT;.PS1');
  vi.stubEnv('HOME', emptyHome);
  vi.stubEnv('USERPROFILE', emptyHome);
  vi.stubEnv('LOCALAPPDATA', emptyHome);
  const time = Date.now(),
    clock = vi.spyOn(Date, 'now').mockReturnValue(time);
  try {
    expect(await f.success('installedAgents')).toEqual(['pi', 'codex']);
    await add('agy', '.BAT');
    clock.mockReturnValue(time + 29_999);
    expect(await f.success('installedAgents')).toEqual(['pi', 'codex']);
    clock.mockReturnValue(time + 30_000);
    expect(await f.success('installedAgents')).toEqual(['pi', 'agy', 'codex']);
  } finally {
    vi.unstubAllEnvs();
    clock.mockRestore();
  }
});

test('deduplicates the built-in and rewrites references without changing historic events, names or free text', async ({
  f,
}) => {
  const { id, agent, session } = await conversation(f);
  const h = f.works.get(id);
  const duplicate = ulid();
  const before = `subagent:${duplicate}:畫師:一號`;
  const after = `subagent:${agent.id}:畫師:一號`;
  await f.success('patchAgent', { id, agent_id: agent.id }, { permission: 'view' });
  expect(await f.success('createAgent', { id }, { kind: 'pi', name: 'pi 2' })).toMatchObject({
    id: agent.id,
    name: agent.name,
    permission: 'view',
  });
  const { item, version } = await uploadImage(f, id, 'image.png');
  h.db.exec(
    'DROP INDEX one_builtin_agent; DROP INDEX one_pending_external; ALTER TABLE agents DROP COLUMN external_connected_at; DELETE FROM schema_version WHERE version>=19',
  );
  h.db
    .prepare('INSERT INTO agents(id,kind,name,permission,created_at) VALUES(?,?,?,?,?)')
    .run(duplicate, 'pi', 'pi 2', 'full', '2099-01-01T00:00:00.000Z');
  const another = createSession(h, duplicate);
  const { thread, message } = await createMessage(h, {
    session_id: another.id,
    client_key: ulid(),
    anchor_x: 0,
    anchor_y: 0,
    text: before,
    selections: [],
  });
  h.db.prepare('UPDATE messages SET author=? WHERE id=?').run(before, message.id);
  h.db.prepare('UPDATE items SET owner=?,new_by=? WHERE id=?').run(`agent:${duplicate}`, before, item.id);
  h.db
    .prepare('UPDATE versions SET created_by=?,gen_meta_json=? WHERE id=?')
    .run(before, JSON.stringify({ composite: [{ created_by: before }], note: before }), version.id);
  h.db
    .prepare(
      'INSERT INTO image_layers(id,item_id,base_version_id,name,z,blob_sha,opacity,visible,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(ulid(), item.id, version.id, 'test', 'a1', version.blob_sha, 1, 1, before, version.created_at);
  h.db
    .prepare('UPDATE history SET actor=?,forward_json=?,inverse_json=?')
    .run(
      before,
      JSON.stringify([{ changes: { new_by: before, text: before } }]),
      JSON.stringify({ changes: { owner: `agent:${duplicate}` } }),
    );
  h.db
    .prepare(
      "INSERT INTO permission_requests(id,session_id,kind,title,detail,options_json,status,created_at) VALUES(?,?,'confirm','問','問題','[]','pending',?)",
    )
    .run(ulid(), another.id, version.created_at);
  h.db.prepare('UPDATE sessions SET title=? WHERE id=?').run('新的 session', session.id);
  const events = h.db.prepare('SELECT * FROM events ORDER BY seq').all();
  h.close();
  expect(h.agents()).toMatchObject([{ id: agent.id, name: agent.name, permission: 'view' }]);
  expect(h.db.prepare('SELECT agent_id FROM sessions').all()).toEqual([{ agent_id: agent.id }, { agent_id: agent.id }]);
  expect(h.db.prepare('SELECT title FROM sessions WHERE id=?').get(session.id)?.title).toBe('新的對話');
  expect(h.db.prepare('SELECT owner,new_by FROM items WHERE id=?').get(item.id)).toEqual({
    owner: `agent:${agent.id}`,
    new_by: after,
  });
  expect(h.db.prepare('SELECT created_by,gen_meta_json FROM versions WHERE id=?').get(version.id)).toEqual({
    created_by: after,
    gen_meta_json: JSON.stringify({ composite: [{ created_by: after }], note: before }),
  });
  expect(h.db.prepare('SELECT created_by FROM image_layers').get()?.created_by).toBe(after);
  expect(h.db.prepare('SELECT author,text,thread_id FROM messages WHERE id=?').get(message.id)).toEqual({
    author: after,
    text: before,
    thread_id: thread.id,
  });
  expect(
    h.db.prepare('SELECT s.agent_id FROM permission_requests p JOIN sessions s ON s.id=p.session_id').get()?.agent_id,
  ).toBe(agent.id);
  expect(h.db.prepare('SELECT actor,forward_json,inverse_json FROM history').get()).toEqual({
    actor: after,
    forward_json: JSON.stringify([{ changes: { new_by: after, text: before } }]),
    inverse_json: JSON.stringify({ changes: { owner: `agent:${agent.id}` } }),
  });
  expect(h.db.prepare('SELECT * FROM events ORDER BY seq LIMIT ?').all(events.length)).toEqual(events);
  expect(h.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('reuses the pending endpoint, names it on first initialize and leaves delivery to its MCP client', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const address = await f.app.listen({ host: '127.0.0.1', port: 0 });
  const [a, b] = await Promise.all([f.success('externalPrompt', { id }), f.success('externalPrompt', { id })]);
  expect(a.agent.id).toBe(b.agent.id);
  expect(a.prompt === b.prompt).toBe(true);
  expect(a.prompt.includes(`${address}/mcp/works/${id}/agents/${a.agent.id}`)).toBe(true);
  expect(/Authorization: Bearer [a-f0-9]{64}(?:\r?\n|$)/.test(a.prompt)).toBe(true);
  expect(a.prompt).toContain(`Authorization: Bearer ${f.mcpToken(id, a.agent.id)}`);
  expect(a.prompt.includes(f.agentToken)).toBe(false);
  const h = f.works.get(id),
    updates: CanvasEvent[] = [];
  h.observe((e) => updates.push(e));
  const { call } = await connect(f, id, a.agent.id, undefined, 'cursor');
  const named = getAgent(h, a.agent.id);
  expect(named).toMatchObject({ name: 'cursor', external_connected_at: expect.any(String) });
  await connect(f, id, a.agent.id, undefined, 'another client');
  expect(getAgent(h, a.agent.id)).toEqual(named);
  expect(updates.filter((e) => e.type === 'agent.updated')).toMatchObject([{ payload: { name: 'cursor' } }]);
  expect((await f.success('externalPrompt', { id })).agent.id).not.toBe(a.agent.id);
  const copy = await f.success('createWork', {}, { copy_settings_from: id });
  expect((await f.success('getWork', { id: copy.id })).agents).toEqual([]);
  const session = await f.success('createSession', { id, agent_id: a.agent.id });
  const { thread, message } = await f.success(
    'createMessage',
    { id },
    { session_id: session.id, text: '再亮一點', client_key: ulid(), selections: [], anchor_x: 2, anchor_y: 3 },
  );
  const unexpected = vi.fn(() => {
    throw Error('external must not access an adapter');
  });
  const runner = new AgentRunner(f.works, new Proxy(adapters, { get: unexpected }), 'unused');
  try {
    runner.wake(h, session.id);
    runner.recover();
    expect(() => runner.models(h, a.agent.id)).toThrow('自己決定');
    await expect(runner.terminal.handoff(h, session.id)).rejects.toThrow('不能交給終端');
    expect(unexpected).not.toHaveBeenCalled();
    expect((await f.success('getWork', { id })).threads[0].state).toBe('waiting');
    expect(firstText(await call('get_feedback', { claim: true }))).toContain(message.id);
    expect((await f.success('getWork', { id })).threads[0]).toMatchObject({ id: thread.id, state: 'working' });
  } finally {
    await runner.close();
  }
});
