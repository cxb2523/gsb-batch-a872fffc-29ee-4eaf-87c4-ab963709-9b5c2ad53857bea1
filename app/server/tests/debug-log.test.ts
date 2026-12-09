import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, expect, test as base, vi } from 'vitest';
import type { InjectOptions } from 'fastify';
import { DEFAULT_DISPLAY_SETTINGS, rest, type RequestOf } from '@sakkan/shared';
import { chromium } from 'playwright-core';
import { DebugLog } from '../src/debug-log.js';
import { adapters } from '../src/agents/registry.js';
import { claudePermission } from '../src/agents/claude-permission.js';
import type { AgentAdapter } from '../src/agents/adapter.js';
import { launchLocalChrome } from '../src/platform/chrome.js';
import { createServer } from '../src/http/app.js';
import { mcpAgentToken } from '../src/http/security.js';
import { startup } from '../src/startup.js';
import { environment } from '../src/works/environment.js';
import { piAdapter } from '../src/agents/pi.js';
import { openBrowser } from '../src/platform/open-browser.js';
import { agentMcpPath } from '../src/mcp/route.js';
import { threadDetail } from '../src/db/discussion.js';
import { host } from './fixture.js';
import { png } from './discussion-fixture.js';
import { nextWorkEvent } from './agent-fixture.js';
import { ulid } from 'ulid';

