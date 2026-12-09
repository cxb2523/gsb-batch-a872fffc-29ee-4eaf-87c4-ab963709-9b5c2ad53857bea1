import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { SAKKAN_AUTHOR, rest, type CanvasEvent, type RequestOf } from '@sakkan/shared';
import { createServer } from '../src/http/app.js';
import { AgentRunner } from '../src/agents/runner.js';
import { claudeAdapter } from '../src/agents/claude.js';
import { adapters } from '../src/agents/registry.js';
import { AgentFailure, type AgentAdapter, type AgentResult, type AgentInput } from '../src/agents/adapter.js';
import { ModelDefaultUnavailable } from '../src/agents/model-control.js';
import { shutdownWindowsJobManager, warmWindowsJobManager } from '../src/platform/job-windows.js';
import { agentReply, patchThread, threadDetail, threadSummaries } from '../src/db/discussion.js';
import { claimMessages, resolveMessages } from '../src/db/feedback.js';
import { getSession, saveNativeSession, sessionWriter } from '../src/db/agents.js';
import { conversation, uploadImage, screenshot } from './discussion-fixture.js';
import { dropThreadAnchors } from './migration-fixture.js';
import { test, host, type TestEnv } from './fixture.js';
import { nextWorkEvent } from './agent-fixture.js';
beforeAll(async () => {
  if (process.platform === 'win32') await warmWindowsJobManager();
});
afterAll(async () => {
  if (process.platform === 'win32') await shutdownWindowsJobManager();
});
function fake(kind: AgentAdapter['kind'] = 'pi') {
  const finish: ((r: AgentResult) => void)[] = [];
  const run = vi.fn((_i: AgentInput) => new Promise<AgentResult>((r) => finish.push(r)));
  const close = vi.fn(async () => {
    finish.at(-1)?.({ ok: false, text: '', error: '程序已關閉' });
  });
  const adapter: AgentAdapter = {
    terminalCommand: () => 'fake-resume',
    terminalOccupied: async () => false,
    kind,
    idleMs: kind === 'pi' ? 0 : 600_000,
    listModels: async () => ({ models: [] }),
    open: vi.fn(async () => ({
      nativeSessionId: null,
      run,
      applyModel: async () => {},
      interrupt: async () => {},
      close,
    })),
  };
  return { adapter, run, close, finish, done: (i: number, text = '完成') => finish[i]({ ok: true, text }) };
}
const registry = (a: AgentAdapter) => ({ ...adapters, 'claude-code': a, pi: a });
async function reopen(f: TestEnv, a: AgentAdapter, { recover = true } = {}) {
  await f.app.close();
  const s = await createServer(f.env, { adapters: registry(a) });
  if (recover) s.recoverQueued();
  return {
    ...s,
    async send(id: string, body: RequestOf<'createMessage'>['body']) {
      const r = await s.app.inject({
        url: `/api/works/${id}/messages`,
        method: 'POST',
        headers: { host, cookie: `sakkan=${f.cookie}` },
        payload: body,
      });
      expect(r.statusCode, r.body).toBe(200);
      return rest.createMessage.response.parse(r.json());
    },
  };
}
test('submitted comments run in order, pass their canvas position even without selections, and publish results', async ({
  f,
}) => {
  const { id, agent, session, body } = await conversation(f);
  const a = fake();
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  const states: string[] = [];
  h.listeners.add((e: CanvasEvent) => {
    if (e.type === 'agent.status') states.push(e.payload.state);
  });
  try {
    const first = await s.send(id, body);
    await s.send(id, { ...body, text: '第二', client_key: ulid(), anchor_x: -28, anchor_y: 81 });
    expect(a.run).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(a.adapter.open).mock.calls[0][0].mcp.url.endsWith(`/agents/${agent.id}?session=${session.id}`),
    ).toBe(true);
    const messages = () => threadDetail(h, first.thread.id).messages.map((m) => m.message);
    expect(messages().map((m) => m.status)).toEqual(['claimed', 'queued']);
    a.done(0);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
    expect(a.run.mock.calls.map(([i]) => i.text.split('\n\n').at(-1))).toEqual([body.text, '第二']);
    expect(a.run.mock.calls.map(([i]) => JSON.parse(i.text.split('\n\n')[0]).position)).toEqual([
      { x: 40, y: -12 },
      { x: -28, y: 81 },
    ]);
    a.done(1, '第二個結果');
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledTimes(2));
    expect(messages().map((m) => m.status)).toEqual(['resolved', 'resolved', null, null]);
    expect(threadSummaries(h)[0]).toMatchObject({
      state: 'replied',
      unread: true,
      last_message: { text: '第二個結果' },
    });
    expect(states).toEqual(['working', 'idle', 'working', 'idle']);
  } finally {
    await s.app.close();
  }
});
test('changes settings only on the next turn; a failed change runs unchanged and adds one Sakkan line', async ({
  f,
}) => {
  const { id, body, session } = await conversation(f, 'claude-code');
  const a = fake('claude-code');
  const applyModel = vi.fn(async (_choice: object) => {});
  const open = a.adapter.open;
  a.adapter.open = async (ctx) => ({ ...(await open(ctx)), applyModel });
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  const choice = { model: 'fixture-model', effort: 'high' };
  const patch = async (payload: object) => {
    const r = await s.app.inject({
      method: 'PATCH',
      url: `/api/works/${id}/sessions/${session.id}/model`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
      payload,
    });
    expect(r.statusCode, r.body).toBe(200);
  };
  try {
    const { thread } = await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(1));
    await patch(choice);
    await s.send(id, { ...body, client_key: ulid() });
    expect(applyModel).not.toHaveBeenCalled();
    a.done(0);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
    expect(applyModel).toHaveBeenCalledExactlyOnceWith(choice);
    await s.send(id, { ...body, client_key: ulid() });
    a.done(1);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(3));
    expect(applyModel).toHaveBeenCalledTimes(1);
    applyModel.mockRejectedValueOnce(new AgentFailure('fixture refused'));
    await patch({ ...choice, effort: 'low' });
    await s.send(id, { ...body, client_key: ulid() });
    a.done(2);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(4));
    a.done(3, '原模型照常回覆');
    await vi.waitFor(() => {
      const messages = threadDetail(h, thread.id).messages.map((row) => row.message);
      const warnings = messages.filter((m) => m.author === SAKKAN_AUTHOR);
      expect(warnings.map((m) => m.text)).toEqual([expect.stringContaining('fixture refused')]);
      expect(messages.some((m) => m.text === '原模型照常回覆')).toBe(true);
      expect(messages.filter((m) => m.role === 'user').map((m) => m.status)).toEqual(Array(4).fill('resolved'));
    });
    applyModel.mockRejectedValueOnce(new ModelDefaultUnavailable('找不到預設模型'));
    await patch({ model: null, effort: null });
    const interrupted = await s.send(id, { ...body, client_key: ulid() });
    await vi.waitFor(() =>
      expect(threadDetail(h, thread.id).messages.find((m) => m.message.id === interrupted.message.id)?.can_retry).toBe(
        true,
      ),
    );
    expect(a.run).toHaveBeenCalledTimes(4);
  } finally {
    await s.app.close();
  }
});
test('a reply from the MCP reply service during this turn suppresses only its automatic reply', async ({ f }) => {
  const { id, body, agent } = await conversation(f);
  const a = fake();
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  try {
    const { thread, message } = await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledOnce());
    const [context] = vi.mocked(a.adapter.open).mock.calls[0];
    const response = await s.app.inject({
      method: 'POST',
      url: new URL(context.mcp.url).pathname,
      headers: { host, authorization: `Bearer ${context.mcp.token}`, accept: 'application/json, text/event-stream' },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'reply',
          arguments: { thread_id: thread.id, message_ids: [message.id], text: '工具回覆', author: 'ink' },
        },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().result.isError).not.toBe(true);
    expect(threadSummaries(h)[0].state).toBe('replied');
    expect(getSession(h, thread.session_id).writer_mode).toBe('managed');
    const early = await s.app.inject({
      method: 'POST',
      url: `/api/works/${id}/sessions/${thread.session_id}/handoff`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
    expect(early.statusCode).toBe(409);
    expect(a.close).not.toHaveBeenCalled();
    a.done(0, '重複結果');
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
    const rows = threadDetail(h, thread.id).messages;
    expect(rows.map((r) => r.message.text)).toEqual([body.text, '工具回覆']);
    expect(rows[0].message.status).toBe('resolved');
    const next = await s.send(id, { ...body, client_key: ulid(), text: '第二個問題' });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
    agentReply(h, `agent:${agent.id}`, thread.id, '補充第一則', { answers: [message.id] });
    agentReply(h, `agent:${agent.id}`, thread.id, '一般通知');
    a.done(1, '第二個答案');
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledTimes(2));
    const second = threadDetail(h, thread.id).messages;
    expect(second.find((r) => r.message.id === next.message.id)?.message.status).toBe('resolved');
    expect(second.at(-1)?.message.text).toBe('第二個答案');
  } finally {
    await s.app.close();
  }
});
test('failed turn posts a Sakkan explanation, leaves the comment claimed and returns idle', async ({ f }) => {
  const { id, body, agent } = await conversation(f);
  const a = fake();
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  try {
    const { thread, message } = await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalled());
    resolveMessages(h, `agent:${agent.id}`, [message.id]);
    a.finish[0]({ text: '', ok: false, error: '找不到 pi 指令' });
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
    const rows = threadDetail(h, thread.id).messages;
    expect(rows[0].message.status).toBe('claimed');
    expect(rows[1].message).toMatchObject({ author: SAKKAN_AUTHOR, text: '找不到 pi 指令' });
    expect(s.works.list()[0].busy).toBe(false);
  } finally {
    await s.app.close();
  }
});
test('a failed turn brings a hidden thread back with its explanation', async ({ f }) => {
  const { id, body } = await conversation(f);
  const a = fake();
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  try {
    const { thread } = await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalled());
    patchThread(h, thread.id, { hidden: true });
    expect(threadDetail(h, thread.id).thread.hidden).toBe(true);
    const events: CanvasEvent[] = [];
    h.listeners.add((e) => events.push(e));
    a.finish[0]({ text: '', ok: false, error: '找不到 pi 指令' });
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
    expect(threadDetail(h, thread.id).thread.hidden).toBe(false);
    expect(events.some((e) => e.type === 'thread.updated' && e.payload.hidden === false)).toBe(true);
  } finally {
    await s.app.close();
  }
});
test('managed turns pass screenshots and selection paths; an item-bound position follows current item geometry', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const { version, item } = await uploadImage(f, id, 'flower.png');
  const shot = await screenshot();
  const sel = {
    kind: 'element' as const,
    item_id: item.id,
    images: [{ item_id: item.id, version_id: version.id }],
    world_rect_json: { x: 0, y: 0, w: 100, h: 80 },
    screenshot: shot,
  };
  const a = fake();
  const s = await reopen(f, a.adapter);
  try {
    const first = await s.send(id, {
      ...body,
      selections: [
        sel,
        { kind: 'area', images: [], world_rect_json: { x: 999, y: 999, w: 2, h: 2 }, screenshot: shot },
      ],
    });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledOnce());
    const second = await s.send(id, {
      ...body,
      client_key: ulid(),
      text: 'second comment',
      selections: [sel],
      anchor_item_id: item.id,
      anchor_x: item.x + item.w / 4,
      anchor_y: item.y + item.h / 2,
    });
    expect(second.thread).toMatchObject({ anchor_item_id: item.id, anchor_u: 0.25, anchor_v: 0.5 });
    const moved = await s.app.inject({
      method: 'PATCH',
      url: `/api/works/${id}/items/${item.id}`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
      payload: { rev: item.rev, x: 125, y: -30, w: 200, h: 120, rotation: 90 },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    // The relative anchor and live item geometry stay authoritative if the world cache is stale.
    s.works.get(id).db.prepare('UPDATE threads SET anchor_x=0, anchor_y=0 WHERE id=?').run(second.thread.id);
    for (const [index, msg] of [first, second].entries()) {
      await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(index + 1));
      const [input] = a.run.mock.calls[index];
      const [context, text] = input.text.split('\n\n');
      expect(text).toBe(msg.message.text);
      const info = JSON.parse(context);
      expect(info).toMatchObject({
        work: s.works.get(id).work.title,
        thread_id: msg.thread.id,
        message_id: msg.message.id,
        position: index === 0 ? { x: 40, y: -12 } : { x: expect.closeTo(65), y: expect.closeTo(20) },
        place_here:
          'Omit x and y from place_item or an untargeted add_note. Sakkan places the result in the first free spot to the right of the commented item (or starting at a blank-canvas comment).',
      });
      expect(Object.keys(info).slice(0, 5)).toEqual(['work', 'thread_id', 'message_id', 'position', 'place_here']);
      expect(info.selections[0]).toMatchObject({
        item: 'flower.png',
        item_id: item.id,
        version: 1,
        version_id: version.id,
        normalized_rect: { x: 0, y: 0, w: 1, h: 1 },
        originals: msg.selections[0].image_refs_json,
        screenshot_path: expect.any(String),
      });
      expect(info.selections.map((r: { screenshot: number }) => r.screenshot)).toEqual(
        msg.selections.map((_, i) => i + 1),
      );
      expect(
        input.images.map((i) => createHash('sha256').update(Buffer.from(i.base64, 'base64')).digest('hex')),
      ).toEqual(msg.selections.map((sel) => sel.screenshot_blob));
      a.done(index);
    }
  } finally {
    await s.app.close();
  }
});
test('idle Claude closes after ten minutes and shutdown closes active processes', async ({ f }) => {
  const { id, body } = await conversation(f, 'claude-code');
  const a = fake('claude-code');
  const s = await reopen(f, a.adapter);
  try {
    await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalled());
    vi.useFakeTimers();
    a.done(0);
    await vi.advanceTimersByTimeAsync(599999);
    expect(a.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(a.close).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await s.send(id, { ...body, client_key: ulid() });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
  } finally {
    vi.useRealTimers();
    await s.app.close();
  }
  expect(a.close).toHaveBeenCalledTimes(2);
});
// This integration test also waits for the SDK subprocess and Windows job/descendant teardown during shutdown.
test(
  'restart recovers queued only from active works and persists Claude system/init before result',
  { timeout: 45_000 },
  async ({ f }) => {
    const { id, body, agent } = await conversation(f, 'claude-code');
    const old = await f.success('createMessage', { id }, body);
    claimMessages(f.works.get(id), `agent:${agent.id}`, [old.message.id]);
    const queued = await f.success(
      'createMessage',
      { id },
      { ...body, client_key: ulid(), text: 'wait-for-interrupt' },
    );
    const other = await conversation(f);
    await f.success('createMessage', { id: other.id }, other.body);
    await f.success('archiveWork', { id: other.id });
    const adapter = claudeAdapter(() => fileURLToPath(new URL('./fake-claude.mjs', import.meta.url)));
    const open = vi.spyOn(adapter, 'open');
    const s = await reopen(f, adapter, { recover: false });
    const h = s.works.get(id);
    try {
      const initialized = nextWorkEvent(h, (event) => {
        if (event.type !== 'session.updated' || event.payload.id !== body.session_id) return;
        // An idle transition without an ID means the turn failed before init.
        if (event.payload.native_session_id || event.payload.writer_mode === 'idle') return event.payload;
      });
      s.recoverQueued();
      expect(await initialized).toMatchObject({
        native_session_id: '8ec62bb8-15a5-40d8-afbc-4c31158c4401',
        writer_mode: 'managed',
      });
      expect(getSession(h, body.session_id).native_session_id).toBe('8ec62bb8-15a5-40d8-afbc-4c31158c4401');
      expect(open).toHaveBeenCalledOnce();
      expect(threadDetail(h, queued.thread.id).messages.map((m) => m.message.status)).toEqual(['claimed', 'claimed']);
      expect(s.works.get(other.id).db.prepare('SELECT status FROM messages').get()?.status).toBe('queued');
    } finally {
      await s.app.close();
    }
  },
);
test('upgrade skips pre-M4 queued comments once, preserves claimed and never sends skipped', async ({ f }) => {
  const { id, body, agent } = await conversation(f);
  const h = f.works.get(id);
  const first = await f.success('createMessage', { id }, body);
  claimMessages(h, `agent:${agent.id}`, [first.message.id]);
  await f.success('createMessage', { id }, { ...body, client_key: ulid() });
  h.db.exec(
    `${dropThreadAnchors} DROP TABLE permission_requests; DROP TABLE terminal_state; ALTER TABLE messages DROP COLUMN claimed_at; DELETE FROM schema_version WHERE version>=8`,
  );
  const a = fake();
  const s = await reopen(f, a.adapter);
  try {
    const work = s.works.get(id);
    expect(threadDetail(work, first.thread.id).messages.map((m) => m.message.status)).toEqual(['claimed', 'skipped']);
    expect(threadSummaries(work)[0].state).toBe('skipped');
    expect(a.run).not.toHaveBeenCalled();
    await s.send(id, { ...body, client_key: ulid() });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledOnce());
    a.done(0);
  } finally {
    await s.app.close();
  }
});
test('043: an idle exit replaces only that process; its late callback cannot evict the replacement', async ({ f }) => {
  const { id, body } = await conversation(f, 'claude-code');
  const a = fake('claude-code');
  const s = await reopen(f, a.adapter);
  const h = s.works.get(id);
  const idle = () =>
    nextWorkEvent(h, (e) => (e.type === 'agent.status' && e.payload.state === 'idle' ? true : undefined));
  try {
    const first = await s.send(id, body);
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(1));
    const [old] = vi.mocked(a.adapter.open).mock.calls[0];
    const firstIdle = idle();
    a.done(0);
    await firstIdle;
    old.onExit();
    await s.send(id, { ...body, client_key: ulid() });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
    expect(a.adapter.open).toHaveBeenCalledTimes(2);
    old.onExit();
    const secondIdle = idle();
    a.done(1);
    await secondIdle;
    await s.send(id, { ...body, client_key: ulid() });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(3));
    const thirdIdle = idle();
    a.done(2);
    await thirdIdle;
    expect(a.adapter.open).toHaveBeenCalledTimes(2);
    expect(
      threadDetail(h, first.thread.id)
        .messages.filter((m) => m.message.role === 'user')
        .map((m) => m.message.status),
    ).toEqual(['resolved', 'resolved', 'resolved']);
  } finally {
    await s.app.close();
  }
});

