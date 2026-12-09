import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import { rest, type RequestOf } from '@sakkan/shared';
import { Catalog } from '../src/works/catalog.js';
import { createAgent, createSession, sessionWriter } from '../src/db/agents.js';
import { agentReply, createMessage } from '../src/db/discussion.js';
import { filePath, fileRecord } from '../src/blobs/store.js';
import extension, { mcpEnv } from '../src/agents/pi-extension.js';
import { getTerminalBatch, interruptTerminalBatch, terminalFeedback } from '../src/agents/terminal-feedback.js';
import { png } from './discussion-fixture.js';

const hook = vi.hoisted(() =>
  vi.fn<
    (config: unknown, route: 'piHeartbeat' | 'piSettled', body: unknown, position?: string | null) => Promise<unknown>
  >(),
);
vi.mock('../src/agents/hook-client.js', () => ({ postHook: hook }));

const clean: (() => void)[] = [];
afterEach(() => {
  for (const f of clean.splice(0).reverse()) f();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function fixture() {
  const parent = process.env.SAKKAN_TEST_TMP || tmpdir();
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'fixture-'));
  const catalog = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: dir });
  clean.push(() => {
    catalog.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const h = catalog.get(catalog.create().id),
    agent = createAgent(h, { kind: 'pi', name: 'pi' }),
    { id } = createSession(h, agent.id);
  sessionWriter(h, id, 'attached', 'native');
  h.db.prepare('INSERT INTO terminal_state(session_id) VALUES(?)').run(id);
  return {
    h,
    id,
    dir,
    agent: agent.id,
    send: (text: string, selections: RequestOf<'createMessage'>['body']['selections'] = []) =>
      createMessage(h, { client_key: ulid(), session_id: id, anchor_x: 0, anchor_y: 0, text, selections }),
    pull: (cursor: string, text = '', delivery?: RequestOf<'piSettled'>['body']['delivery']) =>
      terminalFeedback(h, id, { cursor, text, delivery }, true),
    batch: () => getTerminalBatch(h, id),
    messages: () => h.db.prepare('SELECT id,role,text,status,author FROM messages ORDER BY rowid').all(),
  };
}
async function selection(color: string) {
  return {
    kind: 'area' as const,
    images: [],
    world_rect_json: { x: 0, y: 0, w: 1, h: 1 },
    screenshot: `data:image/png;base64,${(await png(2, 2, color)).toString('base64')}`,
  };
}
it('037: after reconnect the same unconfirmed IDs can be fetched; wrong IDs or cursors cannot settle them', async () => {
  const t = fixture(),
    first = await t.send('A');
  const a = (await t.pull('cursor-a'))!;
  await t.send('B');
  t.h.close(); // reload from SQLite, not a response cache
  expect(await t.pull('cursor-a')).toEqual(a);
  expect(await t.pull('other', 'foreign', { batch_id: 'unrelated', status: 'completed' })).toBeUndefined();
  expect(await t.pull('other', 'premature', { batch_id: a.batch_id, status: 'completed' })).toBeUndefined();
  expect(t.batch()).toMatchObject({ batch_id: a.batch_id, delivered: false, message_ids: [first.message.id] });
  await t.pull('cursor-a', '', { batch_id: a.batch_id, status: 'accepted' });
  expect(await t.pull('other', 'private')).toBeUndefined();
  expect(t.messages().map((m) => m.status)).toEqual(['claimed', 'queued']);
  const settled = { batch_id: a.batch_id, status: 'completed' as const };
  const b = await t.pull('cursor-b', 'answer A', settled);
  expect(b).toMatchObject({ text: expect.stringContaining('\n\nB') });
  expect(await t.pull('cursor-b', 'answer A', settled)).toEqual(b);
  expect(await t.pull('stale', 'stale', settled)).toBeUndefined();
  expect(t.messages().map((m) => m.text)).toEqual(['A', 'B', 'answer A']);
});
it('039: a confirmed, empty-text batch is closed with an interruption notice; an MCP reply still counts', async () => {
  const t = fixture(),
    a = await t.send('empty'),
    batch = (await t.pull('a'))!;
  await t.pull('a', '', { batch_id: batch.batch_id, status: 'accepted' });
  const b = await t.send('next');
  const next = (await t.pull('b', '  ', { batch_id: batch.batch_id, status: 'completed' }))!;
  expect(t.messages()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: a.message.id, status: 'claimed' }),
      expect.objectContaining({ author: 'Sakkan', text: '這則留言沒有完成：終端結束這一輪時沒有回覆。' }),
    ]),
  );
  expect(t.batch()?.message_ids).toEqual([b.message.id]);
  await t.pull('b', '', { batch_id: next.batch_id, status: 'accepted' });
  agentReply(t.h, `agent:${t.agent}`, b.thread.id, 'MCP answer', { answers: [b.message.id] });
  await t.pull('c', '', { batch_id: next.batch_id, status: 'completed' });
  expect(t.batch()).toBeUndefined();
  expect(t.messages().find((m) => m.id === b.message.id)?.status).toBe('resolved');
});
it('042: a terminal reply covers only its claimed IDs; general notices do not suppress an automatic answer', async () => {
  const t = fixture();
  const a = await t.send('A'),
    b = await t.send('B');
  const batch = (await t.pull('first'))!;
  await t.pull('first', '', { batch_id: batch.batch_id, status: 'accepted' });
  const reply = (text: string, answers?: string[]) =>
    agentReply(t.h, `agent:${t.agent}`, a.thread.id, text, { answers });
  expect(() => reply('不存在', [ulid()])).toThrow();
  reply('一般進度');
  reply('個別回答', [a.message.id]);
  await t.pull('last', 'B 的自動回覆', { batch_id: batch.batch_id, status: 'completed' });
  expect(t.messages().map((m) => [m.text, m.status])).toEqual([
    ['A', 'resolved'],
    ['B', 'resolved'],
    ['一般進度', null],
    ['個別回答', null],
    ['B 的自動回覆', null],
  ]);
  const links = t.h.db
    .prepare('SELECT a.input_id,m.text FROM message_answers a JOIN messages m ON m.id=a.reply_id ORDER BY m.rowid')
    .all();
  expect(links).toEqual([
    { input_id: a.message.id, text: '個別回答' },
    { input_id: b.message.id, text: 'B 的自動回覆' },
  ]);
});

