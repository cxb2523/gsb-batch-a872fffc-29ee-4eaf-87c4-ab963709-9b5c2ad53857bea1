import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { Browser } from 'playwright-core';
import { ulid } from 'ulid';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentContext } from '../src/agents/adapter.js';
import { acpAdapter } from '../src/agents/acp.js';
import { AcpModels, type ModelState } from '../src/agents/acp-models.js';
import { transcriptTail } from '../src/agents/claude-transcript.js';
import { ModelCache } from '../src/agents/model-cache.js';
import { adapters } from '../src/agents/registry.js';
import { getTerminalBatch, terminalFeedback } from '../src/agents/terminal-feedback.js';
import { TerminalOwner } from '../src/agents/terminal-owner.js';
import * as processApi from '../src/platform/agent-process.js';
import { createAgent, createSession, sessionWriter } from '../src/db/agents.js';
import { createItem, placeItem } from '../src/db/canvas.js';
import { createMessage } from '../src/db/discussion.js';
import { importMedia } from '../src/mcp/media-input.js';
import { snapshotBrowser } from '../src/snapshots/chrome.js';
import { SnapshotQueue, type SnapshotBrowser } from '../src/snapshots/queue.js';
import { deferred } from './agent-fixture.js';
import { png, screenshot } from './discussion-fixture.js';
import { test, type TestEnv } from './fixture.js';
import { placePage } from './page-fixture.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fakeAcp(caps: object, onLoad?: (cursor: (id: string, fork?: boolean) => void) => Promise<void>) {
  const methods: string[] = [];
  vi.spyOn(processApi, 'startChild').mockImplementation(() => {
    const stdin = new PassThrough(),
      stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout });
    const send = (message: object) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const notify = (update: object) => send({ method: 'session/update', params: { sessionId: 's', update } });
    const cursor = (id: string, fork?: boolean) =>
      notify({
        sessionUpdate: 'cursor_update',
        cursorId: id,
        ...(fork !== undefined && { capabilities: fork ? { fork: {} } : null }),
      });
    stdin.on('data', async (chunk) => {
      const { id, method } = JSON.parse(String(chunk));
      methods.push(method);
      let result = {};
      if (method === 'initialize')
        result = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: caps } };
      if (method === 'session/new') {
        cursor('prior', true);
        cursor('tip', true);
        cursor('prior', true);
        notify({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'draw', description: '' }] });
        result = { sessionId: 's' };
      }
      if (method === 'session/load') await onLoad?.(cursor);
      if (method === 'session/prompt') {
        cursor('old', true);
        cursor('new', true);
        cursor('old', true);
        cursor('older');
        cursor('last', true);
        cursor('older', true);
        cursor('last', false);
        cursor('older', false);
        cursor('new', false);
        result = { stopReason: 'end_turn' };
      }
      send({ id, result });
    });
    return child as unknown as ReturnType<typeof processApi.startChild>;
  });
  vi.spyOn(processApi, 'closeChild').mockImplementation(async (child) => {
    child.stdin.end();
    (child.stdout as PassThrough).end();
  });
  const adapter = acpAdapter({ kind: 'agy', command: 'fixture', args: [] }, () => ({ command: 'fixture', args: [] }));
  const context: AgentContext = {
    cwd: process.cwd(),
    mcp: { url: 'http://localhost/fixture', token: 'fixture' },
    nativeSessionId: 's',
    nativePosition: 'saved',
    onSessionId: vi.fn(),
    onNativePosition: vi.fn(),
    onExit() {},
    ask: async () => null,
  };
  return { methods, adapter, context };
}

it('010/013: load survives a long replay and preserves both the restored and newest eligible cursor', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const entered = deferred<void>(),
    release = deferred<void>();
  const { adapter, context } = fakeAcp({ close: {} }, async (cursor) => {
    cursor('old', true);
    cursor('saved');
    entered.resolve();
    await release.promise;
  });
  const opening = adapter.open(context);
  await entered.promise;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(context.onNativePosition).not.toHaveBeenCalled();
  release.resolve();
  const proc = await opening;
  try {
    expect(await proc.run({ text: 'draw', images: [] })).toMatchObject({ ok: true });
    expect(vi.mocked(context.onNativePosition!).mock.calls.map(([, id]) => id)).toEqual([
      'new',
      'last',
      'older',
      'new',
      'saved',
    ]);
  } finally {
    await proc.close();
  }
});

