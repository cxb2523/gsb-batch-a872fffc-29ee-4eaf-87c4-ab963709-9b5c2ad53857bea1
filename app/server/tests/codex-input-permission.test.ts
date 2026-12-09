import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, vi } from 'vitest';
import { codexAdapter } from '../src/agents/codex.js';
import { adapters } from '../src/agents/registry.js';
import { AgentRunner } from '../src/agents/runner.js';
import { DebugLog } from '../src/debug-log.js';
import { mcpAgentToken } from '../src/http/security.js';
import type { AgentContext, AgentProcess } from '../src/agents/adapter.js';
import { conversation } from './discussion-fixture.js';
import { test } from './fixture.js';

const mcp = { url: 'http://127.0.0.1:8800/never-contacted', token: 'fake-canvas-value' };
const fake = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const makeAdapter = (cfg = {}) =>
  codexAdapter(() => ({ command: process.execPath, args: [fake, JSON.stringify(cfg)] }));
const opened = new Set<AgentProcess>();
afterEach(async () => {
  await Promise.all([...opened].map((p) => p.close()));
  opened.clear();
});

test('codexPermission supports free-text, secret password, number, and integer prompts', async () => {
  const ask = vi.fn<AgentContext['ask']>();
  const ctx: AgentContext = {
    cwd: process.cwd(),
    nativeSessionId: null,
    mcp,
    ask,
    onExit: vi.fn(),
    onSessionId: vi.fn(),
  };
  const proc = await makeAdapter({
    early: true,
    questions: [
      { id: 'note', header: '標題', question: '想取什麼名字？', isSecret: false, options: null },
      { id: 'token', header: '金鑰', question: '請輸入 API 金鑰', isSecret: true, options: null },
    ],
    formFields: {
      title: { type: 'string', title: '名稱', minLength: 2, maxLength: 20 },
      secretKey: { type: 'string', title: '金鑰', format: 'password' },
      scale: { type: 'number', title: '縮放', minimum: 0.5, maximum: 4 },
      count: { type: 'integer', title: '張數', minimum: 1, maximum: 10 },
      optionalNote: { type: 'string', title: '備註' },
    },
    formRequired: ['title', 'secretKey', 'count'],
  }).open(ctx);
  opened.add(proc);

  ask.mockResolvedValueOnce('立繪草稿').mockResolvedValueOnce('top-secret-key-999');
  const qRes = await proc.run({ text: 'questions', images: [] });
  expect(qRes.ok).toBe(true);
  expect(JSON.parse(qRes.text)).toEqual({
    answers: {
      note: { answers: ['立繪草稿'] },
      token: { answers: ['top-secret-key-999'] },
    },
  });
  expect(ask.mock.calls[0]?.[0]).toMatchObject({
    kind: 'input',
    title: 'Codex 想問你：標題',
    input: { type: 'text', required: true },
  });
  expect(ask.mock.calls[1]?.[0]).toMatchObject({
    kind: 'input',
    title: 'Codex 想問你：金鑰',
    input: { type: 'password', required: true },
  });

  ask
    .mockResolvedValueOnce('accept')
    .mockResolvedValueOnce('封底稿')
    .mockResolvedValueOnce('pw-12345')
    .mockResolvedValueOnce('1.5')
    .mockResolvedValueOnce('3')
    .mockResolvedValueOnce('');
  const formRes = await proc.run({ text: 'mcp', images: [] });
  expect(formRes.ok).toBe(true);
  expect(JSON.parse(formRes.text)).toEqual({
    action: 'accept',
    content: { title: '封底稿', secretKey: 'pw-12345', scale: 1.5, count: 3 },
    _meta: null,
  });
  expect(ask.mock.calls[4]?.[0]).toMatchObject({ kind: 'input', input: { type: 'password', required: true } });
  expect(ask.mock.calls[5]?.[0]).toMatchObject({ kind: 'input', input: { type: 'number', minimum: 0.5, maximum: 4 } });
  expect(ask.mock.calls[6]?.[0]).toMatchObject({
    kind: 'input',
    input: { type: 'integer', required: true, minimum: 1, maximum: 10 },
  });

  // Cancel on any input field returns cancel cleanly.
  ask.mockResolvedValueOnce('accept').mockResolvedValueOnce(null);
  const cancelledRes = await proc.run({ text: 'mcp', images: [] });
  expect(JSON.parse(cancelledRes.text)).toEqual({ action: 'cancel', content: null, _meta: null });
});

