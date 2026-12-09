import { afterAll, beforeAll, expect, vi } from 'vitest';
import { rest, type CanvasEvent } from '@sakkan/shared';
import { activeExternalAgent } from '../src/db/agents.js';
import { adapters } from '../src/agents/registry.js';
import type { AgentAdapter, AgentInput, AgentResult } from '../src/agents/adapter.js';
import { latest } from '../src/db/events.js';
import { agentBusy, currentStatuses } from '../src/db/runtime.js';
import { createServer } from '../src/http/app.js';
import { shutdownWindowsJobManager, warmWindowsJobManager } from '../src/platform/job-windows.js';
import { nextWorkEvent } from './agent-fixture.js';
import { conversation } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';
import { connect, json } from './mcp-fixture.js';

beforeAll(async () => {
  if (process.platform === 'win32') await warmWindowsJobManager();
});
afterAll(async () => {
  if (process.platform === 'win32') await shutdownWindowsJobManager();
});

function parseSseStatusPayloads(raw: string) {
  return raw
    .split('\n\n')
    .filter((frame) => frame.startsWith('event: agent.status\n'))
    .map((frame) => {
      const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
      return JSON.parse(dataLine!.slice('data: '.length)) as Extract<
        CanvasEvent,
        { type: 'agent.status' }
      >['payload'] extends infer P
        ? { type: 'agent.status'; payload: P }
        : never;
    })
    .map((event) => event.payload);
}

function fakePi() {
  const finish: ((r: AgentResult) => void)[] = [];
  const run = vi.fn((_i: AgentInput) => new Promise<AgentResult>((r) => finish.push(r)));
  const close = vi.fn(async () => {
    finish.at(-1)?.({ ok: false, text: '', error: '程序已關閉' });
  });
  const adapter: AgentAdapter = {
    terminalCommand: () => 'fake-resume',
    terminalOccupied: async () => false,
    kind: 'pi',
    idleMs: 0,
    listModels: async () => ({ models: [] }),
    open: vi.fn(async () => ({
      nativeSessionId: null,
      run,
      applyModel: async () => {},
      interrupt: async () => {},
      close,
    })),
  };
  return { adapter, run, close, done: (i: number, text = '完成') => finish[i]({ ok: true, text }) };
}

test('concurrent subagents keep busy status until the last active subagent goes idle', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id);
  const agent = activeExternalAgent(h, 'antigravity');
  const sse = await f.inject({
    url: `/api/works/${id}/events`,
    payloadAsStream: true,
    headers: { 'last-event-id': String(latest(h)) },
  });
  const liveStatuses: Extract<CanvasEvent, { type: 'agent.status' }>['payload'][] = [];
  const listener = (event: CanvasEvent) => {
    if (event.type === 'agent.status') liveStatuses.push(event.payload);
  };
  h.listeners.add(listener);
  const { client, call } = await connect(f, id, agent.id);
  try {
    expect(json(await call('set_status', { state: 'working', text: '描線', author: 'lineart' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '描線',
    });
    expect(json(await call('set_status', { state: 'working', text: '上色', author: 'color' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '上色',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '上色' }]);
    expect(agentBusy(h)).toBe(true);
    expect((await f.success('listWorks'))[0].busy).toBe(true);

    // First subagent finishes while color is still active: must NOT emit idle.
    expect(json(await call('set_status', { state: 'idle', author: 'lineart' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '上色',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '上色' }]);
    expect(agentBusy(h)).toBe(true);
    expect((await f.success('listWorks'))[0].busy).toBe(true);
    expect(liveStatuses.some((s) => s.state === 'idle')).toBe(false);

    // Last subagent finishes: now transitions to idle.
    expect(json(await call('set_status', { state: 'idle', author: 'color' }))).toEqual({
      agent_id: agent.id,
      state: 'idle',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'idle' }]);
    expect(agentBusy(h)).toBe(false);
    expect((await f.success('listWorks'))[0].busy).toBe(false);
    expect(liveStatuses).toEqual([
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'working', text: '上色' },
      { agent_id: agent.id, state: 'idle' },
    ]);

    // When the latest-updated subagent finishes first, effective status falls back to the earlier active subagent.
    liveStatuses.length = 0;
    await call('set_status', { state: 'working', text: '描線', author: 'lineart' });
    await call('set_status', { state: 'working', text: '上色', author: 'color' });
    expect(json(await call('set_status', { state: 'idle', author: 'color' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '描線',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '描線' }]);
    expect(agentBusy(h)).toBe(true);
    await call('set_status', { state: 'idle', author: 'lineart' });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'idle' }]);
    expect(agentBusy(h)).toBe(false);
    expect(liveStatuses).toEqual([
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'working', text: '上色' },
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'idle' },
    ]);

    const ssePayloads = parseSseStatusPayloads(sse.stream().read().toString());
    // Initial idle snapshot + the 7 transitions above; no premature idle in the middle.
    expect(ssePayloads).toEqual([
      { agent_id: agent.id, state: 'idle' },
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'working', text: '上色' },
      { agent_id: agent.id, state: 'idle' },
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'working', text: '上色' },
      { agent_id: agent.id, state: 'working', text: '描線' },
      { agent_id: agent.id, state: 'idle' },
    ]);
  } finally {
    h.listeners.delete(listener);
    sse.raw.res.end();
    await client.close();
  }
});