it('013: buffers pre-response cursors and publishes only the final checkpoint after the session ID', async () => {
  const { adapter, context } = fakeAcp({ close: {} });
  const recorded: string[] = [];
  const proc = await adapter.open({
    ...context,
    nativeSessionId: null,
    onSessionId: (id) => recorded.push(id),
    onNativePosition: (id, cursor) => recorded.push(`${id}:${cursor}`),
  });
  try {
    expect(recorded).toEqual(['s', 's:tip']);
  } finally {
    await proc.close();
  }
});

it.each([false, true])(
  '014: deletes both kinds of probe and preserves managed sessions with close=%s',
  async (close) => {
    const { adapter, methods, context } = fakeAcp({ delete: {}, ...(close && { close: {} }) });
    await adapter.listModels(context);
    expect((await adapter.listCommands!(context)).commands.map((c) => c.name)).toEqual(['draw']);
    await (await adapter.open(context)).close();
    expect(methods.filter((m) => m === 'session/delete' || m === 'session/close')).toEqual([
      'session/delete',
      'session/delete',
      ...(close ? ['session/close'] : []),
    ]);
  },
);

it.each([false, true])('012: legacy model selection with effort-only config=%s', async (mixed) => {
  const configOptions: ModelState['configOptions'] = mixed
    ? [
        {
          id: 'level',
          name: 'Level',
          type: 'select',
          category: 'thought_level',
          currentValue: 'high',
          options: [{ name: 'High', value: 'high' }],
        },
      ]
    : [];
  const setLegacy = vi.fn(async () => {});
  const models = new AcpModels(vi.fn(), setLegacy);
  models.update(
    {
      configOptions,
      models: {
        currentModelId: 'a',
        availableModels: [
          { modelId: 'a', name: 'A' },
          { modelId: 'b', name: 'B' },
        ],
      },
    },
    true,
  );
  expect(models.catalog().current).toEqual({ model: 'a', effort: mixed ? 'high' : null });
  expect(models.catalog().models.map((m) => m.id)).toEqual(['a', 'b']);
  await models.apply({ model: 'b', effort: null });
  await models.apply({ model: null, effort: null });
  expect(setLegacy.mock.calls).toEqual([['b'], ['a']]);
});

function transcripts(f: TestEnv) {
  vi.stubEnv('CLAUDE_CONFIG_DIR', f.dir);
  const project = join(f.dir, 'projects', 'fixture');
  mkdirSync(project, { recursive: true });
  return () => {
    const session = randomUUID(),
      path = join(project, session + '.jsonl');
    const line = (uuid: string, text = uuid) =>
      JSON.stringify({ type: 'assistant', uuid, sessionId: session, parentUuid: null, message: { content: text } });
    return { path, line, read: () => transcriptTail(path, session) };
  };
}

test('020: appends start at the cached byte offset, incomplete tails, truncation and replacements force full scans', async ({
  f,
}) => {
  const { path, line, read } = transcripts(f)();
  const prefix = line('one', '畫'.repeat(24000) + '\u2028tail');
  writeFileSync(path, prefix + '\r\n');
  const parse = vi.spyOn(JSON, 'parse');
  expect((await read()).end?.cursor).toBe('one');
  parse.mockClear();
  appendFileSync(path, line('two') + '\n');
  expect((await read()).position).toBe('two');
  expect(parse.mock.calls.map(([row]) => row.trim())).toEqual([line('two')]);
  appendFileSync(path, line('three'));
  expect(await read()).toEqual({ end: undefined, position: 'two' });
  appendFileSync(path, '\n');
  parse.mockClear();
  expect((await read()).position).toBe('three');
  expect(parse.mock.calls.some(([row]) => row.trim() === prefix)).toBe(true);
  writeFileSync(path, line('short') + '\n');
  expect((await read()).position).toBe('short');
  renameSync(path, path + '.old');
  writeFileSync(path, line('replacement', 'w'.repeat(500)) + '\n');
  expect((await read()).position).toBe('replacement');
});

test('020: frequently read transcripts survive eviction of the least recently used entry', async ({ f }) => {
  const make = transcripts(f),
    files = Array.from({ length: 65 }, make);
  for (const [i, file] of files.entries()) {
    writeFileSync(file.path, file.line(String(i)) + '\n');
    if (i === 64) await files[0].read();
    await file.read();
  }
  const parse = vi.spyOn(JSON, 'parse');
  await files[0].read();
  expect(parse).not.toHaveBeenCalled();
  await files[1].read();
  expect(parse).toHaveBeenCalledOnce();
});

