import { expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync, unlinkSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test, host } from './fixture.js';
import { terminalFixture } from './terminal-fixture.js';
import { deferred } from './agent-fixture.js';
import { claudeOccupied } from '../src/platform/terminal.js';
import { adapters } from '../src/agents/registry.js';
import { saveNativeSession } from '../src/db/agents.js';
import { mcpAgentToken } from '../src/http/security.js';

it.each(['win32', 'darwin', 'linux'] as const)(
  'quotes terminal paths and selects resume or new session on %s',
  (os) => {
    const win = os === 'win32',
      p = win ? "E:\\a b's" : "/a b's",
      sep = win ? '\\' : '/';
    const ref = { cwd: p, nativeSessionId: 'native', directory: p, heartbeat: 0, fresh: false };
    const q = win ? "'E:\\a b''s" : "'/a b'\\''s";
    const start = win ? `Set-Location -LiteralPath ${q}'; if ($?) { ` : `cd ${q}' && `;
    const end = win ? ' }' : '';
    expect(adapters['claude-code'].terminalCommand(ref, os)).toBe(
      `${start}claude --resume 'native' --mcp-config ${q}${sep}mcp.json' --settings ${q}${sep}settings.json'${end}`,
    );
    expect(adapters.pi.terminalCommand(ref, os)).toBe(
      `${start}pi --session 'native' -e ${q}${sep}pi-bridge.mjs'${end}`,
    );
    for (const kind of ['pi', 'claude-code'] as const)
      expect(adapters[kind].terminalCommand({ ...ref, fresh: true }, os)).toContain("--session-id 'native'");
  },
);
test('handoff returns 409 during a managed turn, then closes the idle child and queues without opening another', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'claude-code');
  try {
    await t.send('one');
    await vi.waitFor(() => expect(t.open).toHaveBeenCalledOnce());
    expect((await t.handoff()).statusCode).toBe(409);
    t.done();
    await vi.waitFor(() => expect(t.state().writer_mode).toBe('idle'));
    const model = await t.app.inject({
      method: 'PATCH',
      url: `/api/works/${t.id}/sessions/${t.session.id}/model`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
      payload: { model: 'fixture-claude', effort: 'high' },
    });
    expect(model.statusCode, model.body).toBe(200);
    const r = await t.handoff();
    expect(r.statusCode).toBe(200);
    expect(t.close).toHaveBeenCalledOnce();
    expect(t.state().writer_mode).toBe('attached');
    const dir = join(f.env.platform, 'agents', t.agent.id, t.id);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    const mcp = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8'));
    const credential = readFileSync(t.tokenPath, 'utf8');
    const scoped = mcpAgentToken(credential, t.id, t.agent.id);
    expect(mcp.mcpServers.sakkan.headers.Authorization === `Bearer ${scoped}`).toBe(true);
    expect(mcp.mcpServers.sakkan.headers.Authorization.includes(credential)).toBe(false);
    expect(mcp.mcpServers.sakkan.url).not.toContain('session');
    expect(r.json().command.includes(credential)).toBe(false);
    expect(r.json().command.includes(scoped)).toBe(false);
    expect(r.json().command).toContain('--resume');
    expect(r.json().command).toContain("--model 'fixture-claude' --effort 'high'");
    expect(Object.keys(settings)).toEqual(['hooks']);
    expect(Object.keys(settings.hooks)).toEqual(['Stop']);
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('claude-stop-hook.js');
    if (process.platform !== 'win32')
      for (const name of ['mcp.json', 'settings.json']) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    await t.send('two');
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.messages().at(-1)?.status).toBe('queued');
  } finally {
    await t.stop();
  }
});
test('handoff immediately after reply waits for the three-second close; reply, resolved and idle precede close', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'pi');
  try {
    await t.send('one');
    await vi.waitFor(() => expect(t.open).toHaveBeenCalledOnce());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let closed = false;
    t.close.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      closed = true;
    });
    const events: string[] = [];
    t.h.listeners.add((e) => {
      if (e.type === 'message.created') events.push(e.payload.text);
      if (e.type === 'message.status') events.push(e.payload.status);
      if (e.type === 'agent.status') events.push(e.payload.state);
    });
    t.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.close).toHaveBeenCalledOnce();
    const handoff = t.handoff().then((r) => ({ code: r.statusCode, closed }));
    await vi.advanceTimersByTimeAsync(2999);
    expect.soft(events).toEqual(['畫布結果', 'resolved', 'idle']);
    expect(t.messages()[0].status).toBe('resolved');
    expect(t.state().writer_mode).not.toBe('attached');
    await vi.advanceTimersByTimeAsync(1);
    expect(await handoff).toEqual({ code: 200, closed: true });
    expect(t.state().writer_mode).toBe('attached');
  } finally {
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await t.stop();
  }
});
test('handoff times out after ten seconds without attaching and queued work resumes after close', async ({ f }) => {
  const t = await terminalFixture(f, 'pi');
  const closing = deferred<void>();
  try {
    const started = t.nextTurn();
    await t.send('one');
    await started;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const closeStarted = deferred<void>();
    t.close.mockImplementationOnce(() => {
      closeStarted.resolve();
      return closing.promise;
    });
    t.done();
    await closeStarted.promise;

    // Fastify can dispatch the injection after the next tick. Start measuring
    // the ten seconds when the handler actually schedules its deadline.
    const deadline = deferred<void>();
    const schedule = setTimeout;
    const timer = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
      const handle = schedule(callback, ms, ...args);
      if (ms === 10000) deadline.resolve();
      return handle;
    });
    const reply = vi.fn((r: Awaited<ReturnType<typeof t.handoff>>) => r.statusCode);
    const handoff = t.handoff().then(reply);
    try {
      await Promise.race([
        deadline.promise,
        handoff.then((status) => {
          throw new Error(`Handoff returned ${status} before registering its deadline`);
        }),
      ]);
    } finally {
      timer.mockRestore();
    }
    await t.send('next');
    await vi.advanceTimersByTimeAsync(9999);
    expect(reply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await handoff).toBe(503);
    expect(t.state().writer_mode).not.toBe('attached');
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.messages().at(-1)?.status).toBe('queued');

    const resumed = t.nextTurn();
    closing.resolve();
    await resumed;
    expect(t.open).toHaveBeenCalledTimes(2);
    expect(t.messages().at(-1)?.status).toBe('claimed');
    t.done();
  } finally {
    closing.resolve();
    vi.useRealTimers();
    await t.stop();
  }
});
test('new handoff reserves the same id for ten minutes and discards an unused provisional id before draining', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'pi');
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const command = (await t.handoff()).json().command;
    expect(command).toContain(`--session-id '${t.state().native_session_id}'`);
    expect((await t.handoff()).json().command).toBe(command);
    const path = join(f.env.platform, 'agents', t.agent.id, t.id, 'pi-bridge.mjs');
    const bridge = readFileSync(path, 'utf8');
    const credential = readFileSync(t.tokenPath, 'utf8');
    const scoped = mcpAgentToken(credential, t.id, t.agent.id);
    expect(bridge).toContain('pi-extension.js');
    expect(bridge).toContain(t.id);
    expect(bridge).toContain(t.agent.id);
    expect(bridge).toContain(JSON.stringify(t.tokenPath));
    expect(bridge).toContain(JSON.stringify(scoped));
    expect(bridge.includes(credential)).toBe(false);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    await t.send('queued');
    await vi.advanceTimersByTimeAsync(599999);
    expect(t.open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2001);
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.open.mock.calls[0][0].nativeSessionId).toBeNull();
    t.done();
  } finally {
    vi.useRealTimers();
    await t.stop();
  }
});
test('a manual resume during a managed turn closes its process and never dispatches a second managed turn', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'claude-code');
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    await t.send('running');
    await vi.waitFor(() => expect(t.open).toHaveBeenCalledOnce());
    const dir = join(t.config, 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fake.json'), JSON.stringify({ sessionId: t.state().native_session_id, pid: process.pid }));
    await t.send('next');
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.close).toHaveBeenCalledOnce();
    expect(t.state().writer_mode).toBe('attached');
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.messages().find((m) => m.text === 'next')?.status).toBe('queued');
  } finally {
    vi.useRealTimers();
    await t.stop();
  }
});
test('an unpasted handoff survives restart and does not open a managed writer', async ({ f }) => {
  const t = await terminalFixture(f, 'pi');
  try {
    await t.handoff();
    await t.send('queued before restart');
    const native = t.state().native_session_id;
    await t.app.close();
    const { createServer } = await import('../src/http/app.js');
    const { adapters } = await import('../src/agents/registry.js');
    const restarted = await createServer(f.env, { adapters: { ...adapters, pi: { ...adapters.pi, open: t.open } } });
    try {
      restarted.recoverQueued();
      const snapshot = await restarted.app.inject({
        url: `/api/works/${t.id}`,
        headers: { host, cookie: `sakkan=${f.cookie}` },
      });
      expect(snapshot.json().sessions[0]).toMatchObject({ writer_mode: 'attached', native_session_id: native });
      expect(t.open).not.toHaveBeenCalled();
    } finally {
      await restarted.app.close();
    }
  } finally {
    await t.stop();
  }
});
test('live external Claude pid attaches without handoff; dead or managed pid is ignored; closing drains queued work', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'claude-code');
  try {
    const sessionId = randomUUID();
    saveNativeSession(t.h, t.session.id, sessionId);
    const dir = join(t.config, 'sessions');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'fake.json');
    const entry = (pid: number) => writeFileSync(file, JSON.stringify({ sessionId, pid, entrypoint: 'sdk-cli' }));
    entry(2147483647);
    expect(claudeOccupied(sessionId, new Set())).toBe(false);
    entry(process.pid);
    expect(claudeOccupied(sessionId, new Set([process.pid]))).toBe(false);
    expect(claudeOccupied(randomUUID(), new Set())).toBe(false);
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    await t.send('held');
    expect(t.state().writer_mode).toBe('attached');
    expect(t.open).not.toHaveBeenCalled();
    expect(t.messages()[0].status).toBe('queued');
    unlinkSync(file);
    await vi.advanceTimersByTimeAsync(2001);
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.open.mock.calls[0][0].nativeSessionId).toBe(sessionId);
    t.done();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.state().writer_mode).toBe('idle');
    expect(t.messages()[0].status).toBe('resolved');
  } finally {
    vi.useRealTimers();
    await t.stop();
  }
});
