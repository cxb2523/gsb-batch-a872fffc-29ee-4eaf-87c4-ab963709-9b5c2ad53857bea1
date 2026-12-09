import { get } from 'node:http';
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { rest, type ResponseOf } from '@sakkan/shared';
import type { AgentAdapter } from '../src/agents/adapter.js';
import { AgentRunner } from '../src/agents/runner.js';
import { adapters } from '../src/agents/registry.js';
import { createServer } from '../src/http/app.js';
import { conversation } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';

const askFields = {
  kind: 'confirm',
  title: 'Continue?',
  detail: '',
  options: [{ id: 'yes', label: 'Yes', role: 'allow' }],
} as const;

async function setup(f: TestEnv, options: { timeout_ms?: number; signal?: AbortSignal } = {}) {
  const { id, body } = await conversation(f, 'claude-code');
  const h = f.works.get(id);
  const { thread } = await f.success('createMessage', { id }, body);
  const answer = vi.fn();
  let endProcess!: () => void;
  const closed = new Promise<null>((resolve) => {
    endProcess = () => resolve(null);
  });
  const adapter: AgentAdapter = {
    kind: 'claude-code',
    idleMs: 600_000,
    terminalCommand: () => 'fake',
    terminalOccupied: async () => false,
    listModels: async () => ({ models: [] }),
    async open(ctx) {
      ctx.onSessionId('fake-session');
      void closed.then(() => ctx.onExit());
      return {
        nativeSessionId: 'fake-session',
        applyModel: async () => {},
        close: async () => endProcess(),
        interrupt: async () => {},
        async run() {
          // A real process may exit before accepting a reply. Observe its callback separately from run().
          const wait = ctx.ask({ ...askFields, options: [...askFields.options], ...options });
          void wait.then(answer);
          const choice = await Promise.race([closed, wait]);
          return { ok: true, text: choice ?? 'No answer' };
        },
      };
    },
  };
  const runner = new AgentRunner(f.works, { ...adapters, 'claude-code': adapter, pi: adapter }, randomUUID());
  const work = () => f.success('getWork', { id });
  const detail = () => f.success('getThread', { id, thread_id: thread.id });
  const start = async () => {
    runner.wake(h, body.session_id);
    await vi.waitFor(async () => expect((await work()).permissions).toHaveLength(1));
    return (await work()).permissions[0].id;
  };
  const reply = (request_id: string, option_id: string) =>
    f.inject({
      method: 'POST',
      url: `/api/works/${id}/permissions/${request_id}`,
      payload: { option_id },
    });
  return { h, id, body, runner, work, detail, start, reply, answer, endProcess };
}

test('runner persists the answer, updates thread state, and REST rejects invalid and duplicate choices', async ({
  f,
}) => {
  const a = await setup(f);
  try {
    const id = await a.start();
    expect((await a.work()).threads[0]).toMatchObject({ state: 'asking', working_since: null });
    expect((await a.detail()).permissions[0]).toMatchObject({ status: 'pending', id });
    expect((await a.reply(id, 'missing')).statusCode).toBe(400);
    const response = await a.reply(id, 'yes');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'answered', choice: 'yes' });
    await vi.waitFor(() => expect(a.answer).toHaveBeenCalledWith('yes'));
    expect((await a.reply(id, 'yes')).statusCode).toBe(409);
    expect((await a.work()).permissions).toEqual([]);
    expect((await a.detail()).permissions[0]).toMatchObject({ status: 'answered', choice: 'yes' });
  } finally {
    await a.runner.close();
  }
});

