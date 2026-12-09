import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { expect, vi } from 'vitest';
import { AGENT_INFO, commandCatalogSchema, type CommandCatalog, type ThreadProgress } from '@sakkan/shared';
import type { AgentAdapter, AgentContext, AgentInput } from '../src/agents/adapter.js';
import { turnInput } from '../src/agents/input.js';
import { ProgressTracker } from '../src/agents/progress.js';
import { createAgent, createSession, pendingExternal, saveNativeSession } from '../src/db/agents.js';
import { threadDetail } from '../src/db/discussion.js';
import { latest } from '../src/db/events.js';
import { currentProgresses } from '../src/db/runtime.js';
import { createServer } from '../src/http/app.js';
import { deferred, nextWorkEvent } from './agent-fixture.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';

test('progress coalesces deltas, publishes sanitized steps immediately and finishes pending work once', async ({
  f,
}) => {
  const { id, agent, session } = await conversation(f);
  const h = f.works.get(id);
  const ids = { agent_id: agent.id, session_id: session.id, thread_id: ulid() };
  const seen: ThreadProgress[] = [];
  const stop = h.observe((e) => {
    if (e.type === 'thread.progress') seen.push(e.payload);
  });
  const seq = latest(h);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const tracker = new ProgressTracker(h, ids);
    expect(seen).toEqual([
      { ...ids, active: true, summary: '思考中…', thinking: '', steps: [], text: '', started_at: expect.any(String) },
    ]);
    tracker.apply({ type: 'thinking', delta: 'discard' + '想'.repeat(1999) });
    tracker.apply({ type: 'thinking', delta: '到' });
    vi.advanceTimersByTime(79);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(seen.at(-1)).toMatchObject({ thinking: '想'.repeat(1999) + '到', summary: '思考中…' });
    tracker.apply({ type: 'text', delta: 'discard' + '文'.repeat(7999) });
    tracker.apply({ type: 'text', delta: '末' });
    vi.advanceTimersByTime(80);
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toMatchObject({ text: '文'.repeat(7999) + '末', summary: '正在回覆…' });
    tracker.apply({ type: 'text', delta: '！' });
    tracker.apply({
      type: 'step',
      id: 'a',
      title: '讀圖 TOKEN=example ' + '圖'.repeat(200),
      detail: 'Bearer sensitive ' + '說'.repeat(400),
      status: 'running',
    });
    expect(seen).toHaveLength(4);
    const step = seen.at(-1)!.steps[0];
    expect(step.title).toBe(('讀圖 TOKEN=[已遮蔽] ' + '圖'.repeat(200)).slice(0, 120));
    expect(step.detail).toBe(('Bearer [已遮蔽] ' + '說'.repeat(400)).slice(0, 300));
    expect(seen.at(-1)!.summary).toBe(step.title);
    vi.advanceTimersByTime(80);
    expect(seen).toHaveLength(4);
    tracker.apply({ type: 'step', id: 'b', title: '比較', status: 'running' });
    expect(seen.at(-1)!.summary).toBe('比較');
    tracker.apply({ type: 'step', id: 'a', title: '重新讀圖', status: 'running' });
    expect(seen.at(-1)!.summary).toBe('重新讀圖');
    tracker.apply({ type: 'step', id: 'a', title: '讀完', status: 'done' });
    expect(seen.at(-1)!.summary).toBe('比較');
    tracker.apply({ type: 'thinking', delta: '最後' });
    tracker.finish(false);
    const final = seen.at(-1)!;
    expect(final).toMatchObject({
      active: false,
      summary: '處理中斷',
      steps: [
        { id: 'a', title: '讀完', status: 'done' },
        { id: 'b', title: '比較', status: 'error' },
      ],
    });
    expect(final.steps[0]).not.toHaveProperty('detail');
    expect(final.thinking.endsWith('最後')).toBe(true);
    const count = seen.length;
    tracker.apply({ type: 'text', delta: 'late' });
    tracker.finish(true);
    vi.advanceTimersByTime(80);
    expect(seen).toHaveLength(count);
    expect(currentProgresses(h)).toEqual([final]);
    expect(latest(h)).toBe(seq);
  } finally {
    vi.useRealTimers();
    stop();
  }
});