const fakePi = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url));
const fakeClaude: AgentAdapter = {
  ...adapters['claude-code'],
  async open(ctx) {
    const nativeSessionId = ctx.nativeSessionId ?? randomUUID();
    ctx.onSessionId(nativeSessionId);
    return {
      nativeSessionId,
      async run() {
        const result = await claudePermission(ctx.ask)(
          'Write',
          {},
          {
            signal: new AbortController().signal,
            requestId: 'fake-request',
            toolUseID: 'fake-tool',
          },
        );
        if (!result) throw new Error('Expected a Claude permission decision');
        return { ok: true, text: result.behavior };
      },
      async applyModel() {},
      async interrupt() {},
      async close() {
        ctx.onExit();
      },
    };
  },
};
const report = { method: 'POST', url: '/api/debug-log', payload: { source: 'error', message: '網頁崩潰' } } as const;
const test = base.extend<{ dir: string }>({
  dir: async ({}, use) => {
    const dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'sakkan-debug-'));
    try {
      await use(dir);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const output = () => vi.spyOn(console, 'log').mockImplementation(() => {});
const debugLines = (log: ReturnType<typeof output>) =>
  log.mock.calls.map(([line]) => String(line)).filter((line) => /^\d\d:\d\d:\d\d\.\d{3} \[/.test(line));

async function fixture(
  dir: string,
  debug = true,
  prepare?: (app: Awaited<ReturnType<typeof createServer>>['app']) => void,
) {
  const log = output();
  const env = environment(dir);
  const pi = piAdapter(() => ({ command: process.execPath, args: ['--require', join(dir, 'stderr.cjs'), fakePi] }));
  const server = await createServer(env, {
    debug,
    dev: true,
    adapters: { ...adapters, pi, 'claude-code': fakeClaude },
  });
  const { app, loginPath } = server;
  prepare?.(app);
  const login = await app.inject({ url: loginPath, headers: { host } });
  const cookie = login.cookies[0].value;
  const token = await readFile(join(env.platform, 'token'), 'utf8');
  const launcher = await readFile(join(env.platform, 'launcher-secret'), 'utf8');
  const logs = join(env.platform, 'logs');
  const inject = (opts: InjectOptions) =>
    app.inject({ ...opts, headers: { host, cookie: `sakkan=${cookie}`, ...opts.headers } });
  const file = async () => {
    const names = await readdir(logs);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^debug-\d{8}-\d{6}\.log$/);
    return readFile(join(logs, names[0]), 'utf8');
  };
  return { ...server, token, launcher, cookie, logs, inject, file, lines: () => debugLines(log), log };
}

async function discussion(f: Awaited<ReturnType<typeof fixture>>, kind: 'pi' | 'claude-code' = 'pi') {
  const title = '立繪草稿';
  const name = kind === 'claude-code' ? 'Claude Code' : 'pi 畫師';
  const { id } = (await f.inject({ method: 'POST', url: '/api/works', payload: { title } })).json();
  const agent = (await f.inject({ method: 'POST', url: `/api/works/${id}/agents`, payload: { kind, name } })).json();
  const { id: session } = (
    await f.inject({ method: 'POST', url: `/api/works/${id}/agents/${agent.id}/sessions` })
  ).json();
  return {
    id,
    agent,
    session,
    workName: `作品「${title}」(${id.slice(-6)})`,
    agentName: `agent「${name}」(${agent.id.slice(-6)})`,
    async send(fields: Partial<RequestOf<'createMessage'>['body']> = {}) {
      const result = await f.inject({
        method: 'POST',
        url: `/api/works/${id}/messages`,
        payload: {
          client_key: ulid(),
          text: '測試留言',
          anchor_x: 0,
          anchor_y: 0,
          session_id: session,
          selections: [],
          ...fields,
        },
      });
      return rest.createMessage.response.parse(result.json());
    },
  };
}

test('without --debug ordinary output is unchanged and no logs directory or browser reports', async ({ dir }) => {
  const f = await fixture(dir, false);
  try {
    expect((await f.inject({ url: '/api/settings' })).json()).toEqual({
      new_mark: 'click',
      ...DEFAULT_DISPLAY_SETTINGS,
      user_name: 'User',
      avatars: {},
    });
    expect((await f.inject(report)).statusCode).toBe(404);
    expect(f.log).not.toHaveBeenCalled();
    await expect(readdir(f.logs)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await f.app.close();
  }
});

test('網頁 logs requests once without the query, skipping successful thumbnails and original GETs', async ({ dir }) => {
  const f = await fixture(dir);
  try {
    const { id } = (await f.inject({ method: 'POST', url: '/api/works', payload: {} })).json();
    const form = new FormData();
    form.set('bytes', new Blob([new Uint8Array(await png(30, 30, '#aabbcc'))], { type: 'image/png' }), 'test.png');
    const upload = new Request(`http://${host}/`, { method: 'POST', body: form });
    const response = await f.inject({
      method: 'POST',
      url: `/api/works/${id}/upload`,
      headers: { 'content-type': upload.headers.get('content-type')! },
      payload: Buffer.from(await upload.arrayBuffer()),
    });
    expect(response.statusCode, response.body).toBe(200);
    const {
      version: { blob_sha: sha },
    } = response.json();
    const thumb = `/api/works/${id}/thumbs/${sha}/320`;
    const original = `/api/works/${id}/blobs/${sha}`;
    const missing = `/api/works/${id}/thumbs/${'1'.repeat(64)}/320`;
    expect((await f.inject({ url: thumb })).statusCode).toBe(200);
    expect((await f.inject({ url: original })).statusCode).toBe(200);
    expect((await f.inject({ url: missing })).statusCode).toBe(404);
    await f.inject({ url: '/api/works?archived=1' });
    const lines = f.lines().join('\n');
    expect(lines).toMatch(/\[網頁\] GET \/login 302 [\d.]+ms/);
    expect(lines).toMatch(/\[網頁\] GET \/api\/works 200 [\d.]+ms/);
    expect(lines).not.toContain('archived=1');
    expect(lines).not.toContain(thumb);
    expect(lines).not.toContain(original);
    expect(lines).toContain(`GET ${missing} 404`);
    expect(await f.file()).toBe(`${lines}\n`);
  } finally {
    await f.app.close();
  }
});

test('網頁錯誤 and 錯誤 share redaction, preserve stacks and truncate a line to 500 characters', async ({ dir }) => {
  let sensitive = '';
  const f = await fixture(dir, true, (app) => {
    app.get('/api/boom', () => {
      throw new Error(`diagnostic marker ${sensitive}`);
    });
  });
  try {
    const code = new URL(f.loginPath, `http://${host}`).searchParams.get('code')!;
    const additionalCookie = 'synthetic-cookie-for-debug-test';
    const bearer = 'synthetic-authorization-for-debug-test';
    const mcpToken = 'synthetic-named-mcp-token';
    const namedLauncher = 'synthetic-named-launcher-secret';
    sensitive = `${f.token} ${f.launcher} ${f.cookie} ${code}\nCookie: "another=initial"; extra=${additionalCookie}\nAuthorization: Bearer ${bearer}\nSAKKAN_MCP_TOKEN="${mcpToken}"\nlauncher-secret="${namedLauncher}"`;
    expect((await f.inject({ url: '/api/settings' })).json()).toEqual({
      new_mark: 'click',
      debug: true,
      ...DEFAULT_DISPLAY_SETTINGS,
      user_name: 'User',
      avatars: {},
    });
    expect(
      (await f.inject({ ...report, headers: { cookie: '', authorization: `Bearer ${f.token}` } })).statusCode,
    ).toBe(401);
    expect(
      (await f.inject({ ...report, payload: { ...report.payload, message: `網頁崩潰 ${sensitive}` } })).statusCode,
    ).toBe(200);
    expect((await f.inject({ ...report, payload: { ...report.payload, message: '長'.repeat(600) } })).statusCode).toBe(
      200,
    );
    expect((await f.inject({ url: '/api/boom' })).statusCode).toBe(500);
    const lines = f.lines();
    expect(lines.filter((line) => line.includes('[網頁錯誤]'))).toHaveLength(2);
    expect(lines.join('\n')).toContain('[錯誤] GET /api/boom 500');
    expect(lines.join('\n')).toContain('diagnostic marker');
    expect(lines.join('\n')).toMatch(/\[錯誤\].*\bat .*debug-log.test.ts/);
    expect(lines.join('\n')).toContain('已截斷');
    expect(lines.every((line) => Array.from(line).length <= 500)).toBe(true);
    const disk = await f.file();
    expect(disk).toBe(`${lines.join('\n')}\n`);
    for (const secret of [f.token, f.launcher, f.cookie, code, additionalCookie, bearer, mcpToken, namedLauncher])
      expect(disk.includes(secret)).toBe(false);
  } finally {
    await f.app.close();
  }
});

test('MCP logs one line for a successful tool and for each rejection', async ({ dir }) => {
  const f = await fixture(dir);
  try {
    const { id, agent, workName, agentName } = await discussion(f);
    const call = (name: string, args = {}) =>
      f.app.inject({
        method: 'POST',
        url: agentMcpPath(id, agent.id),
        headers: {
          host,
          authorization: `Bearer ${mcpAgentToken(f.token, id, agent.id)}`,
          accept: 'application/json, text/event-stream',
        },
        payload: { jsonrpc: '2.0', id: name, method: 'tools/call', params: { name, arguments: args } },
      });
    expect((await call('sakkan_info')).json().result.isError).not.toBe(true);
    expect((await call('reply', { thread_id: ulid(), text: '找不到' })).json().result.isError).toBe(true);
    expect((await call('reply')).json().result.isError).toBe(true);
    const lines = f.lines().filter((line) => line.includes('[MCP]'));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain(`${workName} ${agentName} sakkan_info 成功`);
    expect(lines[1]).toMatch(/reply 被拒絕.*找不到/);
    expect(lines[2]).toMatch(/reply 被拒絕/);
    expect(f.lines().filter((line) => line.includes(`[網頁] POST ${agentMcpPath(id, agent.id)} 200`))).toHaveLength(3);
  } finally {
    await f.app.close();
  }
});

test('agent and 指令 log a complete fake-pi turn, stderr, exit, and browser launch without its ticket', async ({
  dir,
}) => {
  const username = 'SakkanTestUser';
  const workspace = `C:\\Users\\${username}\\c0ffee00000000000000000000000000`;
  vi.stubEnv('SAKKAN_FAKE_USER', username);
  vi.stubEnv('SAKKAN_FAKE_WORKSPACE', workspace);
  await writeFile(
    join(dir, 'stderr.cjs'),
    `process.stderr.write('fake stderr one\\r\\n' + 'fake stderr two WORKSPACE=' + process.env.SAKKAN_FAKE_WORKSPACE + ' USER=' + process.env.SAKKAN_FAKE_USER + ' ' + process.env.SAKKAN_MCP_TOKEN);`,
  );
  let loginPath = '';
  const launch = vi.fn(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('exit', 0, null));
    return child as ChildProcess;
  });
  const f = await fixture(dir, true, (app) => {
    app.get('/api/mock-browser', async () => {
      await openBrowser(`http://${host}${loginPath}`, 'darwin', launch);
      return { ok: true };
    });
  });
  loginPath = f.loginPath;
  try {
    const { id, agent, session, send, workName, agentName } = await discussion(f);
    const { thread } = await send();
    expect((await f.inject({ url: '/api/mock-browser' })).statusCode).toBe(200);
    await vi.waitFor(
      () => {
        const lines = f.lines().join('\n');
        expect(lines).toMatch(/\[agent\] 程序結束 .*結束代碼=0/);
        expect(lines).toContain('stderr fake stderr two');
      },
      { timeout: 4000 },
    );
    const disk = await f.file();
    const subject = `${workName} session「測試留言」(${session.slice(-6)}) ${agentName}`;
    expect(disk).toContain(`[agent] 一輪開始 ${subject} thread=${thread.id}`);
    expect(disk).toContain(`[agent] 一輪結束 ${subject} thread=${thread.id}`);
    expect(disk).toContain(`[agent] 程序啟動 pi ${subject}`);
    expect(disk).toContain(`[agent] 程序結束 pi ${subject} 結束代碼=0`);
    expect(disk).toMatch(/\[agent\].*stderr.*fake stderr one/);
    expect(disk).toContain(`${subject} pid=`);
    expect(disk).toContain(`stderr fake stderr two WORKSPACE=${workspace} USER=${username} [已遮蔽]`);
    expect(disk).toMatch(/\[指令\].*fake-pi\.mjs/);
    expect(disk).toMatch(/\[指令\].*open.*結束代碼=0/);
    for (const secret of [
      f.token,
      f.launcher,
      mcpAgentToken(f.token, id, agent.id),
      f.loginPath.slice('/login?code='.length),
    ])
      expect(disk.includes(secret)).toBe(false);
    expect(disk).toBe(`${f.lines().join('\n')}\n`);
    if (process.env.SAKKAN_SHOW_FAKE_LOG === '1') {
      f.log.mockRestore();
      console.log(disk);
    }
  } finally {
    await f.app.close();
  }
});

test('agent logs permission choices and both sides of a terminal handoff', async ({ dir }) => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'claude-config'));
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  // Like Node's real interval, run the callback in the context that scheduled it.
  const interval = setInterval;
  const timer = vi
    .spyOn(globalThis, 'setInterval')
    .mockImplementation((callback, ms, ...args) => interval(AsyncResource.bind(callback), ms, ...args));
  const f = await fixture(dir);
  try {
    const { id, session, send, workName, agentName } = await discussion(f, 'claude-code');
    const h = f.works.get(id);
    let managed = false;
    const idle = nextWorkEvent(h, (event) => {
      if (event.type !== 'session.updated' || event.payload.id !== session) return;
      if (event.payload.writer_mode === 'managed') managed = true;
      if (managed && event.payload.writer_mode === 'idle') return event.payload;
    });
    const asking = nextWorkEvent(h, (event) => {
      if (event.type === 'permission.created' && event.payload.session_id === session) return event.payload;
    });
    const { thread } = await send();
    const permission = await Promise.race([asking, idle.then(() => undefined)]);
    if (!permission) {
      const replies = threadDetail(h, thread.id).messages.map(({ message }) => message.text);
      throw new Error(`Claude ended before asking permission: ${replies.join(' / ')}`);
    }
    expect(
      (
        await f.inject({
          method: 'POST',
          url: `/api/works/${id}/permissions/${permission.id}`,
          payload: { option_id: 'deny' },
        })
      ).statusCode,
    ).toBe(200);
    await idle;
    expect((await f.inject({ method: 'POST', url: `/api/works/${id}/sessions/${session}/handoff` })).statusCode).toBe(
      200,
    );
    const work = async () => rest.getWork.response.parse((await f.inject({ url: `/api/works/${id}` })).json());
    expect((await work()).sessions[0].writer_mode).toBe('attached');
    vi.setSystemTime(Date.now() + 600_001);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await work()).sessions[0].writer_mode).toBe('idle');
    const disk = await f.file();
    const subject = `${workName} session「測試留言」(${session.slice(-6)}) ${agentName}`;
    expect(disk).toContain(`[agent] 權限詢問跳出 ${subject}`);
    expect(disk).toContain(`[agent] 權限詢問結果 ${subject}`);
    expect(disk).toMatch(/\[agent\] 權限詢問結果 .*選擇=deny（拒絕）/);
    expect(disk).toContain(`[agent] 交給終端 ${subject}`);
    expect(disk).toContain(`[agent] 終端交回 ${subject}`);
  } finally {
    try {
      await f.app.close();
    } finally {
      timer.mockRestore();
      vi.useRealTimers();
    }
  }
});