test('main agent and subagent actors do not clear each other on idle', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id);
  const agent = activeExternalAgent(h, 'antigravity');
  const liveStatuses: Extract<CanvasEvent, { type: 'agent.status' }>['payload'][] = [];
  const listener = (event: CanvasEvent) => {
    if (event.type === 'agent.status') liveStatuses.push(event.payload);
  };
  h.listeners.add(listener);
  const { client, call } = await connect(f, id, agent.id);
  try {
    // Main goes idle first while helper is still working.
    await call('set_status', { state: 'working', text: '統籌' });
    await call('set_status', { state: 'working', text: '拆層', author: 'helper' });
    expect(json(await call('set_status', { state: 'idle' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '拆層',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '拆層' }]);
    expect(agentBusy(h)).toBe(true);
    expect(liveStatuses.some((s) => s.state === 'idle')).toBe(false);
    await call('set_status', { state: 'idle', author: 'helper' });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'idle' }]);
    expect(agentBusy(h)).toBe(false);

    // Helper goes idle first while main is still working.
    liveStatuses.length = 0;
    await call('set_status', { state: 'working', text: '統籌' });
    await call('set_status', { state: 'working', text: '拆層', author: 'helper' });
    expect(json(await call('set_status', { state: 'idle', author: 'helper' }))).toEqual({
      agent_id: agent.id,
      state: 'working',
      text: '統籌',
    });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '統籌' }]);
    expect(agentBusy(h)).toBe(true);
    expect(liveStatuses.some((s) => s.state === 'idle')).toBe(false);
    await call('set_status', { state: 'idle' });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'idle' }]);
    expect(agentBusy(h)).toBe(false);
    expect(liveStatuses).toEqual([
      { agent_id: agent.id, state: 'working', text: '統籌' },
      { agent_id: agent.id, state: 'working', text: '拆層' },
      { agent_id: agent.id, state: 'working', text: '統籌' },
      { agent_id: agent.id, state: 'idle' },
    ]);
  } finally {
    h.listeners.delete(listener);
    await client.close();
  }
});

test('managed AgentRunner clears leftover subagent busy status when all turns finish', async ({ f }) => {
  const { id, agent, session, body } = await conversation(f, 'pi');
  const fake = fakePi();
  await f.app.close();
  const s = await createServer(f.env, { adapters: { ...adapters, pi: fake.adapter } });
  const h = s.works.get(id);
  const { client, call } = await connect({ ...f, app: s.app, works: s.works } as TestEnv, id, agent.id, session.id);
  try {
    const res = await s.app.inject({
      url: `/api/works/${id}/messages`,
      method: 'POST',
      headers: { host, cookie: `sakkan=${f.cookie}` },
      payload: body,
    });
    expect(res.statusCode, res.body).toBe(200);
    await vi.waitFor(() => expect(fake.run).toHaveBeenCalledTimes(1));
    expect(agentBusy(h)).toBe(true);
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working' }]);

    // Subagent sets working without ever calling idle before the managed turn ends.
    await call('set_status', { state: 'working', text: '輔助檢查', author: 'helper' });
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'working', text: '輔助檢查' }]);
    expect(agentBusy(h)).toBe(true);

    const wentIdle = nextWorkEvent(h, (e) =>
      e.type === 'agent.status' && e.payload.state === 'idle' ? true : undefined,
    );
    fake.done(0, '已完成處理');
    await wentIdle;
    await vi.waitFor(() => expect(fake.close).toHaveBeenCalledTimes(1));

    expect(agentBusy(h)).toBe(false);
    expect(currentStatuses(h)).toEqual([{ agent_id: agent.id, state: 'idle' }]);
    const worksRes = await s.app.inject({
      url: rest.listWorks.path,
      method: rest.listWorks.method,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
    expect(worksRes.statusCode).toBe(200);
    expect(rest.listWorks.response.parse(worksRes.json())[0].busy).toBe(false);
  } finally {
    await client.close();
    await s.app.close();
  }
});