function terminal(f: TestEnv) {
  const h = f.works.get(f.works.create().id);
  const agent = createAgent(h, { kind: 'pi', name: 'fixture' });
  const { id } = createSession(h, agent.id);
  sessionWriter(h, id, 'attached', 'native');
  h.db.prepare('INSERT INTO terminal_state(session_id) VALUES(?)').run(id);
  const send = async (text: string, image = false) =>
    (
      await createMessage(h, {
        client_key: ulid(),
        session_id: id,
        text,
        anchor_x: 0,
        anchor_y: 0,
        selections: image
          ? [
              {
                kind: 'area',
                world_rect_json: { x: 0, y: 0, w: 10, h: 20 },
                images: [],
                screenshot: await screenshot(),
              },
            ]
          : [],
      })
    ).message.id;
  return { h, id, send };
}

test('054: counts only offered messages and replays exactly the original claim while excess work stays queued', async ({
  f,
}) => {
  const { h, id, send } = terminal(f);
  const ids: string[] = [];
  for (let i = 0; i < 23; i++) ids.push(await send(`feedback ${i}`));
  const end = { cursor: 'first', text: '' };
  const result = await terminalFeedback(h, id, end, true);
  expect(getTerminalBatch(h, id)?.message_ids).toEqual(ids.slice(0, 20));
  expect(await terminalFeedback(h, id, end, true)).toEqual(result);
  expect(
    h.db
      .prepare("SELECT id FROM messages WHERE status='queued' ORDER BY rowid")
      .all()
      .map((row) => row.id),
  ).toEqual(ids.slice(20));
  const batch_id = ids[0];
  await terminalFeedback(h, id, { ...end, delivery: { status: 'accepted', batch_id } }, true);
  await terminalFeedback(h, id, { cursor: 'next', text: 'done', delivery: { status: 'completed', batch_id } }, true);
  expect(getTerminalBatch(h, id)?.message_ids).toEqual(ids.slice(20));
});

test('054: defers a large screenshot then offers it alone even when it exceeds the entire budget', async ({ f }) => {
  const { h, id, send } = terminal(f);
  const first = await send('first'),
    large = await send('large', true),
    last = await send('last');
  h.db
    .prepare('UPDATE files SET bytes=? WHERE sha IN (SELECT screenshot_blob FROM selections WHERE message_id=?)')
    .run(17 * 1024 * 1024, large);
  await terminalFeedback(h, id, { cursor: 'one', text: '' }, false);
  expect(getTerminalBatch(h, id)?.message_ids).toEqual([first]);
  await terminalFeedback(h, id, { cursor: 'two', text: 'reply' }, false);
  expect(getTerminalBatch(h, id)?.message_ids).toEqual([large]);
  expect(h.db.prepare('SELECT status FROM messages WHERE id=?').get(last)?.status).toBe('queued');
});

test('088: passive reads reuse the open DB or use a short-lived read-only connection, including on error', ({ f }) => {
  const h = f.works.get(f.works.create().id),
    open = h.db;
  const touched = (h.touched = Date.now() - 300_001);
  expect(h.readPassive((db) => db === open)).toBe(true);
  expect(h.touched).toBe(touched);
  h.expire();
  expect(h.isOpen).toBe(false);
  const closed = h.readPassive((db) => db);
  expect(() => closed.prepare('SELECT 1')).toThrow();
  expect(() => h.readPassive((db) => db.exec('DELETE FROM works'))).toThrow(/readonly/i);
  expect(h.isOpen).toBe(false);
  expect(h.touched).toBe(touched);
});

test.for(['archive', 'release'])(
  '057: polling leaves idle handles closed and drops a watch after %s',
  async (reason, { f }) => {
    const { h, id } = terminal(f);
    sessionWriter(h, id, 'idle');
    const probe = vi.fn(async () => false);
    const owner = new TerminalOwner(
      { ...adapters, pi: { ...adapters.pi, terminalOccupied: probe } },
      f.dir,
      'fixture',
      () => false,
      vi.fn(),
      vi.fn(),
    );
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      owner.watch(h, id);
      const touched = (h.touched = Date.now() - 300_001);
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.touched).toBe(touched);
      h.expire();
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.isOpen).toBe(false);
      expect(probe).toHaveBeenCalledTimes(2);
      if (reason === 'archive') h.db.prepare('UPDATE works SET archived_at=?').run(new Date().toISOString());
      else h.release();
      const passive = vi.spyOn(h, 'readPassive');
      await vi.advanceTimersByTimeAsync(6000);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(passive).toHaveBeenCalledOnce();
    } finally {
      await owner.close();
    }
  },
);

