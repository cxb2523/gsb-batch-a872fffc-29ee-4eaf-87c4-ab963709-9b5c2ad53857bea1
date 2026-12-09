import { join } from 'node:path';
import { query, type Query } from '@anthropic-ai/claude-agent-sdk';
import { expect, it, vi } from 'vitest';
import { commandCatalogSchema, type CommandCatalog } from '@sakkan/shared';
import type { AgentAdapter } from '../src/agents/adapter.js';
import { CommandCache } from '../src/agents/command-cache.js';
import { acpAdapter } from '../src/agents/acp.js';
import { claudeAdapter } from '../src/agents/claude.js';
import { codexAdapter } from '../src/agents/codex.js';
import { createSession } from '../src/db/agents.js';
import { createServer } from '../src/http/app.js';
import { deferred } from './agent-fixture.js';
import { conversation } from './discussion-fixture.js';
import { host, test } from './fixture.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));

const catalog = (name: string) => commandCatalogSchema.parse({ commands: [{ name, kind: 'skill' }] });
const before = catalog('paint');
const after = catalog('ink');
const fake: AgentAdapter = {
  kind: 'pi',
  idleMs: 600_000,
  listModels: async () => ({ models: [] }),
  terminalCommand: () => 'fake',
  terminalOccupied: async () => false,
  open: async () => {
    throw Error('Discovery should not open a session');
  },
};