test('preserves ordinary paths, usernames and diagnostic assignments from child output while hiding the exact MCP token', async ({
  dir,
}) => {
  const env = environment(dir);
  const log = new DebugLog(env.platform);
  const consoleLog = output();
  const username = 'SakkanLogTester';
  const originalPath = join(dir, '1234567890abcdef1234567890abcdef', username);
  const mcpToken = 'fake-distinct-mcp-secret';
  const unreportedValue = 'an-env-value-the-child-never-prints';
  const prefix = join(dir, 'stderr.cjs');
  vi.stubEnv('SAKKAN_FAKE_UNREPORTED', unreportedValue);
  vi.stubEnv('SAKKAN_FAKE_USER', username);
  vi.stubEnv('SAKKAN_FAKE_WORKSPACE', originalPath);
  await writeFile(
    prefix,
    `process.stderr.write('WORKSPACE=' + process.env.SAKKAN_FAKE_WORKSPACE + ' USER=' + process.env.SAKKAN_FAKE_USER + ' ' + process.env.SAKKAN_MCP_TOKEN + '\\n');`,
  );
  const adapter = piAdapter(() => ({ command: process.execPath, args: ['--require', prefix, fakePi] }));
  try {
    await log.run(async () => {
      const child = await adapter.open({
        cwd: dir,
        nativeSessionId: null,
        mcp: { url: 'http://127.0.0.1/mcp/fake', token: mcpToken },
        onSessionId() {},
        onExit() {},
        ask: async () => null,
      });
      try {
        expect((await child.run({ text: '測試', images: [] })).ok).toBe(true);
      } finally {
        await child.close();
      }
    });
    const lines = debugLines(consoleLog).join('\n');
    expect(lines).toContain(`WORKSPACE=${originalPath} USER=${username}`);
    expect(lines.includes(mcpToken)).toBe(false);
    expect(lines).not.toContain(unreportedValue);
    expect(lines).not.toContain('SAKKAN_FAKE_UNREPORTED');
    const logDir = join(env.platform, 'logs');
    const [file] = await readdir(logDir);
    expect(await readFile(join(logDir, file), 'utf8')).toBe(`${lines}\n`);
  } finally {
    log.close();
  }
});