test('058: expired entries are swept by unrelated requests, and the oldest entry is replaced at capacity', async ({
  f,
}) => {
  const h = f.works.get(f.works.create().id);
  const cache = new ModelCache(),
    listModels = vi.fn(async () => ({ models: [] }));
  const get = (id: string) => cache.get(h, id, { ...adapters.pi, listModels });
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  for (let i = 0; i < 129; i++) await get(String(i));
  await get('1');
  expect(listModels).toHaveBeenCalledTimes(129);
  await get('0');
  expect(listModels).toHaveBeenCalledTimes(130);
  vi.setSystemTime(start + 600_001);
  await get('fresh');
  vi.setSystemTime(start);
  await get('128');
  expect(listModels).toHaveBeenCalledTimes(132);
});

test('076: fractional and custom top keys advance by fixed-width counters, including carry and overflow', ({ f }) => {
  const h = f.works.get(f.works.create().id);
  const add = (z?: string) => createItem(h, 'user', { kind: 'note', z }).z;
  expect(add()).toBe('a0000000000');
  add('a000000000zV');
  expect(add()).toBe('a0000000010');
  add('azzzzzzzzzz');
  expect(add()).toBe('azzzzzzzzzz~0000000000');
  expect(add()).toBe('azzzzzzzzzz~0000000001');
  add('customV');
  expect(add()).toBe('customV~0000000000');
  expect(add()).toBe('customV~0000000001');
});

test.for([4096, 10000])(
  '091: measures wide Markdown at its design width (capped at 8192) then scales its poster for %i',
  async (width, { f }) => {
    const h = f.works.get(f.works.create().id);
    const imported = await importMedia(h, { markdown: '# wide' });
    const { version } = placeItem(h, 'user', imported.file, {
      design: { width, height: 1000 },
      media_json: imported.media_json,
    });
    const measuredWidth = Math.min(width, 8192),
      image = await png(8, 6, 'blue');
    const page = {
      once: vi.fn(),
      goto: async () => ({ ok: () => true }),
      waitForFunction: vi.fn(),
      evaluate: vi.fn().mockResolvedValueOnce(1200),
      setViewportSize: vi.fn(),
      screenshot: vi.fn(async () => image),
    };
    const newContext = vi.fn(async () => ({ newPage: async () => page, route: vi.fn(), close: vi.fn() }));
    const browser = snapshotBrowser({ newContext, close: vi.fn() } as unknown as Browser, async () => {});
    const queue = new SnapshotQueue(f.works, 'http://localhost:8765', async () => browser);
    try {
      queue.start();
      await queue.drain();
      expect(newContext).toHaveBeenCalledWith(
        expect.objectContaining({ viewport: { width: measuredWidth, height: 1 } }),
      );
      expect(page.setViewportSize).toHaveBeenCalledWith({ width: 2048, height: (1200 * 2048) / measuredWidth });
      expect(h.db.prepare('SELECT height,poster_sha FROM versions WHERE id=?').get(version.id)).toMatchObject({
        height: 1200,
        poster_sha: expect.any(String),
      });
    } finally {
      await queue.close();
    }
  },
);

test('093: deduplicates waiting and in-flight versions and removes completed jobs during a continuing drain', async ({
  f,
}) => {
  const h = f.works.get(f.works.create().id),
    image = await png(8, 6, 'red');
  const first = await placePage(h, 'first'),
    second = await placePage(h, 'second');
  const entered = [deferred<void>(), deferred<void>()],
    gates = [deferred<void>(), deferred<void>()];
  let index = 0;
  const capture = vi.fn<SnapshotBrowser['capture']>().mockImplementation(async () => {
    const i = index++;
    entered[i]?.resolve();
    await gates[i]?.promise;
    return image;
  });
  const queue = new SnapshotQueue(f.works, 'http://localhost:8765', async () => ({ capture, close: vi.fn() }));
  try {
    queue.start();
    await entered[0].promise;
    for (const { version } of [first, second, second]) h.emit({ type: 'version.created', seq: 1, payload: version });
    expect(queue['waiting'].size).toBe(1);
    gates[0].resolve();
    await entered[1].promise;
    expect(queue['waiting'].size).toBe(0);
    await placePage(h, 'third');
    expect(queue['waiting'].size).toBe(1);
    gates[1].resolve();
    await queue.drain();
    expect(capture).toHaveBeenCalledTimes(3);
  } finally {
    for (const gate of gates) gate.resolve();
    await queue.close();
  }
});