for (const legacy of [true, false]) {
  test(`044: restart explains the interrupted ${legacy ? 'legacy' : 'leased'} message once and runs only queued input`, async ({
    f,
  }) => {
    const { id, session, agent, body } = await conversation(f);
    const h = f.works.get(id);
    const actor = `agent:${agent.id}` as const;
    const earlier = await f.success('createMessage', { id }, body);
    claimMessages(h, actor, [earlier.message.id]);
    const broken = await f.success(
      'createMessage',
      { id },
      { ...body, client_key: ulid(), text: '留下原文與原來的認領時間' },
    );
    claimMessages(h, actor, [broken.message.id]);
    const since = h.db.prepare('SELECT claimed_at FROM messages WHERE id=?').get(broken.message.id)!.claimed_at;
    sessionWriter(h, session.id, 'managed');
    if (!legacy) h.db.prepare('UPDATE sessions SET lease_id=? WHERE id=?').run(broken.message.id, session.id);
    resolveMessages(h, actor, [broken.message.id]); // A tool resolved early; the managed turn never finished.
    const a = fake();
    const s = await reopen(f, a.adapter);
    const restored = s.works.get(id);
    try {
      s.recoverQueued();
      const rows = threadDetail(restored, broken.thread.id).messages.map((m) => m.message);
      expect(rows).toHaveLength(3);
      expect(rows[1]).toMatchObject({ text: broken.message.text, status: 'claimed', claimed_at: since });
      expect(rows[2]).toMatchObject({
        author: SAKKAN_AUTHOR,
        text: '這則留言沒有完成：Sakkan 重開時中斷了，已經做的部分可能已經生效，沒有自動重做。',
      });
      expect(threadSummaries(restored)[0]).toMatchObject({ state: 'replied', working_since: null });
      expect(getSession(restored, session.id)).toMatchObject({ writer_mode: 'idle', lease_id: null });
      expect(a.run).not.toHaveBeenCalled();
      const next = await s.send(id, { ...body, client_key: ulid(), text: '只有這則可以執行' });
      await vi.waitFor(() => expect(a.run).toHaveBeenCalledOnce());
      expect(JSON.parse(a.run.mock.calls[0][0].text.split('\n\n')[0]).message_id).toBe(next.message.id);
      expect(getSession(restored, session.id).lease_id).toBe(next.message.id);
      a.done(0);
      await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
      expect(getSession(restored, session.id).lease_id).toBeNull();
    } finally {
      await s.app.close();
    }
  });
}