test('end-to-end Codex password and integer input delivers in memory without persisting secrets to DB, events, or debug logs', async ({
  f,
}) => {
  const secret = 'ULTRA_SECRET_TOKEN_XYZ_987654321';
  const { id, agent, body } = await conversation(f, 'codex');
  const h = f.works.get(id);
  const { thread } = await f.success('createMessage', { id }, { ...body, text: 'mcp' });
  const codex = makeAdapter({
    early: true,
    forceAsk: 'mcp',
    expectedToken: mcpAgentToken('fake-canvas-value', id, agent.id),
    formFields: {
      apiPassword: { type: 'string', title: '密碼', format: 'password' },
      retries: { type: 'integer', title: '重試次數', minimum: 1, maximum: 5 },
    },
    formRequired: ['apiPassword', 'retries'],
  });
  const runner = new AgentRunner(f.works, { ...adapters, codex }, 'fake-canvas-value');
  const log = new DebugLog(f.env.platform);
  try {
    await log.run(async () => {
      runner.wake(h, body.session_id);
      const waitForPending = async () => {
        await vi.waitFor(async () => expect((await f.success('getWork', { id })).permissions).toHaveLength(1), {
          timeout: 10_000,
        });
        return (await f.success('getWork', { id })).permissions[0]!;
      };
      // 1. Confirm elicitation
      const confirmReq = await waitForPending();
      expect(confirmReq.kind).toBe('confirm');
      expect(
        (
          await f.inject({
            method: 'POST',
            url: `/api/works/${id}/permissions/${confirmReq.id}`,
            payload: { option_id: 'accept' },
          })
        ).statusCode,
      ).toBe(200);

      // 2. Password input field: reject empty, then submit secret
      const pwReq = await waitForPending();
      expect(pwReq.kind).toBe('input');
      expect(pwReq.input_json).toMatchObject({ type: 'password', required: true });
      expect(
        (
          await f.inject({
            method: 'POST',
            url: `/api/works/${id}/permissions/${pwReq.id}`,
            payload: { option_id: 'submit', value: '' },
          })
        ).statusCode,
      ).toBe(400);
      const pwAnswer = await f.inject({
        method: 'POST',
        url: `/api/works/${id}/permissions/${pwReq.id}`,
        payload: { option_id: 'submit', value: secret },
      });
      expect(pwAnswer.statusCode).toBe(200);
      expect(pwAnswer.body).not.toContain(secret);

      // 3. Integer input field: reject decimal & out-of-range, then submit valid integer
      const intReq = await waitForPending();
      expect(intReq.kind).toBe('input');
      expect(intReq.input_json).toMatchObject({ type: 'integer', required: true, minimum: 1, maximum: 5 });
      for (const bad of ['2.5', '0', '9', 'abc']) {
        expect(
          (
            await f.inject({
              method: 'POST',
              url: `/api/works/${id}/permissions/${intReq.id}`,
              payload: { option_id: 'submit', value: bad },
            })
          ).statusCode,
        ).toBe(400);
      }
      expect(
        (
          await f.inject({
            method: 'POST',
            url: `/api/works/${id}/permissions/${intReq.id}`,
            payload: { option_id: 'submit', value: '4' },
          })
        ).statusCode,
      ).toBe(200);

      // Wait for Codex reply confirming it received both secret and integer.
      await vi.waitFor(
        async () => {
          const detail = await f.success('getThread', { id, thread_id: thread.id });
          expect(detail.messages.some((m) => m.message.role === 'agent')).toBe(true);
        },
        { timeout: 10_000 },
      );
      const detail = await f.success('getThread', { id, thread_id: thread.id });
      const reply = detail.messages.find((m) => m.message.role === 'agent')!.message.text;
      expect(JSON.parse(reply)).toEqual({
        action: 'accept',
        content: { apiPassword: secret, retries: 4 },
        _meta: null,
      });

      // Security assertions: secret NEVER persisted in permission_requests, permission events, or DebugLog.
      const permRows = JSON.stringify(h.db.prepare('SELECT * FROM permission_requests').all());
      expect(permRows).not.toContain(secret);
      const permEvents = JSON.stringify(h.db.prepare("SELECT * FROM events WHERE type LIKE 'permission.%'").all());
      expect(permEvents).not.toContain(secret);
    });
    const logsDir = join(f.env.platform, 'logs');
    const [logFile] = await readdir(logsDir);
    const logContent = await readFile(join(logsDir, logFile!), 'utf8');
    expect(logContent).not.toContain(secret);
    expect(logContent).toContain('已輸入密碼');
  } finally {
    await runner.close();
    log.close();
  }
});