test('work SSE sends live and reconnect progress snapshots without changing the durable cursor', async ({ f }) => {
  const { id, agent, session } = await conversation(f);
  const h = f.works.get(id);
  const connect = () =>
    f.inject({
      url: `/api/works/${id}/events`,
      payloadAsStream: true,
      headers: { 'last-event-id': String(latest(h)) },
    });
  const first = await connect();
  const tracker = new ProgressTracker(h, { thread_id: ulid(), agent_id: agent.id, session_id: session.id });
  tracker.apply({ type: 'step', id: 'tool', title: '看圖', status: 'running' });
  tracker.finish(true);
  const [final] = currentProgresses(h);
  expect(final).toMatchObject({ active: false, summary: '已完成 1 個步驟', steps: [{ status: 'done' }] });
  const reconnect = await connect();
  for (const [response, expected] of [
    [first, 3],
    [reconnect, 1],
  ] as const) {
    try {
      expect(response.statusCode).toBe(200);
      const frames = response.stream().read().toString().split('\n\n') as string[];
      const progress = frames.filter((frame) => frame.includes('event: thread.progress'));
      expect(progress).toHaveLength(expected);
      expect(frames.some((frame) => frame.startsWith('event: agent.status\n'))).toBe(true);
      expect(frames.some((frame) => /^id:/m.test(frame))).toBe(false);
      expect(JSON.parse(progress.at(-1)!.split('\ndata: ')[1])).toEqual({
        type: 'thread.progress',
        seq: latest(h),
        payload: final,
      });
    } finally {
      response.raw.res.end();
    }
  }
  expect(h.db.prepare("SELECT count(*) n FROM events WHERE type='thread.progress'").get()?.n).toBe(0);
});

test('managed slash commands keep / first, preserve selected screenshots, and leave ordinary and terminal prompts alone', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const h = f.works.get(id);
  const send = (text: string, selections = body.selections) =>
    f.success('createMessage', { id }, { ...body, text, selections, client_key: ulid() });
  const plain = await send('  /compact');
  expect(await turnInput(h, plain.thread.id, plain.message.id)).toEqual({
    text: '/compact',
    rawText: '/compact',
    isSlashCommand: true,
    images: [],
  });
  const { item, version } = await uploadImage(f, id, 'canvas.png');
  const selected = await send('/fuhao 改亮', [
    {
      kind: 'element',
      item_id: item.id,
      images: [{ item_id: item.id, version_id: version.id }],
      world_rect_json: { x: 0, y: 0, w: 100, h: 80 },
      screenshot: await screenshot(),
    },
  ]);
  const input = await turnInput(h, selected.thread.id, selected.message.id);
  const [command, json] = input.text.split('\n\n');
  expect(input).toMatchObject({ rawText: '/fuhao 改亮', isSlashCommand: true });
  expect(command).toBe(input.rawText);
  expect(JSON.parse(json)).toMatchObject({
    thread_id: selected.thread.id,
    message_id: selected.message.id,
    selections: [{ screenshot: 1, item_id: item.id, version_id: version.id }],
  });
  expect(input.images).toHaveLength(1);
  expect(createHash('sha256').update(Buffer.from(input.images[0].base64, 'base64')).digest('hex')).toBe(
    selected.selections[0].screenshot_blob,
  );
  const text = '  原始留言\n\n內文\n';
  const normal = await send(text);
  const context = {
    work: h.work.title,
    thread_id: normal.thread.id,
    message_id: normal.message.id,
    position: { x: body.anchor_x, y: body.anchor_y },
    place_here:
      'Omit x and y from place_item or an untargeted add_note. Sakkan places the result in the first free spot to the right of the commented item (or starting at a blank-canvas comment).',
    selections: [],
  };
  expect(await turnInput(h, normal.thread.id, normal.message.id)).toEqual({
    text: `${JSON.stringify(context)}\n\n${text}`,
    rawText: text,
    images: [],
  });
  const terminal = await turnInput(h, plain.thread.id, plain.message.id, true, false);
  const [receipt, original] = terminal.text.split('\n\n');
  expect(original).toBe(plain.message.text);
  expect(JSON.parse(receipt)).toMatchObject({ message_id: plain.message.id, selections: [] });
  expect(JSON.parse(receipt)).not.toHaveProperty('place_here');
});