test('指令 captures the Playwright child command and exit code without launching Chrome', async ({ dir }) => {
  const env = environment(dir);
  const disk = new DebugLog(env.platform);
  const consoleLog = output();
  const childCommand = '/* fake-chrome */';
  vi.spyOn(chromium, 'launch').mockImplementationOnce(async () => {
    const child = spawn(process.execPath, ['-e', childCommand], { stdio: 'ignore', windowsHide: true });
    await new Promise<void>((resolve, reject) => {
      child.once('exit', () => resolve());
      child.once('error', reject);
    });
    return {} as Awaited<ReturnType<typeof chromium.launch>>;
  });
  try {
    await expect(disk.run(launchLocalChrome)).resolves.toEqual({});
    const lines = debugLines(consoleLog).join('\n');
    expect(lines).toContain('[指令] 啟動');
    expect(lines).toContain(childCommand);
    expect(lines).toMatch(/\[指令\].*結束代碼=0/);
  } finally {
    disk.close();
  }
});

test('--debug starts a fresh log, preserves earlier logs, and prints the login code only in the startup line', async ({
  dir,
}) => {
  const log = output();
  const env = environment(dir);
  const logs = join(env.platform, 'logs');
  const previous = 'debug-20000101-000000.log';
  await mkdir(logs);
  await writeFile(join(logs, previous), 'previous record\n');
  const open = vi.fn(async (_url: string) => {
    throw new Error('模擬瀏覽器無法啟動');
  });
  const result = await startup(['--env', dir, '--debug', '--dev', '--open'], {
    apiPort: 0,
    htmlPort: 0,
    openBrowser: open,
  });
  try {
    expect(result.code).toBe(0);
    expect(open).toHaveBeenCalledOnce();
    const code = new URL(open.mock.calls[0][0]).searchParams.get('code')!;
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    const shown = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(code));
    expect(shown).toEqual([`請在本機瀏覽器開啟一次性登入網址：${open.mock.calls[0][0]}`]);
    const files = await readdir(logs);
    expect(files).toHaveLength(2);
    expect(await readFile(join(logs, previous), 'utf8')).toBe('previous record\n');
    const current = await readFile(
      join(
        logs,
        files.find((name) => name !== previous)!,
      ),
      'utf8',
    );
    expect(current).toContain('模擬瀏覽器無法啟動');
    expect(current.includes(code)).toBe(false);
  } finally {
    await result.close?.();
  }
});

test('--debug --open stops with exit 1 when the same environment already answers L1', async ({ dir }) => {
  const f = await fixture(dir, false);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const open = vi.fn(async () => {});
  try {
    const result = await startup(['--env', dir, '--debug', '--open'], {
      openBrowser: open,
      requestLoginPath: async (_port, token) =>
        (
          await f.app.inject({
            method: 'POST',
            url: '/api/login-ticket',
            headers: { host, authorization: `Bearer ${token}` },
          })
        ).json().path,
    });
    expect(result.code).toBe(1);
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'Sakkan 已經開著。要用除錯模式，請先關掉原本的 Sakkan 視窗再點一次。',
    );
    expect(open).not.toHaveBeenCalled();
    await expect(readdir(f.logs)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await f.app.close();
  }
});