it('052/053: preserves image order and original user text, skips just the message with the unreadable image', async () => {
  const t = fixture();
  const s1 = await selection('red'),
    s2 = await selection('green'),
    s3 = await selection('blue');
  const body = '  {"screenshot":1}\n\nbody remains unchanged';
  await t.send('first', [s1, s2]);
  const bad = await t.send('broken', [await selection('black')]);
  const last = await t.send(body, [s3]);
  unlinkSync(filePath(t.h, fileRecord(t.h, bad.selections[0].screenshot_blob)));
  const batch = (await t.pull('cursor'))!;
  const [c1, first, c2, ...text] = batch.text.split('\n\n');
  expect(first).toBe('first');
  expect(JSON.parse(c1).selections.map((s: { screenshot: number }) => s.screenshot)).toEqual([1, 2]);
  expect(JSON.parse(c2)).toMatchObject({ message_id: last.message.id, selections: [{ screenshot: 3 }] });
  expect(text.join('\n\n')).toBe(body);
  expect(batch.images.map((i) => i.base64)).toEqual([s1, s2, s3].map((s) => s.screenshot.split(',')[1]));
  expect(t.batch()?.message_ids).not.toContain(bad.message.id);
  expect(t.messages()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        author: 'Sakkan',
        text: '這則留言沒有完成：無法讀取這則留言的選區或截圖。',
      }),
    ]),
  );
  expect(await t.pull('cursor')).toEqual(batch);
  expect(t.messages().filter((m) => m.author === 'Sakkan')).toHaveLength(1);
});
it('053: losing one screenshot during replay does not make the interruption notice answer for the good message', async () => {
  const t = fixture(),
    bad = await t.send('bad', [await selection('black')]),
    good = await t.send('good');
  const first = (await t.pull('cursor'))!;
  unlinkSync(filePath(t.h, fileRecord(t.h, bad.selections[0].screenshot_blob)));
  const replay = (await t.pull('cursor'))!;
  expect(replay.batch_id).toBe(first.batch_id);
  expect(t.batch()?.message_ids).toEqual([good.message.id]);
  await t.pull('user', '', { batch_id: first.batch_id, status: 'accepted' });
  await t.pull('assistant', 'answer for good', { batch_id: first.batch_id, status: 'completed' });
  expect(t.messages().at(-1)).toMatchObject({ text: 'answer for good', author: null });
  expect(t.messages().find((m) => m.id === bad.message.id)?.status).toBe('claimed');
});
it('allows a read-failed Claude Stop to claim a first batch, but not settle it; reclaim identifies its messages', async () => {
  const t = fixture();
  await t.send('A');
  expect(await terminalFeedback(t.h, t.id, undefined, false)).toMatchObject({ text: expect.stringContaining('A') });
  expect(await terminalFeedback(t.h, t.id, undefined, false)).toBeUndefined();
  interruptTerminalBatch(t.h, t.id, '終端失聯');
  expect(t.messages().at(-1)).toMatchObject({
    author: 'Sakkan',
    text: '這則留言沒有完成：終端失聯',
  });
  expect(t.batch()).toBeUndefined();
});

