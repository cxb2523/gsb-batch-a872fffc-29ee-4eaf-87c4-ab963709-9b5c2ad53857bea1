import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { ulid } from 'ulid';
import { SAKKAN_AUTHOR, type BuiltinAgentKind } from '@sakkan/shared';
import {
  AgentFailure,
  isRecoverableSessionError,
  SESSION_FORK_WARNING,
  SESSION_RESUME_WARNING,
  type AgentAdapter,
} from '../src/agents/adapter.js';
import { acpAdapter } from '../src/agents/acp.js';
import { claudeAdapter } from '../src/agents/claude.js';
import { codexAdapter } from '../src/agents/codex.js';
import { ModelDefaultUnavailable, ModelRollbackFailure } from '../src/agents/model-control.js';
import { piAdapter } from '../src/agents/pi.js';
import { adapters as registeredAdapters } from '../src/agents/registry.js';
import { getSession, nativeSessionOptions, saveNativePosition, saveNativeSession } from '../src/db/agents.js';
import { threadDetail } from '../src/db/discussion.js';
import { DebugLog } from '../src/debug-log.js';
import { createServer } from '../src/http/app.js';
import { conversation } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';

const fake = (name: string) => fileURLToPath(new URL(`./fake-${name}.mjs`, import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

function makeAdapters(opts: { codex?: object; acp?: object; piArgs?: string[] } = {}) {
  return {
    ...registeredAdapters,
    'claude-code': claudeAdapter(() => fake('claude')),
    codex: codexAdapter(() => ({
      command: process.execPath,
      args: [fake('codex'), JSON.stringify({ expectedToken: null, ...(opts.codex ?? {}) })],
    })),
    pi: piAdapter(() => ({
      command: process.execPath,
      args: [fake('pi'), ...(opts.piArgs ?? [])],
    })),
    agy: acpAdapter({ kind: 'agy', command: 'agy', args: [fake('acp'), JSON.stringify(opts.acp ?? {})] }, () => ({
      command: process.execPath,
      args: [],
    })),
  };
}

async function bootServer(f: TestEnv, adapters: Record<BuiltinAgentKind, AgentAdapter>) {
  await f.app.close();
  const server = await createServer(f.env, { adapters });
  server.recoverQueued();
  return server;
}

async function sendComment(
  server: Awaited<ReturnType<typeof createServer>>,
  f: TestEnv,
  workId: string,
  body: { session_id: string; text: string; anchor_x: number; anchor_y: number; client_key: string },
) {
  const res = await server.app.inject({
    method: 'POST',
    url: `/api/works/${workId}/messages`,
    headers: { host, cookie: `sakkan=${f.cookie}` },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { message: { id: string }; thread: { id: string } };
}

it('classifies recoverable session errors vs non-recoverable system errors', () => {
  // Recoverable fork / resume errors
  expect(isRecoverableSessionError(new Error('Session abc not found'), false)).toBe(true);
  expect(isRecoverableSessionError(new Error('No conversation found with session ID: x'), false)).toBe(true);
  expect(isRecoverableSessionError(new Error('Unknown cursor'), false)).toBe(true);
  expect(isRecoverableSessionError(new SyntaxError('Unexpected token in JSON'), false)).toBe(true);
  expect(isRecoverableSessionError(new AgentFailure('Claude Code 程序已結束'), false)).toBe(true);
  expect(
    isRecoverableSessionError(
      Object.assign(new Error('ENOENT: no such file, open /tmp/a.jsonl'), { code: 'ENOENT' }),
      false,
    ),
  ).toBe(true);

  // Non-recoverable: stopped / interrupted / cancelled
  expect(isRecoverableSessionError(new Error('Session abc not found'), true)).toBe(false);
  expect(isRecoverableSessionError(Object.assign(new Error('aborted'), { name: 'AbortError' }), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('Codex 已中斷這一輪'), false)).toBe(false);
  expect(isRecoverableSessionError(Object.assign(new Error('cancelled'), { code: -32800 }), false)).toBe(false);

  // Non-recoverable: auth / login
  expect(isRecoverableSessionError(new Error('401 unauthorized'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('Authentication required'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('not logged in'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('invalid api key'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('please login first'), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('agy 還沒登入，請在終端執行 agy 登入'), false)).toBe(false);

  // Non-recoverable: quota / rate limit
  expect(isRecoverableSessionError(new Error('429 rate limit exceeded'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('quota exceeded'), false)).toBe(false);
  expect(isRecoverableSessionError(new Error('usage limit reached'), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('agent 的使用額度已達上限'), false)).toBe(false);

  // Non-recoverable: missing executable / startup / model errors
  expect(isRecoverableSessionError(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }), false)).toBe(
    false,
  );
  expect(isRecoverableSessionError(Object.assign(new Error('EACCES'), { code: 'EACCES' }), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('找不到 claude 指令，請確認已安裝並加入 PATH'), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('pi 程序無法啟動'), false)).toBe(false);
  expect(isRecoverableSessionError(new AgentFailure('agy 的 ACP 版本不受支援'), false)).toBe(false);
  expect(isRecoverableSessionError(new ModelDefaultUnavailable('missing default'), false)).toBe(false);
  expect(isRecoverableSessionError(new ModelRollbackFailure('rollback failed'), false)).toBe(false);
});

test('SessionRunner deduplicates onSessionWarning per turn without touching model settings or blocking reply', async ({
  f,
}) => {
  const { id, body, session } = await conversation(f, 'claude-code');
  const applyModel = vi.fn(async () => {});
  const stub: AgentAdapter = {
    kind: 'claude-code',
    idleMs: 600_000,
    terminalCommand: () => 'claude',
    terminalOccupied: async () => false,
    listModels: async () => ({ models: [] }),
    open: vi.fn(async (ctx) => {
      ctx.onSessionWarning?.(SESSION_RESUME_WARNING);
      ctx.onSessionWarning?.(SESSION_RESUME_WARNING);
      return {
        nativeSessionId: 'new-session',
        applyModel,
        run: async () => ({ ok: true, text: '畫布已處理完成' }),
        interrupt: async () => {},
        close: async () => {},
      };
    }),
  };
  const server = await bootServer(f, { ...registeredAdapters, 'claude-code': stub });
  try {
    const h = server.works.get(id);
    const { message, thread } = await sendComment(server, f, id, {
      ...body,
      client_key: ulid(),
      text: '請幫我看這張圖',
    });
    await vi.waitFor(() =>
      expect(h.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('resolved'),
    );
    const rows = threadDetail(h, thread.id).messages.map((m) => m.message);
    expect(rows.filter((m) => m.author === SAKKAN_AUTHOR).map((m) => m.text)).toEqual([SESSION_RESUME_WARNING]);
    expect(rows.at(-1)?.text).toBe('畫布已處理完成');
    await sendComment(server, f, id, { ...body, client_key: ulid(), text: '第二輪' });
    await vi.waitFor(() =>
      expect(h.db.prepare("SELECT COUNT(*) c FROM messages WHERE status='resolved'").get()?.c).toBe(2),
    );
    // Applied model choice remained valid across turns (applyModel not re-invoked).
    expect(stub.open).toHaveBeenCalledTimes(1);
    expect(applyModel).not.toHaveBeenCalled();
  } finally {
    await server.app.close();
  }
});

test.for([
  { kind: 'claude-code' as const, label: 'claude fork fallback' },
  { kind: 'codex' as const, label: 'codex fork fallback', codex: { rejectFork: true } },
  { kind: 'pi' as const, label: 'pi fork fallback', position: 'missing' },
  { kind: 'agy' as const, label: 'acp fork fallback', acp: { fork: true, rejectCursor: true, cursors: true } },
])('$label creates a fresh session, clears fork_pending, warns via Sakkan, and replies', async (spec, { f }) => {
  const { id, session, body } = await conversation(f, spec.kind);
  const h = f.works.get(id);
  const oldId = spec.kind === 'pi' ? join(f.dir, 'missing-pi.jsonl') : `old-${randomUUID()}`;
  if (spec.kind === 'claude-code') {
    const config = join(f.dir, 'claude-missing');
    mkdirSync(config, { recursive: true });
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  }
  if (spec.kind === 'pi' && spec.position) {
    writeFileSync(oldId, JSON.stringify({ type: 'session', id: randomUUID() }) + '\n');
  }
  saveNativeSession(h, session.id, oldId);
  saveNativePosition(h, session.id, oldId, spec.position ?? 'saved-cursor');
  h.db.prepare('UPDATE sessions SET fork_pending=1 WHERE id=?').run(session.id);

  const server = await bootServer(f, makeAdapters({ codex: spec.codex, acp: spec.acp }));
  try {
    const work = server.works.get(id);
    const text = spec.kind === 'claude-code' ? 'copy-fixture fork' : '檢查一下';
    const { message, thread } = await sendComment(server, f, id, { ...body, client_key: ulid(), text });
    await vi.waitFor(
      () => expect(work.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('resolved'),
      { timeout: 10_000 },
    );
    expect(getSession(work, session.id).native_session_id).not.toBe(oldId);
    expect(getSession(work, session.id).native_session_id).toEqual(expect.any(String));
    expect(nativeSessionOptions(work, session.id).forkPending).toBe(false);
    const replies = work.db
      .prepare("SELECT author,text FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid")
      .all(thread.id);
    expect(replies[0]).toEqual({ author: SAKKAN_AUTHOR, text: SESSION_FORK_WARNING });
    expect(replies).toHaveLength(2);
    expect(replies[1].author).not.toBe(SAKKAN_AUTHOR);
  } finally {
    await server.app.close();
  }
});

test.for([
  { kind: 'claude-code' as const, label: 'claude resume exit', env: { SAKKAN_FAKE_CLAUDE_FAIL_RESUME: 'exit' } },
  {
    kind: 'claude-code' as const,
    label: 'claude resume error result',
    env: { SAKKAN_FAKE_CLAUDE_FAIL_RESUME: 'result' },
  },
  {
    kind: 'codex' as const,
    label: 'codex resume rpc fail',
    codex: { failMethod: 'thread/resume', failMessage: 'thread not found' },
  },
  { kind: 'pi' as const, label: 'pi resume missing file' },
  { kind: 'pi' as const, label: 'pi resume rpc fail', env: { SAKKAN_FAKE_PI_FAIL_RESUME: 'error' }, seedPiFile: true },
  {
    kind: 'agy' as const,
    label: 'acp session/resume fail',
    acp: { resume: true, failMethod: 'session/resume', failMessage: 'Session not found' },
  },
  {
    kind: 'agy' as const,
    label: 'acp session/load fail',
    acp: { load: true, failMethod: 'session/load', failMessage: 'Session not found' },
  },
])('$label falls back to a fresh session, warns via Sakkan, and replies', async (spec, { f }) => {
  for (const [k, v] of Object.entries(spec.env ?? {})) vi.stubEnv(k, v);
  const { id, session, body } = await conversation(f, spec.kind);
  const h = f.works.get(id);
  const oldId = spec.kind === 'pi' ? join(f.dir, 'old-pi.jsonl') : `old-${randomUUID()}`;
  if (spec.seedPiFile) writeFileSync(oldId, JSON.stringify({ type: 'session', id: randomUUID() }) + '\n');
  saveNativeSession(h, session.id, oldId);

  const server = await bootServer(f, makeAdapters({ codex: spec.codex, acp: spec.acp }));
  try {
    const work = server.works.get(id);
    const text = spec.kind === 'claude-code' ? 'copy-fixture resume' : '請接續處理';
    const { message, thread } = await sendComment(server, f, id, { ...body, client_key: ulid(), text });
    await vi.waitFor(
      () => expect(work.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('resolved'),
      { timeout: 10_000 },
    );
    expect(getSession(work, session.id).native_session_id).not.toBe(oldId);
    expect(getSession(work, session.id).native_session_id).toEqual(expect.any(String));
    const replies = work.db
      .prepare("SELECT author,text FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid")
      .all(thread.id);
    expect(replies[0]).toEqual({ author: SAKKAN_AUTHOR, text: SESSION_RESUME_WARNING });
    expect(replies).toHaveLength(2);
    expect(replies[1].author).not.toBe(SAKKAN_AUTHOR);
  } finally {
    await server.app.close();
  }
});

test.for([
  { kind: 'claude-code' as const, reason: '401', env: { SAKKAN_FAKE_CLAUDE_FAIL_RESUME: '401' } },
  { kind: 'claude-code' as const, reason: '429', env: { SAKKAN_FAKE_CLAUDE_FAIL_RESUME: '429' } },
  {
    kind: 'codex' as const,
    reason: '401',
    codex: { failMethod: 'thread/resume', failMessage: '401 unauthorized' },
  },
  {
    kind: 'codex' as const,
    reason: '429',
    codex: { failMethod: 'thread/fork', failMessage: '429 rate limit' },
    fork: true,
  },
  { kind: 'pi' as const, reason: '401', env: { SAKKAN_FAKE_PI_FAIL_RESUME: '401' }, seedPiFile: true },
  { kind: 'pi' as const, reason: '429', env: { SAKKAN_FAKE_PI_FAIL_RESUME: '429' }, seedPiFile: true, fork: true },
  {
    kind: 'agy' as const,
    reason: '401',
    acp: { resume: true, failMethod: 'session/resume', failCode: -32000, failMessage: '401 unauthorized' },
  },
  {
    kind: 'agy' as const,
    reason: '429',
    acp: { fork: true, failMethod: 'session/fork', failCode: -32002, failMessage: '429 rate limit' },
    fork: true,
  },
])('does NOT fall back on $kind $reason error and preserves original native_session_id', async (spec, { f }) => {
  for (const [k, v] of Object.entries(spec.env ?? {})) vi.stubEnv(k, v);
  const { id, session, body } = await conversation(f, spec.kind);
  const h = f.works.get(id);
  const oldId = spec.kind === 'pi' ? join(f.dir, 'auth-pi.jsonl') : `keep-${randomUUID()}`;
  if (spec.seedPiFile) writeFileSync(oldId, JSON.stringify({ type: 'session', id: randomUUID() }) + '\n');
  saveNativeSession(h, session.id, oldId);
  if (spec.fork) h.db.prepare('UPDATE sessions SET fork_pending=1 WHERE id=?').run(session.id);

  const server = await bootServer(f, makeAdapters({ codex: spec.codex, acp: spec.acp }));
  try {
    const work = server.works.get(id);
    const { message, thread } = await sendComment(server, f, id, {
      ...body,
      client_key: ulid(),
      text: '不應該降級',
    });
    await vi.waitFor(
      () =>
        expect(
          work.db.prepare("SELECT COUNT(*) c FROM messages WHERE thread_id=? AND role='agent'").get(thread.id)?.c,
        ).toBe(1),
      { timeout: 10_000 },
    );
    expect(getSession(work, session.id).native_session_id).toBe(oldId);
    expect(nativeSessionOptions(work, session.id).forkPending).toBe(!!spec.fork);
    expect(work.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('claimed');
    const [reply] = work.db
      .prepare("SELECT author,text FROM messages WHERE thread_id=? AND role='agent'")
      .all(thread.id) as { author: string; text: string }[];
    expect(reply.author).toBe(SAKKAN_AUTHOR);
    expect(reply.text).not.toBe(SESSION_FORK_WARNING);
    expect(reply.text).not.toBe(SESSION_RESUME_WARNING);
  } finally {
    await server.app.close();
  }
});

test('pi terminal handoff on failed fork resets to fresh --session-id instead of resuming original session', async ({
  f,
}) => {
  const { id, session } = await conversation(f, 'pi');
  const h = f.works.get(id);
  const oldFile = join(f.dir, 'source-pi.jsonl');
  writeFileSync(oldFile, JSON.stringify({ type: 'session', id: randomUUID() }) + '\n');
  saveNativeSession(h, session.id, oldFile);
  saveNativePosition(h, session.id, oldFile, 'missing');
  h.db.prepare('UPDATE sessions SET fork_pending=1 WHERE id=?').run(session.id);

  const server = await bootServer(f, makeAdapters());
  try {
    const work = server.works.get(id);
    const handoff = await server.app.inject({
      method: 'POST',
      url: `/api/works/${id}/sessions/${session.id}/handoff`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
    expect(handoff.statusCode, handoff.body).toBe(200);
    const command = String(handoff.json().command);
    const newId = getSession(work, session.id).native_session_id!;
    expect(newId).toEqual(expect.any(String));
    expect(newId).not.toBe(oldFile);
    expect(command).toContain(`--session-id '${newId}'`);
    expect(command).not.toContain(`--session '${oldFile}'`);
    expect(nativeSessionOptions(work, session.id)).toEqual({ forkPending: false, nativePosition: null });
  } finally {
    await server.app.close();
  }
});

test('fallback logs raw failure to DebugLog and never leaks raw error text into the Sakkan bubble', async ({ f }) => {
  const { id, session, body } = await conversation(f, 'agy');
  const h = f.works.get(id);
  saveNativeSession(h, session.id, 'old-acp');
  const log = new DebugLog(f.dir);
  const server = await bootServer(
    f,
    makeAdapters({
      acp: { resume: true, failMethod: 'session/resume', failMessage: 'secret-raw-path /Users/private' },
    }),
  );
  try {
    await log.run(async () => {
      const work = server.works.get(id);
      const { message, thread } = await sendComment(server, f, id, { ...body, client_key: ulid(), text: '測試除錯' });
      await vi.waitFor(
        () =>
          expect(work.db.prepare('SELECT status FROM messages WHERE id=?').get(message.id)?.status).toBe('resolved'),
        { timeout: 10_000 },
      );
      const replies = work.db
        .prepare("SELECT author,text FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid")
        .all(thread.id) as { author: string; text: string }[];
      expect(replies[0]).toEqual({ author: SAKKAN_AUTHOR, text: SESSION_RESUME_WARNING });
      expect(JSON.stringify(replies)).not.toContain('secret-raw-path');
    });
  } finally {
    log.close();
    await server.app.close();
  }
});
