import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ulid } from 'ulid';
import type { BuiltinAgentKind, CanvasEvent } from '@sakkan/shared';
import { AgentRunner } from '../src/agents/runner.js';
import { TerminalOwner } from '../src/agents/terminal-owner.js';
import { terminalFeedback } from '../src/agents/terminal-feedback.js';
import type { AgentAdapter, TerminalRef } from '../src/agents/adapter.js';
import { adapters } from '../src/agents/registry.js';
import { createAgent, createSession, getSession, saveNativeSession, sessionWriter } from '../src/db/agents.js';
import { createMessage, threadSummaries } from '../src/db/discussion.js';
import { resolveMessages } from '../src/db/feedback.js';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { deferred } from './agent-fixture.js';

// These are owner/runner tests, not an MCP server; only the URL builder is used.
vi.mock('../src/mcp/route.js', () => ({
  agentMcpPath: (work: string, agent: string) => `/mcp/works/${work}/agents/${agent}`,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fixture() {
  const parent = process.env.SAKKAN_TEST_TMP || tmpdir();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'owner-'));
  const works = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: dir });
  const command = vi.fn((ref: TerminalRef) => `fixture ${ref.nativeSessionId}`);
  const prepareTerminalCommand = async (ref: TerminalRef) => command(ref);
  const pid = vi.fn(async (_ref: TerminalRef) => false);
  const heartbeat = vi.fn((ref: TerminalRef) => adapters.pi.terminalOccupied(ref));
  const registry = {
    ...adapters,
    pi: { ...adapters.pi, prepareTerminalCommand, terminalCommand: command, terminalOccupied: heartbeat },
    'claude-code': { ...adapters['claude-code'], terminalCommand: command, terminalOccupied: pid },
  };
  const stop = vi.fn(async (_h: WorkHandle, _id: string) => {});
  const wake = vi.fn();
  const owner = new TerminalOwner(registry, dir, '', () => false, stop, wake);
  const clean: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    try {
      for (const close of clean) await close();
      await owner.close();
    } finally {
      works.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const work = () => works.get(works.create().id);
  function session(kind: BuiltinAgentKind = 'pi', h = work()) {
    const agent = createAgent(h, { kind, name: kind }),
      { id } = createSession(h, agent.id);
    return {
      h,
      id,
      agent,
      state: () => h.db.prepare('SELECT * FROM terminal_state WHERE session_id=?').get(id),
      writer: () => getSession(h, id).writer_mode,
      send: (text: string) =>
        createMessage(h, { text, session_id: id, selections: [], client_key: ulid(), anchor_x: 0, anchor_y: 0 }),
    };
  }
  return { dir, works, registry, command, pid, heartbeat, owner, wake, stop, clean, session };
}

it('038: reclaim interrupts every message in the lost batch before deleting state and never requeues it', async () => {
  const f = fixture(),
    s = f.session();
  saveNativeSession(s.h, s.id, 'native');
  await f.owner.attach(s.h, s.id, true);
  const a = await s.send('first'),
    b = await s.send('second');
  const batch = (await terminalFeedback(s.h, s.id, { cursor: 'start', text: '' }, true))!;
  await terminalFeedback(
    s.h,
    s.id,
    { cursor: 'start', text: '', delivery: { batch_id: batch.batch_id, status: 'accepted' } },
    true,
  );
  resolveMessages(s.h, `agent:${s.agent.id}`, [a.message.id]); // A tool resolved it before the terminal disappeared.
  const events: CanvasEvent[] = [];
  s.h.observe((e) => {
    if (e.type === 'message.status') expect(s.state()).toBeDefined();
    events.push(e);
  });
  s.h.db.prepare('UPDATE terminal_state SET heartbeat=0 WHERE session_id=?').run(s.id);
  expect(await f.owner.occupied(s.h, s.id)).toBe(false);
  expect(s.writer()).toBe('idle');
  expect(s.state()).toBeUndefined();
  const messages = s.h.db.prepare('SELECT id,text,status,author FROM messages ORDER BY rowid').all();
  expect(messages.map((m) => m.status)).toEqual(['claimed', 'claimed', null, null]);
  expect(messages.filter((m) => m.author === 'Sakkan').map((m) => m.text)).toEqual([
    '這則留言沒有完成：Sakkan 和終端失去了連線。',
    '這則留言沒有完成：Sakkan 和終端失去了連線。',
  ]);
  for (const id of [a.message.id, b.message.id]) {
    expect(s.h.db.prepare('SELECT 1 FROM interrupted_messages WHERE input_id=?').get(id)).toBeDefined();
    expect(
      events.filter((e) => e.type === 'message.status' && e.payload.id === id && e.payload.status === 'claimed'),
    ).toHaveLength(1);
  }
  expect(threadSummaries(s.h)[0].state).not.toBe('working');
  expect(events.some((e) => e.type === 'thread.updated' && e.payload.working_since === null)).toBe(true);
  const count = events.length;
  await f.owner.occupied(s.h, s.id);
  expect(events).toHaveLength(count);
});