type Pi = Parameters<typeof extension>[0];
type Handler = Parameters<NonNullable<Pi['on']>>[1];
type Context = Parameters<Handler>[1];
type Entry = ReturnType<Context['sessionManager']['getBranch']>[number];
function bridge(t: ReturnType<typeof fixture>, tokenReady = true) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const handlers = new Map<string, Handler>(),
    branch: Entry[] = [],
    beats: (string | undefined)[] = [],
    reports: RequestOf<'piSettled'>['body'][] = [];
  const warn = vi.fn(),
    registerMcpServer = vi.fn(),
    sendUserMessage = vi.fn((content: Parameters<NonNullable<Pi['sendUserMessage']>>[0]) => {
      branch.push({ id: ulid(), type: 'message', message: { role: 'user', content } });
    });
  const path = join(t.dir, 'fixture-credential');
  const makeReadable = () => writeFileSync(path, 'test-only');
  if (tokenReady) makeReadable();
  let lose: ((report: RequestOf<'piSettled'>['body']) => boolean) | undefined;
  hook.mockReset().mockImplementation(async (_config, route, data, position) => {
    if (route === 'piHeartbeat') {
      rest.piHeartbeat.request.parse({ body: data });
      beats.push(position ?? undefined);
      return {};
    }
    const { body } = rest.piSettled.request.parse({ body: data });
    reports.push(body);
    const input = await t.pull(body.cursor, body.text, body.delivery);
    if (lose?.(body)) {
      lose = undefined;
      throw Error('response lost after server commit');
    }
    return rest.piSettled.response.parse({ input });
  });
  extension(
    {
      registerMcpServer,
      sendUserMessage,
      on: (event, fn) => {
        handlers.set(event, fn);
      },
    },
    {
      origin: 'http://example.invalid',
      mcpUrl: 'http://example.invalid/mcp',
      work: t.h.id,
      agent: t.agent,
      tokenPath: path,
    },
  );
  const ctx: Context = {
    sessionManager: {
      getBranch: () => [...branch],
      getLeafId: () => branch.at(-1)?.id ?? null,
      getSessionFile: () => undefined,
      getSessionId: () => 'native',
    },
    ui: { notify: warn },
    isIdle: () => true,
  };
  return {
    branch,
    warn,
    registerMcpServer,
    sendUserMessage,
    beats,
    reports,
    makeReadable,
    loseNext: (when: NonNullable<typeof lose>) => {
      lose = when;
    },
    message: (role: string, text: string) =>
      branch.push({ id: ulid(), type: 'message', message: { role, content: [{ type: 'text', text }] } }),
    emit: async (name: string, aborted = false) => {
      await handlers.get(name)!({ aborted }, ctx);
    },
  };
}
it('026: retries a lost offer on heartbeat, retries a lost acceptance without reinjection, and only publishes the matching turn', async () => {
  const t = fixture(),
    b = bridge(t);
  b.message('assistant', 'terminal only');
  await b.emit('session_start');
  await t.send('canvas');
  b.loseNext((report) => !report.delivery);
  await b.emit('agent_settled');
  expect(t.batch()?.delivered).toBe(false);
  expect(b.sendUserMessage).not.toHaveBeenCalled();
  b.loseNext((r) => r.delivery?.status === 'accepted');
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(t.batch()?.delivered).toBe(true));
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(b.reports.filter((r) => r.delivery?.status === 'accepted')).toHaveLength(2));
  expect(b.sendUserMessage).toHaveBeenCalledOnce();
  b.message('assistant', 'canvas answer');
  await b.emit('agent_settled');
  expect(t.messages().map((m) => [m.text, m.status])).toEqual([
    ['canvas', 'resolved'],
    ['canvas answer', null],
  ]);
  expect(b.reports.filter((r) => !r.delivery).every((r) => r.text === '')).toBe(true);
  await b.emit('session_shutdown');
});
it('026: a deferred pi enqueue is acknowledged only after the marked user entry exists', async () => {
  const t = fixture(),
    b = bridge(t);
  b.message('assistant', 'private');
  await b.emit('session_start');
  await t.send('A');
  b.sendUserMessage.mockImplementationOnce(() => {});
  await b.emit('agent_settled');
  expect(t.batch()?.delivered).toBe(false);
  const [content] = b.sendUserMessage.mock.calls[0];
  await b.emit('agent_settled');
  expect(b.sendUserMessage).toHaveBeenCalledOnce();
  expect(t.batch()?.delivered).toBe(false);
  b.branch.push({ id: ulid(), type: 'message', message: { role: 'user', content } });
  b.message('assistant', 'answer A');
  await b.emit('agent_settled');
  expect(b.reports.map((r) => r.delivery?.status)).toEqual([undefined, 'accepted', 'completed']);
  expect(t.messages()[0].status).toBe('resolved');
  await b.emit('session_shutdown');
});
it.each([true, false])(
  '025: abort or superseding private user entry cannot settle the original batch (aborted=%s)',
  async (aborted) => {
    const t = fixture(),
      b = bridge(t);
    await b.emit('session_start');
    b.message('assistant', 'private');
    await t.send('A');
    await b.emit('agent_settled');
    const id = t.batch()!.batch_id;
    if (!aborted) b.message('user', 'unrelated question');
    b.message('assistant', 'never paste this');
    b.loseNext((r) => r.delivery?.status === 'aborted');
    await b.emit('agent_settled', aborted);
    b.message('user', 'private');
    b.message('assistant', 'also private');
    await b.emit('agent_settled');
    expect(
      b.reports.filter((r) => r.delivery?.status === 'aborted').map((r) => [r.delivery?.batch_id, r.text]),
    ).toEqual([
      [id, ''],
      [id, ''],
    ]);
    expect(t.messages().map((m) => [m.role, m.status])).toEqual([
      ['user', 'claimed'],
      ['agent', null],
    ]);
    expect(t.messages().at(-1)?.text).toBe('這則留言沒有完成：終端中止了這一輪。');
    expect(t.batch()).toBeUndefined();
    await b.emit('session_shutdown');
  },
);
it('026: a rebound extension with the original pi user entry can finish an unconfirmed batch without sending it again', async () => {
  const t = fixture();
  await t.send('canvas');
  const offer = (await t.pull('offer'))!;
  const b = bridge(t);
  b.message('user', offer.text);
  b.message('assistant', 'recovered answer');
  await b.emit('session_start');
  await b.emit('agent_settled');
  expect(b.sendUserMessage).not.toHaveBeenCalled();
  expect(b.reports.map((r) => r.delivery?.status)).toEqual(['accepted', 'completed']);
  expect(t.messages().map((m) => [m.text, m.status])).toEqual([
    ['canvas', 'resolved'],
    ['recovered answer', null],
  ]);
  await b.emit('session_shutdown');
});
it('025: a custom-message run is not a response to an earlier canvas user on the same branch', async () => {
  const t = fixture(),
    b = bridge(t);
  await t.send('canvas');
  b.message('assistant', 'private');
  await b.emit('session_start');
  await b.emit('agent_settled');
  b.branch.push({ id: ulid(), type: 'custom_message' });
  b.message('assistant', 'private extension result');
  await b.emit('agent_settled');
  expect(t.messages().map((m) => [m.role, m.status])).toEqual([
    ['user', 'claimed'],
    ['agent', null],
  ]);
  expect(t.messages().at(-1)?.author).toBe('Sakkan');
  await b.emit('session_shutdown');
});
it('028: start, ordinary heartbeat, tree navigation, and shutdown each report the current leaf', async () => {
  const t = fixture(),
    b = bridge(t);
  b.message('user', 'initial');
  const a = b.branch.at(-1)!.id;
  await b.emit('session_start');
  b.message('user', 'different leaf');
  const c = b.branch.at(-1)!.id;
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(b.beats).toHaveLength(2));
  b.branch.pop();
  await b.emit('session_tree');
  b.message('assistant', 'last');
  const d = b.branch.at(-1)!.id;
  await b.emit('session_shutdown');
  expect(b.beats).toEqual([a, c, a, d]);
  await vi.advanceTimersByTimeAsync(20000);
  expect(b.beats).toHaveLength(4);
});
it('031: unreadable config warns and holds work until a heartbeat confirms the handoff after retry', async () => {
  const t = fixture(),
    b = bridge(t, false);
  await b.emit('session_start');
  expect(b.warn).toHaveBeenCalledWith(expect.stringContaining('尚未確認終端交接'), 'warning');
  expect(b.registerMcpServer).not.toHaveBeenCalled();
  await t.send('held');
  b.message('assistant', 'private');
  await b.emit('agent_settled');
  expect(b.sendUserMessage).not.toHaveBeenCalled();
  b.makeReadable();
  hook.mockResolvedValueOnce(undefined);
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(hook).toHaveBeenCalledOnce());
  expect(b.sendUserMessage).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10000);
  await vi.waitFor(() => expect(b.sendUserMessage).toHaveBeenCalledOnce());
  expect(b.registerMcpServer).toHaveBeenCalledOnce();
  await b.emit('session_shutdown');
});
it('030: consumes the managed credential before registering tools; missing URL also leaves no inheritable token', () => {
  vi.stubEnv(mcpEnv.token, 'test-only');
  vi.stubEnv(mcpEnv.url, 'http://example.invalid/mcp');
  const registerMcpServer = vi.fn(() => expect({ ...process.env }[mcpEnv.token]).toBeUndefined());
  extension({ registerMcpServer });
  extension({ registerMcpServer });
  expect(registerMcpServer).toHaveBeenCalledTimes(2);
  vi.stubEnv(mcpEnv.url, 'http://different.invalid/mcp');
  expect(() => extension({ registerMcpServer })).toThrow('configuration is missing');
  vi.stubEnv(mcpEnv.token, 'test-only');
  vi.stubEnv(mcpEnv.url, '');
  expect(() => extension({ registerMcpServer })).toThrow('configuration is missing');
  expect(process.env[mcpEnv.token]).toBeUndefined();
});