for (const phase of ['claim', 'explanation', 'release'] as const) {
  test(`045: DB failure during ${phase} releases the cached process and pending turn; the next wake succeeds`, async ({
    f,
  }) => {
    const { id, body, session } = await conversation(f, 'claude-code');
    const h = f.works.get(id),
      a = fake('claude-code');
    const runner = new AgentRunner(f.works, registry(a.adapter), randomUUID());
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await f.success('createMessage', { id }, body);
      runner.wake(h, session.id);
      await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(1));
      a.done(0);
      await vi.waitFor(() => expect(h.pending).toBe(0));
      expect(a.close).not.toHaveBeenCalled();
      const broken = await f.success('createMessage', { id }, { ...body, client_key: ulid() });
      const when =
        phase === 'claim'
          ? "BEFORE UPDATE OF writer_mode ON sessions WHEN NEW.writer_mode='managed'"
          : phase === 'release'
            ? "BEFORE UPDATE OF writer_mode ON sessions WHEN NEW.writer_mode='idle'"
            : "BEFORE INSERT ON messages WHEN NEW.author='Sakkan'";
      h.db.exec(`CREATE TEMP TRIGGER inject_failure ${when} BEGIN SELECT RAISE(ABORT,'fixture write failure'); END`);
      runner.wake(h, session.id);
      if (phase !== 'claim') {
        await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(2));
        a.finish[1]({ ok: false, text: '', error: '測試中斷' });
      }
      await vi.waitFor(() => expect(error).toHaveBeenCalledWith('無法處理畫布留言，請檢查作品資料庫及 agent 程序'));
      expect(a.close).toHaveBeenCalledOnce();
      expect(h.pending).toBe(0);
      expect(getSession(h, session.id).writer_mode).toBe(phase === 'release' ? 'managed' : 'idle');
      expect(h.db.prepare('SELECT status FROM messages WHERE id=?').get(broken.message.id)?.status).toBe(
        phase === 'claim' ? 'queued' : 'claimed',
      );
      h.db.exec('DROP TRIGGER inject_failure');
      if (phase !== 'claim') await f.success('createMessage', { id }, { ...body, client_key: ulid(), text: '下一輪' });
      runner.wake(h, session.id);
      const n = phase === 'claim' ? 2 : 3;
      await vi.waitFor(() => expect(a.run).toHaveBeenCalledTimes(n));
      expect(a.adapter.open).toHaveBeenCalledTimes(2);
      if (phase !== 'claim') expect(a.run.mock.calls.at(-1)![0].text.endsWith('下一輪')).toBe(true);
      a.done(n - 1);
      await vi.waitFor(() => expect(h.pending).toBe(0));
      expect(f.works.list()[0].busy).toBe(false);
      if (phase !== 'claim')
        expect(
          threadDetail(h, broken.thread.id).messages.filter(
            (m) =>
              m.message.author === SAKKAN_AUTHOR &&
              m.message.text === '這則留言沒有完成：Sakkan 沒能記下這一輪的結果，沒有自動重做。',
          ),
        ).toHaveLength(1);
    } finally {
      await runner.close();
      error.mockRestore();
    }
  });
}