for (const reason of ['signal', 'process exit', 'terminal attach', 'timeout', 'server shutdown'] as const) {
  test(`runner finishes the waiting request on ${reason} and returns null`, async ({ f }) => {
    const controller = new AbortController();
    const a = await setup(f, { signal: controller.signal, ...(reason === 'timeout' ? { timeout_ms: 1000 } : {}) });
    try {
      const id = await a.start();
      if (reason === 'signal') controller.abort();
      if (reason === 'process exit') a.endProcess();
      if (reason === 'terminal attach') {
        await expect(a.runner.terminal.handoff(a.h, a.body.session_id)).rejects.toMatchObject({ statusCode: 409 });
        await a.runner.terminal.attach(a.h, a.body.session_id);
      }
      if (reason === 'server shutdown') await a.runner.close();
      await vi.waitFor(() => expect(a.answer).toHaveBeenCalledWith(null), { timeout: 2500 });
      expect((await a.detail()).permissions[0]).toMatchObject({
        id,
        status: reason === 'timeout' ? 'expired' : 'cancelled',
        choice: null,
      });
    } finally {
      await a.runner.close();
    }
  });
}

test('waiting for permission does not count toward the Claude idle timer', async ({ f }) => {
  const a = await setup(f);
  try {
    const id = await a.start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await vi.advanceTimersByTimeAsync(600_001);
      expect(a.answer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    expect((await a.work()).permissions[0]).toMatchObject({ id, status: 'pending' });
    expect((await a.reply(id, 'yes')).statusCode).toBe(200);
    expect(a.answer).toHaveBeenCalledWith('yes');
  } finally {
    await a.runner.close();
  }
});

test('server restart cancels orphaned pending rows including archived works', async ({ f }) => {
  const { id, body } = await conversation(f);
  await f.success('createMessage', { id }, body);
  await f.success('archiveWork', { id });
  const h = f.works.get(id);
  h.db
    .prepare(
      `INSERT INTO permission_requests(id, session_id, kind, title, detail, options_json, status, created_at)
    VALUES (?,?,?,?,?,?,'pending',?)`,
    )
    .run(
      ulid(),
      body.session_id,
      askFields.kind,
      askFields.title,
      askFields.detail,
      JSON.stringify(askFields.options),
      new Date().toISOString(),
    );
  const s = await createServer(f.env, { adapters: false });
  try {
    const status = () => s.works.get(id).db.prepare('SELECT status, choice FROM permission_requests').get();
    expect(status()).toMatchObject({ status: 'pending', choice: null });
    await f.app.close();
    s.recoverOrphanPermissions();
    expect(status()).toMatchObject({
      status: 'cancelled',
      choice: null,
    });
  } finally {
    await s.app.close();
  }
});

test('global SSE requires cookie and canvas Origin, then broadcasts asking on another work and clears it', async ({
  f,
}) => {
  const a = await setup(f);
  const other = await f.success('createWork', {}, {});
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    expect((await f.app.inject({ url: '/api/events', headers: { host } })).statusCode).toBe(401);
    for (const origin of ['http://127.0.0.1:8801', 'http://example.test']) {
      expect((await f.inject({ url: '/api/events', headers: { origin } })).statusCode).toBe(403);
    }
    const url = await f.app.listen({ host: '127.0.0.1', port: 0 });
    const res = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      get(
        `${url}/api/events`,
        { headers: { host, cookie: `sakkan=${f.cookie}`, 'last-event-id': '1' }, signal: controller.signal },
        resolve,
      ).once('error', reject);
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream');
    const id = await a.start();
    let data = '';
    const seen: ResponseOf<'globalEvents'>[] = [];
    for await (const chunk of res) {
      data += chunk;
      const blocks = data.split('\n\n');
      data = blocks.pop()!;
      for (const block of blocks) {
        const line = block.split('\n').find((row) => row.startsWith('data: '));
        if (!line) continue;
        seen.push(rest.globalEvents.response.parse(JSON.parse(line.slice(6))));
        if (seen.length === 1) expect((await a.reply(id, 'yes')).statusCode).toBe(200);
      }
      if (seen.length >= 2) break;
    }
    expect(seen).toMatchObject([
      { type: 'work.summary', payload: { id: a.id, asking: true, busy: true, unread_count: 0 } },
      { type: 'work.summary', payload: { id: a.id, asking: false, busy: false, unread_count: 1 } },
    ]);
    expect(seen.some((s) => s.payload.id === other.id)).toBe(false);
  } finally {
    controller.abort();
    clearTimeout(timeout);
    await a.runner.close();
  }
});
