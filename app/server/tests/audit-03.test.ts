import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { expect, it, vi, afterEach } from 'vitest';
import type { AgentContext } from '../src/agents/adapter.js';
import { ModelDefaultUnavailable } from '../src/agents/model-control.js';
import { piAdapter } from '../src/agents/pi.js';
import managedPi, { forkCommandEnv, missingPosition, positionStatus } from '../src/agents/pi-fork.js';
import { mcpEnv } from '../src/agents/pi-extension.js';
import { deferred } from './agent-fixture.js';
import { startChild } from '../src/platform/agent-process.js';

// This transport keeps the real line parser, request ids, and stream drain but
// lets tests control the exact order of stdout, process exit, and UI answers.
vi.mock('../src/platform/agent-process.js', () => ({ startChild: vi.fn(), closeChild: vi.fn(async () => {}) }));
const adapter = piAdapter(() => ({ command: 'fake', args: [] }));
const source = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url)); // readable stand-in, not executed
const input = { text: 'hello', images: [] };
const context = () => ({
  cwd: import.meta.dirname,
  nativeSessionId: source,
  ask: vi.fn<AgentContext['ask']>(async () => null),
  onExit: vi.fn(),
  onSessionId: vi.fn(),
  onNativePosition: vi.fn(),
  onSessionWarning: vi.fn(),
  onSessionReset: vi.fn(),
  mcp: { url: 'fixture', token: '' },
});
const ref = () => ({
  cwd: import.meta.dirname,
  directory: import.meta.dirname,
  nativeSessionId: source,
  fresh: false,
  heartbeat: 0,
  model: null,
  effort: null,
});
type Command = {
  type: string;
  id: string;
  since?: string;
  message?: string;
  provider?: string;
  modelId?: string;
  level?: string;
  confirmed?: boolean;
};
function peer(initialNative = source) {
  const child = new EventEmitter();
  const stdout = new PassThrough();
  const send = (e: object) => stdout.write(JSON.stringify(e) + '\n');
  const success = (cmd: Command, data: object = {}) => send({ type: 'response', id: cmd.id, success: true, data });
  const end = () => {
    stdout.end();
    child.emit('close', 0);
  };
  let native = initialNative,
    model = 'old',
    effort = 'high';
  const status = (leafId: unknown, session = native) =>
    send({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: positionStatus,
      statusText: JSON.stringify({ session, leafId }),
    });
  const received: Command[] = [];
  const handle: { command(cmd: Command): void } = {
    command(cmd: Command) {
      switch (cmd.type) {
        case 'get_state':
          return success(cmd, {
            sessionFile: native,
            model: { provider: 'fixture', id: model, name: model },
            thinkingLevel: effort,
          });
        case 'set_model':
          model = cmd.modelId!;
          return success(cmd);
        case 'set_thinking_level':
          effort = cmd.level!;
          return success(cmd);
        default:
          throw Error('unexpected RPC ' + cmd.type);
      }
    },
  };
  const stdin = new Writable({
    write(chunk, _enc, done) {
      const cmd = JSON.parse(String(chunk));
      received.push(cmd);
      handle.command(cmd);
      done();
    },
  });
  const attach = (args: string[]) => {
    const target = args.indexOf('--model');
    if (args.includes('--no-session')) {
      model = target < 0 ? 'base' : args[target + 1].split('/')[1];
      effort = model === 'base' ? 'medium' : 'low';
    }
    return Object.assign(child, { stdout, stdin }) as unknown as ReturnType<typeof startChild>;
  };
  const branch = (cmd: Command, report = true) => {
    native = 'copy.jsonl';
    if (report) status('checkpoint');
    success(cmd, cmd.type === 'prompt' ? { disposition: 'handled' } : { cancelled: false });
  };
  return { child, stdout, send, status, success, branch, end, received, attach, handle };
}
function mockPi() {
  const main = peer();
  const fallback = peer('fallback.jsonl');
  const probe = peer();
  let mainCalls = 0;
  vi.mocked(startChild).mockImplementation((_command, args) => {
    if (args.includes('--no-session')) return probe.attach(args);
    return (mainCalls++ === 0 ? main : fallback).attach(args);
  });
  return { main, fallback, probe };
}
function intercept(p: ReturnType<typeof peer>, handler: (cmd: Command) => boolean) {
  const fallback = p.handle.command;
  p.handle.command = (cmd) => {
    if (!handler(cmd)) fallback(cmd);
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each(['managed', 'terminal'])(
  '027: %s never clones a missing or abandoned checkpoint and falls back to fresh',
  async (route) => {
    for (const branch of ['missing', 'other branch']) {
      const { main, fallback } = mockPi();
      intercept(main, (cmd) => {
        if (cmd.type !== 'get_entries') return false;
        expect(cmd.since).toBe('checkpoint');
        if (branch === 'missing')
          main.send({ type: 'response', id: cmd.id, success: false, error: 'Entry not found: checkpoint' });
        else
          main.success(cmd, {
            leafId: 'other',
            entries: [
              {
                id: 'other',
                parentId: 'unrelated',
                type: 'message',
                message: { role: 'assistant' },
              },
            ],
          });
        return true;
      });
      const ctx = { ...context(), forkPending: true, nativePosition: 'checkpoint' };
      if (route === 'managed') {
        const proc = await adapter.open(ctx);
        expect(proc.nativeSessionId).toBe('fallback.jsonl');
        expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('fallback.jsonl');
        expect(ctx.onNativePosition).toHaveBeenCalledWith('fallback.jsonl', null);
        await proc.close();
        fallback.end();
      } else {
        await adapter.prepareTerminalFork!(ctx);
        expect(ctx.onSessionId).not.toHaveBeenCalled();
        expect(ctx.onSessionReset).toHaveBeenCalledOnce();
      }
      expect(ctx.onSessionWarning).toHaveBeenCalledExactlyOnceWith(
        '未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。',
      );
      expect(main.received.map((c) => c.type)).toEqual(['get_state', 'get_entries']);
      main.end();
    }
  },
);
it('027: forks immediately before the user on the active branch, not the first user in append order', async () => {
  const { main } = mockPi();
  const ctx = { ...context(), forkPending: true, nativePosition: 'checkpoint' };
  intercept(main, (c) => {
    if (c.type === 'get_entries') {
      main.success(c, {
        leafId: 'tip',
        entries: [
          { id: 'abandoned', parentId: 'checkpoint', type: 'message', message: { role: 'user' } },
          { id: 'active', parentId: 'checkpoint', type: 'message', message: { role: 'user' } },
          { id: 'tip', parentId: 'active', type: 'message', message: { role: 'assistant' } },
        ],
      });
      return true;
    }
    if (c.type === 'fork') {
      main.branch(c, false); // no fresh leaf: keep the proven cutoff even as the ID changes
      return true;
    }
    return false;
  });
  await adapter.prepareTerminalFork!(ctx);
  expect(main.received).toContainEqual(expect.objectContaining({ type: 'fork', entryId: 'active' }));
  expect(ctx.onSessionId).toHaveBeenCalledWith('copy.jsonl');
  expect(ctx.onNativePosition).toHaveBeenCalledWith('copy.jsonl', 'checkpoint');
  main.end();
});
it.each([true, false])(
  '027: handles an intervening setting entry only with a registered exact-fork command (available=%s)',
  async (available) => {
    const { main } = mockPi();
    const ctx = { ...context(), forkPending: true, nativePosition: 'checkpoint' };
    intercept(main, (c) => {
      const name = vi.mocked(startChild).mock.calls[0][3]?.[forkCommandEnv];
      if (c.type === 'get_entries') {
        main.success(c, {
          leafId: 'settings',
          entries: [{ id: 'settings', parentId: 'checkpoint', type: 'model_change' }],
        });
        return true;
      }
      if (c.type === 'get_commands') {
        main.success(c, { commands: available ? [{ name, source: 'extension' }] : [] });
        return true;
      }
      if (c.type === 'prompt') {
        expect(c.message).toBe(`/${name} checkpoint`);
        main.branch(c);
        return true;
      }
      return false;
    });
    const done = adapter.prepareTerminalFork!(ctx);
    if (available) {
      await done;
      expect(ctx.onSessionId).toHaveBeenCalledWith('copy.jsonl');
    } else {
      await done;
      expect(ctx.onSessionId).not.toHaveBeenCalled();
      expect(ctx.onSessionReset).toHaveBeenCalledOnce();
      expect(ctx.onSessionWarning).toHaveBeenCalledExactlyOnceWith(
        '未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。',
      );
      expect(main.received.map((c) => c.type)).not.toContain('prompt');
    }
    main.end();
  },
);
it('029: managed resume and fork fall back cleanly when file is gone; handoff command refuses missing file', async () => {
  const { main } = mockPi();
  const resumeCtx = { ...context(), nativeSessionId: 'missing-fixture.jsonl' };
  const proc = await adapter.open(resumeCtx);
  expect(startChild).toHaveBeenCalledTimes(1);
  expect(vi.mocked(startChild).mock.calls[0][1]).not.toContain('--session');
  expect(resumeCtx.onSessionId).toHaveBeenCalledExactlyOnceWith(source);
  expect(resumeCtx.onSessionWarning).toHaveBeenCalledExactlyOnceWith(
    '未能接續先前的對話紀錄，已改開新對話繼續處理畫布。',
  );
  await proc.close();
  main.end();

  const forkCtx = { ...context(), nativeSessionId: 'missing-fixture.jsonl', forkPending: true };
  await adapter.prepareTerminalFork!(forkCtx);
  expect(startChild).toHaveBeenCalledTimes(1);
  expect(forkCtx.onSessionId).not.toHaveBeenCalled();
  expect(forkCtx.onSessionReset).toHaveBeenCalledOnce();
  expect(forkCtx.onSessionWarning).toHaveBeenCalledExactlyOnceWith(
    '未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。',
  );

  await expect(
    adapter.prepareTerminalCommand({ ...ref(), nativeSessionId: resumeCtx.nativeSessionId }),
  ).rejects.toThrow('從備份恢復');
});
it('029: a new handoff may reserve an id; resume uses lookup rather than creating a missing UUID', async () => {
  const r = { ...ref(), nativeSessionId: 'aaaaaa00-0000-0000-0000-000000000000' };
  expect(await adapter.prepareTerminalCommand({ ...r, fresh: true })).toContain('--session-id');
  expect(await adapter.prepareTerminalCommand({ ...r, model: 'fixture/base', effort: 'low' })).toContain("--session '");
  expect(startChild).not.toHaveBeenCalled();
});
it.each([
  [null, null, 'base', 'medium'],
  ['fixture/think', null, 'think', 'low'],
  [null, 'high', 'base', 'high'],
] as const)('032: correct handoff flags after clearing model=%s effort=%s', async (model, effort, target, level) => {
  const { probe } = mockPi();
  const command = await adapter.prepareTerminalCommand({ ...ref(), model, effort });
  expect(command).toContain(`--model 'fixture/${target}' --thinking '${level}'`);
  expect(vi.mocked(startChild).mock.calls[0][1]).toContain('--no-session');
  expect(probe.received.map((c) => c.type)).toEqual(['get_state']);
  probe.end();
});
it('032/033: an unreadable default stops both resume and handoff; neither prompts the stale model', async () => {
  const ctx = context();
  for (const defaultModel of [
    async () => undefined,
    async () => {
      throw Error('offline');
    },
  ]) {
    const { main } = mockPi();
    await expect(adapter.open({ ...ctx, defaultModel })).rejects.toBeInstanceOf(ModelDefaultUnavailable);
    expect(main.received.map((c) => c.type)).toEqual(['get_state']);
    main.end();
  }
  const { probe } = mockPi();
  intercept(probe, (c) => {
    probe.success(c, {});
    return true;
  });
  await expect(adapter.prepareTerminalCommand(ref())).rejects.toBeInstanceOf(ModelDefaultUnavailable);
  expect(ctx.onSessionId).not.toHaveBeenCalled();
  probe.end();
});
it('033: clears just the old thinking override on the selected nondefault model', async () => {
  const { main, probe } = mockPi();
  const p = await adapter.open({ ...context(), modelChoice: { model: 'fixture/old', effort: null } });
  expect(main.received).toContainEqual(expect.objectContaining({ type: 'set_thinking_level', level: 'low' }));
  expect(main.received.map((c) => c.type)).not.toContain('set_model');
  expect(p.modelWarning).toBeUndefined();
  await p.close();
  main.end();
  probe.end();
});
it.each(['fork', 'clone'])('034: %s excludes the time spent waiting for an answer', async (type) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { main } = mockPi();
  const ctx = context();
  const asked = deferred<void>();
  const answer = deferred<string>();
  ctx.ask.mockImplementation(() => {
    asked.resolve();
    return answer.promise;
  });
  let request: Command;
  intercept(main, (c) => {
    if (c.type === 'get_entries') {
      main.success(c, {
        leafId: 'user',
        entries: [{ id: 'user', parentId: 'saved', type: 'message', message: { role: 'user' } }],
      });
      return true;
    }
    if (c.type === type) {
      request = c;
      main.send({ type: 'extension_ui_request', method: 'confirm', id: 'question', title: 'Fork?' });
      return true;
    }
    if (c.type === 'extension_ui_response') {
      expect(c.confirmed).toBe(true);
      main.branch(request);
      return true;
    }
    return false;
  });
  const done = adapter.prepareTerminalFork!({ ...ctx, nativePosition: type === 'fork' ? 'saved' : null });
  const result = done.then(
    () => true,
    () => false,
  );
  await asked.promise;
  await vi.advanceTimersByTimeAsync(60000);
  expect(ctx.onExit).not.toHaveBeenCalled();
  answer.resolve('yes');
  expect(await result).toBe(true);
  expect(ctx.onSessionId).toHaveBeenCalledOnce();
  main.end();
});
it('034: a silent fork with no question still has a protocol deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { main } = mockPi();
  const seen = deferred<void>();
  intercept(main, (c) => {
    if (c.type !== 'clone') return false;
    seen.resolve();
    return true;
  });
  const ctx = context();
  const done = adapter.prepareTerminalFork!(ctx);
  await seen.promise;
  await vi.advanceTimersByTimeAsync(10001);
  await done;
  expect(ctx.onSessionId).not.toHaveBeenCalled();
  expect(ctx.onSessionReset).toHaveBeenCalledOnce();
  expect(ctx.onSessionWarning).toHaveBeenCalledExactlyOnceWith('未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。');
  main.end();
});
it('027/035: managed extension reads the current leaf and accepts an exact fork only on the active branch', async () => {
  vi.stubEnv(mcpEnv.url, 'fixture');
  vi.stubEnv(mcpEnv.token, 'fixture');
  const on = vi.fn();
  const command = vi.fn();
  vi.stubEnv(forkCommandEnv, 'test-fork');
  managedPi({ registerMcpServer: vi.fn(), on, registerCommand: command });
  expect(command.mock.calls[0][0]).toBe('test-fork');
  const fork = vi.fn(async () => ({ cancelled: false }));
  const forkCtx = { sessionManager: { getBranch: () => [{ id: 'saved' }, { id: 'settings' }] }, fork };
  const { handler } = command.mock.calls[0][1];
  await expect(handler('elsewhere', forkCtx)).rejects.toThrow(missingPosition);
  expect(fork).not.toHaveBeenCalled();
  await handler('saved', forkCtx);
  expect(fork).toHaveBeenCalledWith('saved', { position: 'at' });
  expect(on.mock.calls.map(([event]) => event)).toEqual(['session_start', 'agent_settled']);
  const setStatus = vi.fn(),
    getLeafId = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce('last');
  const ctx = { sessionManager: { getSessionFile: () => source, getLeafId }, ui: { setStatus } };
  for (const [, fn] of on.mock.calls) fn({}, ctx);
  expect(setStatus.mock.calls).toEqual(
    [null, 'last'].map((leafId) => [positionStatus, JSON.stringify({ session: source, leafId })]),
  );
});
it('035: missing, malformed, and wrong-session leaf reports retain the checkpoint; explicitly empty clears it', async () => {
  const { main } = mockPi();
  const ctx = { ...context(), modelChoice: { model: 'fixture/old', effort: 'high' } };
  let report = () => {};
  intercept(main, (c) => {
    if (c.type !== 'prompt') return false;
    main.success(c, { disposition: 'started' });
    report();
    main.send({ type: 'agent_settled' });
    return true;
  });
  const p = await adapter.open(ctx);
  for (report of [
    () => main.status('last'),
    () => {},
    () => main.status(17),
    () => main.status(null, 'elsewhere'),
    () => main.status(null),
  ])
    await p.run(input);
  expect(ctx.onNativePosition.mock.calls).toEqual([
    [source, 'last'],
    [source, null],
  ]);
  expect(main.received.map((c) => c.type)).not.toContain('get_entries');
  await p.close();
  main.end();
});
it.each([true, false])('036: exit cannot cut off trailing stdout (settled=%s)', async (settled) => {
  const { main } = mockPi();
  const ctx = { ...context(), modelChoice: { model: 'fixture/old', effort: 'high' } };
  intercept(main, (c) => {
    if (c.type !== 'prompt') return false;
    main.child.emit('exit', 0);
    main.success(c, { disposition: 'started' });
    main.send({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'last answer' }] },
    });
    if (settled) main.stdout.write(JSON.stringify({ type: 'agent_settled' })); // unterminated last line
    main.end();
    return true;
  });
  const p = await adapter.open(ctx);
  const result = await p.run(input);
  expect(result).toMatchObject(settled ? { ok: true, text: 'last answer' } : { ok: false, error: 'pi 程序已結束' });
  await p.close();
});