it.each(['pi', 'claude-code'] as const)(
  '040: %s reservation can be copied until a live terminal is detected',
  async (kind) => {
    const f = fixture(),
      s = f.session(kind);
    const command = await f.owner.handoff(s.h, s.id);
    expect(await f.owner.handoff(s.h, s.id)).toEqual(command);
    if (kind === 'pi') await f.owner.attach(s.h, s.id, true);
    else f.pid.mockResolvedValue(true);
    expect(s.state()?.message_ids_json).toBeNull();
    await expect(f.owner.handoff(s.h, s.id)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('已有終端'),
    });
    expect(f.command).toHaveBeenCalledTimes(2);
    expect(s.state()?.deadline).toBe(0);
    expect(s.writer()).toBe('attached');
    expect(f.wake).not.toHaveBeenCalled();
  },
);

it('040: a hook arriving during a pending negative probe also prevents the second command', async () => {
  const f = fixture(),
    s = f.session('claude-code');
  saveNativeSession(s.h, s.id, 'native');
  const started = deferred<void>(),
    probe = deferred<boolean>();
  f.pid.mockImplementation(() => {
    started.resolve();
    return probe.promise;
  });
  const request = f.owner.handoff(s.h, s.id);
  await started.promise;
  await f.owner.attach(s.h, s.id);
  probe.resolve(false);
  await expect(request).rejects.toMatchObject({ statusCode: 409 });
  expect(f.command).not.toHaveBeenCalled();
  expect(f.wake).not.toHaveBeenCalled();
});

it.each(['missing session', 'failed probe'])(
  '046: %s cannot starve the following work on repeated polls',
  async (failure) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const f = fixture(),
      bad = f.session('claude-code'),
      good = f.session();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveNativeSession(bad.h, bad.id, 'bad');
    f.owner.watch(bad.h, bad.id);
    if (failure === 'missing session') bad.h.db.prepare('DELETE FROM sessions WHERE id=?').run(bad.id);
    else f.pid.mockRejectedValue(Error('fixture probe error'));
    for (let tick = 1; tick <= 2; tick++) {
      sessionWriter(good.h, good.id, 'attached', 'native');
      f.owner.watch(good.h, good.id);
      await vi.advanceTimersByTimeAsync(2000);
      expect(good.writer()).toBe('idle');
      expect(f.wake).toHaveBeenCalledTimes(tick);
      expect(f.wake).toHaveBeenLastCalledWith(good.h, good.id);
    }
  },
);

it('047: restoration re-registers native handoff sessions in this work after polling discarded the archive', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const f = fixture(),
    s = f.session(),
    claude = f.session('claude-code', s.h),
    noNative = f.session('pi', s.h);
  const codex = f.session('codex', s.h),
    other = f.session();
  for (const item of [s, claude, codex, other]) sessionWriter(item.h, item.id, 'attached', item.id);
  await s.send('already queued');
  f.owner.watch(s.h, s.id);
  s.h.db.prepare('UPDATE works SET archived_at=?').run(new Date().toISOString());
  await vi.advanceTimersByTimeAsync(2000);
  s.h.db.exec('UPDATE works SET archived_at=NULL');
  await vi.advanceTimersByTimeAsync(2000);
  expect(s.writer()).toBe('attached');
  expect(f.wake).not.toHaveBeenCalled();
  f.owner.watchRestored(s.h); // 25's restore-event handler calls this entry point.
  await vi.advanceTimersByTimeAsync(2000);
  expect([s.writer(), claude.writer(), codex.writer(), other.writer()]).toEqual([
    'idle',
    'idle',
    'attached',
    'attached',
  ]);
  expect(f.wake.mock.calls.map(([, id]) => id).sort()).toEqual([s.id, claude.id].sort());
  expect(f.heartbeat.mock.calls.map(([ref]) => ref.nativeSessionId)).toEqual([s.id]);
  expect(getSession(s.h, noNative.id).native_session_id).toBeNull();
});