test('123: restoring a work re-watches its native sessions and wakes only its queued sessions', async ({ f }) => {
  const first = await conversation(f),
    other = await conversation(f);
  const h = f.works.get(first.id);
  const empty = await f.success('createSession', { id: first.id, agent_id: first.agent.id });
  saveNativeSession(h, empty.id, 'empty-terminal');
  const prior = await f.success('createMessage', { id: first.id }, first.body);
  claimMessages(h, `agent:${first.agent.id}`, [prior.message.id]);
  sessionWriter(h, first.session.id, 'managed');
  const queued = await f.success(
    'createMessage',
    { id: first.id },
    { ...first.body, client_key: ulid(), text: '在還原時繼續' },
  );
  await f.success('archiveWork', { id: first.id });
  const a = fake();
  const runner = new AgentRunner(f.works, registry(a.adapter), randomUUID());
  try {
    runner.recover();
    const watch = vi.spyOn(runner.terminal, 'watchRestored'),
      wake = vi.spyOn(runner, 'wake');
    await f.success('createMessage', { id: other.id }, other.body);
    await f.success('patchWork', { id: other.id }, { title: '改名不會喚醒佇列' });
    expect(wake).not.toHaveBeenCalled();
    const seq: number[] = [];
    h.listeners.add((e) => seq.push(e.seq));
    await f.success('restoreWork', { id: first.id });
    await vi.waitFor(() => expect(a.run).toHaveBeenCalledOnce());
    expect(JSON.parse(a.run.mock.calls[0][0].text.split('\n\n')[0]).message_id).toBe(queued.message.id);
    expect(seq).toEqual([...seq].sort((a, b) => a - b));
    expect(wake).toHaveBeenCalledExactlyOnceWith(h, first.session.id);
    expect(watch).toHaveBeenCalledExactlyOnceWith(h);
    a.done(0);
    await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
    expect(f.works.get(other.id).db.prepare('SELECT status FROM messages').get()?.status).toBe('queued');
    await runner.close();
    await f.success('archiveWork', { id: first.id });
    await f.success('restoreWork', { id: first.id });
    expect(watch).toHaveBeenCalledTimes(1);
  } finally {
    await runner.close();
  }
});

test('occupied terminal leaves queued comment untouched', async ({ f }) => {
  const { id, body } = await conversation(f);
  const first = await f.success('createMessage', { id }, body);
  const a = fake();
  a.adapter.terminalOccupied = vi.fn(async () => true);
  const r = new AgentRunner(f.works, registry(a.adapter), randomUUID());
  try {
    r.recover();
    await vi.waitFor(() => expect(a.adapter.terminalOccupied).toHaveBeenCalled());
    expect(a.run).not.toHaveBeenCalled();
    expect(threadDetail(f.works.get(id), first.thread.id).messages[0].message.status).toBe('queued');
  } finally {
    await r.close();
  }
});