const fake: AgentAdapter = {
  kind: 'pi',
  idleMs: 600_000,
  listModels: async () => ({ models: [] }),
  terminalCommand: () => 'fake',
  terminalOccupied: async () => false,
  open: async () => {
    throw Error('unexpected open');
  },
};
async function reopen(f: TestEnv, pi: AgentAdapter) {
  await f.app.close();
  const s = await createServer(f.env, { adapters: { pi, agy: fake, codex: fake, 'claude-code': fake } });
  const headers = { host, cookie: `sakkan=${f.cookie}` };
  return { ...s, headers, get: (url: string) => s.app.inject({ url, headers }) };
}

test('reused processes stream into the new turn; command discovery uses the idle process and empty slash output resolves', async ({
  f,
}) => {
  const { id, body, session, agent } = await conversation(f);
  const listCommands = vi.fn(async () => commandCatalogSchema.parse({ commands: [{ name: 'compact' }] }));
  const open = vi.fn(async (ctx: AgentContext) => ({
    nativeSessionId: null,
    listCommands,
    applyModel: async () => {},
    interrupt: async () => {},
    close: async () => {},
    run: async (input: AgentInput) => {
      ctx.onProgress?.({ type: 'text', delta: `本輪：${input.rawText}` });
      return { ok: true, text: input.rawText === '第一輪' ? '一般回覆' : '  ' };
    },
  }));
  const s = await reopen(f, { ...fake, open });
  const h = s.works.get(id);
  const snapshots: ThreadProgress[] = [];
  const stop = h.observe((e) => {
    if (e.type === 'thread.progress') snapshots.push(e.payload);
  });
  async function turn(text: string) {
    const done = nextWorkEvent(h, (e) => (e.type === 'thread.progress' && !e.payload.active ? e.payload : undefined));
    const response = await s.app.inject({
      url: `/api/works/${id}/messages`,
      method: 'POST',
      payload: { ...body, text, client_key: ulid() },
      headers: s.headers,
    });
    expect(response.statusCode).toBe(200);
    return done;
  }
  try {
    expect(await turn('第一輪')).toMatchObject({ text: '本輪：第一輪', summary: '已完成' });
    const commands = await s.get(`/api/works/${id}/agents/${agent.id}/commands`);
    expect(commands.json()).toEqual({ commands: [{ name: 'compact', description: '', kind: 'custom' }] });
    expect(listCommands).toHaveBeenCalledOnce();
    const final = await turn('/compact');
    expect(final).toMatchObject({ text: '本輪：/compact', session_id: session.id, summary: '已完成', active: false });
    expect(open).toHaveBeenCalledOnce();
    expect(snapshots.filter((p) => p.active && !p.text)).toHaveLength(2);
    expect(currentProgresses(h)).toEqual([final]);
    expect(threadDetail(h, final.thread_id).messages.map(({ message }) => [message.text, message.status])).toEqual([
      ['第一輪', 'resolved'],
      ['一般回覆', null],
      ['/compact', 'resolved'],
      ['已完成指令。', null],
    ]);
    expect(await turn('普通空回覆')).toMatchObject({ summary: '處理中斷', active: false });
    expect(threadDetail(h, final.thread_id).messages.at(-1)?.message.text).toBe('agent 沒有回傳文字');
  } finally {
    stop();
    await s.app.close();
  }
});