it('048: the timeout fails without transferring ownership and wakes only after stop has settled', async () => {
  vi.useFakeTimers();
  const f = fixture(),
    s = f.session();
  const closing = deferred<void>();
  f.stop.mockReturnValueOnce(closing.promise);
  const response = expect(f.owner.handoff(s.h, s.id)).rejects.toMatchObject({ statusCode: 503 });
  await vi.advanceTimersByTimeAsync(10000);
  await response;
  expect(s.writer()).toBe('idle');
  expect(f.wake).not.toHaveBeenCalled();
  closing.resolve();
  await closing.promise;
  expect(f.wake).toHaveBeenCalledOnce();
  expect(f.wake).toHaveBeenCalledWith(s.h, s.id);
});

it('048: a failing fork preserves its pending native id and releases preparation before waking the runner', async () => {
  const f = fixture(),
    s = f.session();
  saveNativeSession(s.h, s.id, 'original');
  s.h.db.prepare('UPDATE sessions SET fork_pending=1 WHERE id=?').run(s.id);
  f.registry.pi.prepareTerminalFork = vi.fn(async () => {
    throw Error('fixture fork failure');
  });
  let occupied: Promise<boolean> | undefined;
  f.wake.mockImplementation(() => {
    occupied = f.owner.occupied(s.h, s.id);
  });
  await expect(f.owner.handoff(s.h, s.id)).rejects.toThrow('fixture fork failure');
  expect(f.wake).toHaveBeenCalledOnce();
  expect(await occupied).toBe(false);
  expect(s.h.db.prepare('SELECT native_session_id,fork_pending FROM sessions WHERE id=?').get(s.id)).toMatchObject({
    native_session_id: 'original',
    fork_pending: 1,
  });
  expect(f.command).not.toHaveBeenCalled();
});

it.each(['write files', 'build command'])(
  '048: failing to %s after an idle child closes automatically drains a queued message',
  async (failure) => {
    const f = fixture(),
      s = f.session('claude-code');
    const closing = deferred<void>(),
      allowClose = deferred<void>();
    const run = vi.fn(async () => ({ ok: true, text: 'fixture reply' }));
    const close = vi
      .fn(async () => {})
      .mockImplementationOnce(async () => {
        closing.resolve();
        await allowClose.promise;
      });
    const open = vi.fn<AgentAdapter['open']>(async (ctx) => {
      ctx.onSessionId('native');
      return { nativeSessionId: 'native', applyModel: async () => {}, run, close, interrupt: async () => {} };
    });
    const runner = new AgentRunner(
      f.works,
      { ...f.registry, 'claude-code': { ...f.registry['claude-code'], open } },
      '',
    );
    f.clean.push(async () => {
      allowClose.resolve();
      await runner.close();
    });
    const first = await s.send('first');
    const status = (id: string) => s.h.db.prepare('SELECT status FROM messages WHERE id=?').get(id)?.status;
    runner.wake(s.h, s.id);
    await vi.waitFor(() => expect(status(first.message.id)).toBe('resolved'));
    if (failure === 'write files') writeFileSync(join(f.dir, 'agents'), 'not a directory');
    else
      f.command.mockImplementation(() => {
        throw Error('fixture command error');
      });
    const handoff = runner.terminal.handoff(s.h, s.id);
    await closing.promise;
    const second = await s.send('queued while stopping');
    runner.wake(s.h, s.id);
    expect(status(second.message.id)).toBe('queued');
    allowClose.resolve();
    await expect(handoff).rejects.toThrow();
    await vi.waitFor(() => expect(status(second.message.id)).toBe('resolved'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(s.writer()).toBe('idle');
    expect(s.state()).toBeUndefined();
  },
);