test('both refresh queries rediscover before expiry, update the cached GET and return 503 on discovery failure', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  await f.app.close();
  const listCommands = vi
    .fn<NonNullable<AgentAdapter['listCommands']>>()
    .mockResolvedValueOnce(before)
    .mockResolvedValue(after);
  const pi = { ...fake, listCommands };
  const { app } = await createServer(f.env, { adapters: { pi, codex: fake, agy: fake, 'claude-code': fake } });
  const get = async (query = '') => {
    const res = await app.inject({
      url: `/api/works/${id}/agents/${agent.id}/commands${query}`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
    return { status: res.statusCode, body: res.json() };
  };
  try {
    expect(await get()).toEqual({ status: 200, body: before });
    expect(await get()).toEqual({ status: 200, body: before });
    expect(listCommands).toHaveBeenCalledTimes(1);
    expect(await get('?refresh=1')).toEqual({ status: 200, body: after });
    expect(await get()).toEqual({ status: 200, body: after });
    expect(listCommands).toHaveBeenCalledTimes(2);
    listCommands.mockRejectedValueOnce(Error('Unavailable'));
    expect((await get('?refresh=true')).status).toBe(503);
    expect(await get()).toEqual({ status: 200, body: after });
    expect(listCommands).toHaveBeenCalledTimes(3);
    expect(await get('?refresh=1')).toEqual({ status: 200, body: after });
    expect(listCommands).toHaveBeenCalledTimes(4);
  } finally {
    await app.close();
  }
});

test('a session keeps its saved directory after a folder switch and rejects foreign sessions before consulting the cache', async ({
  f,
}) => {
  const { id, session, agent } = await conversation(f);
  const { session: foreignWork } = await conversation(f);
  const other = await f.success('createAgent', { id }, { kind: 'codex', name: 'Codex' });
  const foreignAgent = await f.success('createSession', { id, agent_id: other.id });
  const oldDir = f.env.agentDir,
    newDir = join(f.dir, 'new environment');
  await f.app.close();
  const listCommands = vi.fn(async ({ cwd }: { cwd: string }) => (cwd === oldDir ? before : after));
  const { app, works } = await createServer(
    { ...f.env, agentDir: newDir },
    {
      adapters: { pi: { ...fake, listCommands }, codex: fake, agy: fake, 'claude-code': fake },
    },
  );
  const get = (sessionId?: string, refresh = false) =>
    app.inject({
      url: `/api/works/${id}/agents/${agent.id}/commands?${new URLSearchParams({ ...(sessionId && { session_id: sessionId }), ...(refresh && { refresh: '1' }) })}`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
  try {
    const next = createSession(works.get(id), agent.id);
    expect((await get(session.id)).json()).toEqual(before);
    expect((await get(next.id)).json()).toEqual(after);
    expect((await get()).json()).toEqual(after);
    expect((await get(session.id)).json()).toEqual(before);
    expect((await get(foreignWork.id)).statusCode).toBe(404);
    expect((await get(foreignAgent.id, true)).statusCode).toBe(404);
    expect((await get(session.id, true)).json()).toEqual(before);
    expect(listCommands.mock.calls.map(([{ cwd }]) => cwd)).toEqual([oldDir, newDir, oldDir]);
  } finally {
    await app.close();
  }
});

test('an in-flight live discovery serves simultaneous forced and ordinary reads and renews its ten-minute TTL', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const h = f.works.get(id);
  const cache = new CommandCache();
  const updating = deferred<CommandCatalog>();
  const live = vi
    .fn<() => Promise<CommandCatalog | undefined>>()
    .mockResolvedValueOnce(before)
    .mockReturnValueOnce(updating.promise)
    .mockResolvedValue(undefined);
  const adapter = { ...fake, listCommands: vi.fn().mockResolvedValue(before) };
  const get = (refresh = false) => cache.get(h, agent.id, adapter, { live, refresh });
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    expect(await get()).toEqual(before);
    clock.mockReturnValue(start + 500_000);
    const pending = get(true);
    expect(get()).toBe(pending);
    expect(get(true)).toBe(pending);
    updating.resolve(after);
    expect(await pending).toEqual(after);
    clock.mockReturnValue(start + 1_099_999);
    expect(await get()).toEqual(after);
    expect(live).toHaveBeenCalledTimes(2);
    expect(adapter.listCommands).not.toHaveBeenCalled();
    clock.mockReturnValue(start + 1_100_000);
    expect(await get()).toEqual(before);
    expect(adapter.listCommands).toHaveBeenCalledExactlyOnceWith({ cwd: h.agentDir });
  } finally {
    clock.mockRestore();
  }
});

it('Claude distinguishes explicit unsupported discovery from a transient SDK rejection', async () => {
  const stream = { close: vi.fn(), supportedCommands: vi.fn() };
  vi.mocked(query).mockReturnValue(stream as unknown as Query);
  const list = () => claudeAdapter(() => 'fixture').listCommands!({ cwd: import.meta.dirname });
  stream.supportedCommands.mockRejectedValueOnce(Error('connection closed'));
  await expect(list()).rejects.toThrow('connection closed');
  stream.supportedCommands.mockRejectedValueOnce(Error('unsupported'));
  expect(await list()).toEqual({ commands: [] });
});

// Local RPC peers use Node stdio, the real adapter and the real transport. No installed CLI or network.
const cli = (body: string) => ({
  command: process.execPath,
  args: [
    '-e',
    `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    const send = (packet) => console.log(JSON.stringify({ jsonrpc: '2.0', ...packet }));
    const reply = (result) => send({ id, result });
    ${body}
  });`,
  ],
});

it('Codex falls back for method-not-found only and rejects temporary skills/list errors', async () => {
  const list = (code: number) =>
    codexAdapter(() =>
      cli(`
    if (method === 'initialize') reply({});
    if (method === 'skills/list') send({ id, error: { code: ${code}, message: 'test error' } });
  `),
    ).listCommands!({ cwd: import.meta.dirname });
  expect((await list(-32601)).commands.map((c) => c.name)).toEqual(['compact', 'review', 'rollback']);
  await expect(list(-32603)).rejects.toThrow();
});

test('ACP retries after no matching update, accepts a delayed update, and caches an explicitly empty list', async ({
  f,
}) => {
  const { id, agent } = await conversation(f, 'agy');
  const cache = new CommandCache();
  let probes = 0;
  const adapter = acpAdapter({ kind: 'agy', command: 'fixture', args: [] }, () =>
    cli(`
    if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
    if (method === 'session/new') {
      const update = (sessionId, availableCommands) => send({ method: 'session/update', params: { sessionId,
        update: { sessionUpdate: 'available_commands_update', availableCommands } } });
      update('foreign', []);
      reply({ sessionId: 'target' });
      const probe = ${++probes};
      if (probe > 1) setTimeout(() => update('target', probe === 2 ? [{ name: 'late', description: '' }] : []), 250);
    }
    if (method === 'session/close') reply({});
  `),
  );
  const get = (refresh = false) => cache.get(f.works.get(id), agent.id, adapter, { refresh });
  await expect(get()).rejects.toMatchObject({ statusCode: 503 });
  expect((await get()).commands.map((c) => c.name)).toEqual(['late']);
  expect(await get(true)).toEqual({ commands: [] });
  expect(await get()).toEqual({ commands: [] });
  expect(probes).toBe(3);
}, 30_000);