test('command discovery coalesces requests, deduplicates names for ten minutes and scopes results to the work and agent', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const external = pendingExternal(f.works.get(id));
  expect((await f.call('getAgentCommands', { id, agent_id: agent.id })).statusCode).toBe(503);
  const catalog = commandCatalogSchema.parse({
    commands: [
      { name: 'compact', kind: 'builtin' },
      { name: 'compact', kind: 'skill' },
      { name: 'fuhao', kind: 'skill', hint: 'prompt' },
    ],
  });
  const discovered = deferred<CommandCatalog>();
  const listCommands = vi.fn(async (_ref: { cwd: string }) => discovered.promise);
  const s = await reopen(f, { ...fake, listCommands });
  const other = s.works.create(undefined, id);
  const otherAgent = s.works
    .get(other.id)
    .agents()
    .find((a) => a.kind === 'pi')!;
  const commands = (a = agent.id, w = id) => s.get(`/api/works/${w}/agents/${a}/commands`);
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    const both = Promise.all([commands(), commands()]);
    discovered.resolve(catalog);
    for (const res of await both) {
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ commands: [catalog.commands[0], catalog.commands[2]] });
    }
    expect(listCommands).toHaveBeenCalledExactlyOnceWith({ cwd: s.works.get(id).agentDir });
    clock.mockReturnValue(start + 599_999);
    await commands();
    expect(listCommands).toHaveBeenCalledTimes(1);
    await commands(otherAgent.id, other.id);
    expect(listCommands).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(start + 600_000);
    listCommands.mockResolvedValueOnce({ commands: [{ name: '', kind: 'custom', description: '' }] });
    expect((await commands()).statusCode).toBe(503);
    expect((await commands()).statusCode).toBe(200);
    expect(listCommands).toHaveBeenCalledTimes(4);
    const empty = createAgent(s.works.get(id), { kind: 'codex', name: 'Codex' });
    expect((await commands(empty.id)).json()).toEqual({ commands: [] });
    const rejected = await commands(external.id);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toEqual({ reason: '這個 agent 不提供指令清單' });
  } finally {
    clock.mockRestore();
    await s.app.close();
  }
});

test('session info reports the saved cwd and provider-specific resume command; missing and external sessions get a conflict', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, { title: '畫布作品' });
  const h = f.works.get(id),
    cwd = join(f.dir, 'original agent dir');
  const resume = {
    'claude-code': 'claude --resume',
    pi: 'pi --session',
    codex: 'codex resume',
    agy: 'agy --resume',
  } as const;
  for (const kind of ['claude-code', 'pi', 'codex', 'agy'] as const) {
    const session = createSession(h, createAgent(h, { kind, name: '自訂名稱' }).id);
    const params = { id, session_id: session.id };
    const missing = await f.call('sessionInfo', params);
    expect(missing.statusCode).toBe(409);
    expect(missing.json().reason).toBe('這段對話還沒開始，送出一則留言後才會有 Session ID');
    const native = kind === 'pi' ? join(cwd, '檔案 & 手稿.jsonl') : `native-${kind}`;
    h.db.prepare('UPDATE sessions SET agent_dir=? WHERE id=?').run(cwd, session.id);
    saveNativeSession(h, session.id, native);
    const arg = kind === 'pi' ? `'${native}'` : native;
    expect(await f.success('sessionInfo', params)).toEqual({
      text: `作品：畫布作品（${AGENT_INFO[kind].name}）\nSession ID：${native}\n工作目錄：${cwd}\n終端續聊：${resume[kind]} ${arg}`,
      native_session_id: native,
      cwd,
    });
  }
  const ext = createSession(h, pendingExternal(h).id);
  const rejected = await f.call('sessionInfo', { id, session_id: ext.id });
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json()).toEqual({ reason: '外部 agent 沒有內建對話資訊' });
});
