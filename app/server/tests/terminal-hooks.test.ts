import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from './fixture.js';
import { screenshot } from './discussion-fixture.js';
import { terminalFixture } from './terminal-fixture.js';
import extension from '../src/agents/pi-extension.js';
import { rest } from '@sakkan/shared';
import * as hookClient from '../src/agents/hook-client.js';
import { origin, mcpUrl } from '../src/agents/terminal-files.js';

async function shot() {
  return [
    {
      kind: 'area' as const,
      world_rect_json: { x: 0, y: 0, w: 10, h: 20 },
      images: [],
      screenshot: await screenshot(),
    },
  ];
}
test('Claude Stop returns batched feedback with canvas positions and accepts new work during stop_hook_active', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'claude-code');
  try {
    expect((await t.handoff()).statusCode).toBe(200);
    const session = t.state().native_session_id!;
    const project = join(t.config, 'projects', 'fake-work');
    mkdirSync(project, { recursive: true });
    const dir = join(t.config, 'sessions');
    mkdirSync(dir);
    writeFileSync(join(dir, 'fake.json'), JSON.stringify({ sessionId: session, pid: process.pid }));
    const path = join(project, session + '.jsonl');
    const assistant = (text: string) =>
      appendFileSync(
        path,
        JSON.stringify({
          sessionId: session,
          type: 'assistant',
          uuid: randomUUID(),
          message: {
            content: [
              { type: 'thinking', thinking: 'private' },
              { type: 'text', text },
            ],
          },
        }) + '\n',
      );
    const stop = (active: boolean) =>
      t.inject(
        '/api/agent/hooks/claude-stop',
        { work: t.id, agent: t.agent.id, session, transcript_path: path, stop_hook_active: active },
        true,
      );
    const first = await t.send('first', await shot());
    const second = await t.send('second');
    assistant('只留在終端');
    const r = await stop(false);
    expect(r.statusCode).toBe(200);
    const { decision, reason } = r.json();
    expect(decision).toBe('block');
    expect(reason).toMatch(/^\{/);
    const [firstContext, firstText, secondContext, secondText] = reason.split('\n\n');
    expect(firstText).toBe('first');
    expect(JSON.parse(firstContext)).toMatchObject({
      work: t.h.work.title,
      thread_id: first.thread.id,
      message_id: first.message.id,
      position: { x: 40, y: -12 },
      selections: [{ screenshot: 1, screenshot_path: expect.any(String) }],
    });
    expect(secondText).toBe('second');
    expect(JSON.parse(secondContext)).toEqual({
      work: t.h.work.title,
      thread_id: second.thread.id,
      message_id: second.message.id,
      position: { x: 40, y: -12 },
      selections: [],
    });
    expect(secondContext).not.toContain('place_here');
    expect(t.messages().map((m) => m.status)).toEqual(['claimed', 'claimed']);
    expect((await stop(true)).json()).toEqual({});
    expect((await t.handoff()).statusCode).toBe(409);
    await t.send('third');
    assistant('第一批結果');
    expect((await stop(true)).json().reason).toContain('third');
    assistant('第二批結果');
    expect((await stop(true)).json()).toEqual({});
    expect(t.messages().map((m) => [m.text, m.status])).toEqual([
      ['first', 'resolved'],
      ['second', 'resolved'],
      ['third', 'resolved'],
      ['第一批結果', null],
      ['第二批結果', null],
    ]);
  } finally {
    await t.stop();
  }
});
test('Stop script accepts SDK stdin and exits 0 silently with the server offline', async ({ f }) => {
  const script = fileURLToPath(new URL('../src/agents/claude-stop-hook.ts', import.meta.url));
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', script, 'http://127.0.0.1:1', randomUUID(), randomUUID(), join(f.env.platform, 'token')],
    { stdio: 'pipe', windowsHide: true },
  );
  let out = '',
    err = '';
  child.stdout.on('data', (v) => (out += v));
  child.stderr.on('data', (v) => (err += v));
  const exited = once(child, 'close');
  child.stdin.end(
    JSON.stringify({
      hook_event_name: 'Stop',
      session_id: randomUUID(),
      transcript_path: join(f.dir, 'fake.jsonl'),
      stop_hook_active: false,
    }),
  );
  expect(await exited).toEqual([0, null]);
  expect([out, err]).toEqual(['', '']);
});
test('pi extension sends feedback with a canvas position, attaches images once, and yields after 30s offline', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'pi');
  type Pi = Parameters<typeof extension>[0];
  type Handler = Parameters<NonNullable<Pi['on']>>[1];
  const handlers = new Map<string, Handler>(),
    sendUserMessage = vi.fn();
  try {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    await t.handoff();
    const session = t.state().native_session_id!,
      file = join(f.dir, 'example.jsonl');
    const config = { origin, mcpUrl: mcpUrl(t.id, t.agent.id), work: t.id, agent: t.agent.id, tokenPath: t.tokenPath };
    const request = vi.spyOn(hookClient, 'postHook').mockImplementation(async (_config, name, body) => {
      const r = await t.inject(rest[name].path, body, true);
      expect(r.statusCode).toBe(200);
      return r.json();
    });
    extension(
      {
        registerMcpServer: vi.fn(),
        sendUserMessage,
        on: (e, fn) => {
          handlers.set(e, fn);
        },
      },
      config,
    );
    const entry = {
      id: '1',
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text' as const, text: 'private' }] },
    };
    const branch = [entry];
    const ctx = {
      sessionManager: { getBranch: () => branch, getSessionId: () => session, getSessionFile: () => file },
    };
    const emit = (name: string) => handlers.get(name)!({}, ctx);
    await emit('session_start');
    expect(t.state().native_session_id).toBe(file);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10000);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const selections = await shot();
    const comment = await t.send('comment', selections);
    await emit('agent_settled');
    await emit('agent_settled');
    expect(sendUserMessage).toHaveBeenCalledOnce();
    expect(sendUserMessage.mock.calls[0][0]).toEqual([
      { type: 'text', text: expect.stringMatching(/^\{.*\}\n\ncomment$/) },
      { type: 'image', data: selections[0].screenshot.split(',')[1], mimeType: 'image/png' },
    ]);
    expect(JSON.parse(sendUserMessage.mock.calls[0][0][0].text.split('\n\n')[0])).toMatchObject({
      work: t.h.work.title,
      thread_id: comment.thread.id,
      message_id: comment.message.id,
      position: { x: 40, y: -12 },
      selections: [{ screenshot: 1, screenshot_path: expect.any(String) }],
    });
    branch.push(
      { id: 'user', type: 'message', message: { role: 'user', content: [sendUserMessage.mock.calls[0][0][0]] } },
      { ...entry, id: '2', message: { role: 'assistant', content: [{ type: 'text', text: 'terminal answer' }] } },
    );
    await emit('agent_settled');
    expect(t.messages().map((m) => [m.text, m.status])).toEqual([
      ['comment', 'resolved'],
      ['terminal answer', null],
    ]);
    request.mockRejectedValue(new Error('offline'));
    await emit('agent_settled');
    await emit('session_shutdown');
    const calls = request.mock.calls.length;
    await t.send('pending');
    await vi.advanceTimersByTimeAsync(29000);
    expect(t.open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).toHaveBeenCalledTimes(calls);
    expect(t.open).toHaveBeenCalledOnce();
    expect(t.open.mock.calls[0][0].nativeSessionId).toBe(file);
    t.done();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await t.stop();
  }
});
