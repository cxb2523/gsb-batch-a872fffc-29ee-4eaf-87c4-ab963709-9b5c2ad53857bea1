import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { createServer as createHttp, type RequestListener } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test as base, vi } from 'vitest';
import { API_PORT, HOST, sandboxOrigin } from '@sakkan/shared';
import { environmentProof, environmentProofEndpoint } from '../src/agents/hook-client.js';
import { createServer } from '../src/http/app.js';
import { openBrowser as platformOpenBrowser } from '../src/platform/open-browser.js';
import { createSandbox } from '../src/sandbox/server.js';
import { startup } from '../src/startup.js';
import { environment } from '../src/works/environment.js';

vi.mock('../src/http/app.js', async (load) => {
  const real = await load<typeof import('../src/http/app.js')>();
  return { ...real, createServer: vi.fn(real.createServer) };
});
vi.mock('../src/sandbox/server.js', async (load) => {
  const real = await load<typeof import('../src/sandbox/server.js')>();
  return { ...real, createSandbox: vi.fn(real.createSandbox) };
});

const test = base.extend<{ dir: string }>({
  dir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'sakkan-open-'));
    try {
      await use(dir);
    } finally {
      for (const result of vi.mocked(createServer).mock.results)
        if (result.type === 'return') await (await result.value.catch(() => undefined))?.app.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const host = `${HOST}:${API_PORT}`;
const ticketRoute = '/api/login-ticket';

async function loginFixture(dir: string) {
  const env = environment(dir);
  const server = await createServer(env, { dev: true, adapters: false });
  const token = await readFile(join(env.platform, 'token'), 'utf8');
  const launcher = await readFile(join(env.platform, 'launcher-secret'), 'utf8');
  return {
    login: (url: string) => server.app.inject({ url, headers: { host } }),
    issue: (headers = {}) => server.app.inject({ method: 'POST', url: ticketRoute, headers: { host, ...headers } }),
    proof: (nonce: string, scope?: 'agent' | 'launcher') =>
      server.app.inject({
        method: 'POST',
        url: environmentProofEndpoint,
        headers: { host },
        payload: scope ? { nonce, scope } : { nonce },
      }),
    path: server.loginPath,
    agentToken: token,
    authorization: `Bearer ${launcher}`,
  };
}

test('launcher Bearer rotates the pending login ticket and the fresh URL works only once', async ({ dir }) => {
  const { login, issue, path, authorization } = await loginFixture(dir);
  const response = await issue({ authorization });
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  const fresh = response.json<{ path: string }>().path;
  expect(fresh).toMatch(/^\/login\?code=[0-9a-f]{32}$/);
  expect(fresh).not.toBe(path);
  expect((await login(path)).statusCode).toBe(403);
  const loggedIn = await login(fresh);
  expect(loggedIn.statusCode).toBe(302);
  expect(loggedIn.headers.location).toBe('/');
  expect(loggedIn.cookies[0]).toMatchObject({ name: 'sakkan', httpOnly: true, sameSite: 'Strict' });
  expect((await login(fresh)).statusCode).toBe(403);
});

test('login-ticket rejects no token, a wrong token, agent token, and browser credentials', async ({ dir }) => {
  const { login, issue, path, agentToken } = await loginFixture(dir);
  const browser = (await login(path)).cookies[0].value;
  for (const headers of [
    {},
    { authorization: 'Bearer invalid' },
    { authorization: `Bearer ${agentToken}` },
    { cookie: `sakkan=${browser}` },
    { authorization: `Bearer ${browser}` },
  ])
    expect((await issue(headers)).statusCode).toBe(401);
});

test('login-ticket rejects both sandbox Origins even with the launcher Bearer', async ({ dir }) => {
  const { issue, authorization } = await loginFixture(dir);
  for (const name of [HOST, 'localhost'])
    expect((await issue({ authorization, origin: sandboxOrigin(name) })).statusCode).toBe(403);
});

const openArgs = (dir: string) => ['--env', dir, '--dev', '--open'];
const fakeToken = 'a'.repeat(32);
const fakePath = `/login?code=${'b'.repeat(32)}`;
const occupied = (port: number) => `${port} 已被別的程式使用，請先關掉它`;

async function diskState(dir: string) {
  return Promise.all(
    (await readdir(dir, { recursive: true })).sort().map(async (name) => {
      const { size, mtimeMs } = await stat(join(dir, name));
      return { name, size, mtimeMs };
    }),
  );
}

function output() {
  return {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
  };
}

async function holdPort(handler?: RequestListener) {
  const blocker = createHttp(handler);
  await new Promise<void>((resolve, reject) => blocker.once('error', reject).listen(0, HOST, resolve));
  const address = blocker.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback socket');
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        blocker.close(() => resolve());
        blocker.closeAllConnections();
      }),
  };
}

test('--open reuses a running environment without opening another server/database or writing files', async ({
  dir,
}) => {
  const f = await loginFixture(dir);
  // Starting over would try to open this database; even just preparing the environment would migrate its settings.
  const work = join(dir, 'SakkanWorks', 'invalid-work');
  await mkdir(join(work, '.parallel'), { recursive: true });
  await writeFile(join(work, 'work.db'), 'not a database');
  const before = await diskState(dir);
  const messages = output();
  const openBrowser = vi.fn(async (_url: string) => {});
  const received = vi.fn();
  // Relay to app.inject so the real application's fixed Host rules remain in force without using port 8800.
  const running = await holdPort(async (req, res) => {
    const { authorization } = req.headers;
    received(req.method, req.url, authorization);
    let body = '';
    for await (const chunk of req) body += chunk;
    const response =
      req.url === environmentProofEndpoint
        ? await f.proof(JSON.parse(body).nonce, JSON.parse(body).scope)
        : await f.issue({ authorization });
    res.writeHead(response.statusCode).end(response.body);
  });
  try {
    const result = await startup(openArgs(dir), { apiPort: running.port, openBrowser });
    expect(result.code).toBe(0);
    expect(result.close).toBeUndefined();
    expect(received.mock.calls).toEqual([
      ['POST', environmentProofEndpoint, undefined],
      ['POST', ticketRoute, f.authorization],
    ]);
    expect(openBrowser).toHaveBeenCalledTimes(1);
    const url = new URL(openBrowser.mock.calls[0][0]);
    expect(url.origin).toBe(`http://${HOST}:${running.port}`);
    expect(url.pathname + url.search).not.toBe(f.path);
    expect((await f.login(url.pathname + url.search)).statusCode).toBe(302);
    expect(createServer).toHaveBeenCalledTimes(1); // the already running server only
    expect(createSandbox).not.toHaveBeenCalled();
    expect(messages.log).not.toHaveBeenCalled();
    expect(await diskState(dir)).toEqual(before);
  } finally {
    await running.close();
  }
});

test.for(['ECONNREFUSED', 'no launcher-secret file'])(
  '--open starts normally with %s and opens the printed login URL',
  async (scenario, { dir }) => {
    if (scenario === 'ECONNREFUSED') await writeFile(join(environment(dir).platform, 'launcher-secret'), fakeToken);
    const messages = output();
    const openBrowser = vi.fn(async (_url: string) => {});
    const requestLoginPath = vi.fn(async () => {
      throw Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    });
    const result = await startup(openArgs(dir), { apiPort: 0, htmlPort: 0, requestLoginPath, openBrowser });
    try {
      expect(result.code).toBe(0);
      expect(result.close).toBeTypeOf('function');
      expect(requestLoginPath).toHaveBeenCalledTimes(scenario === 'ECONNREFUSED' ? 1 : 0);
      const { app, loginPath } = await vi.mocked(createServer).mock.results[0].value;
      const address = app.server.address();
      expect(address).toEqual(expect.objectContaining({ address: HOST, port: expect.any(Number) }));
      const url = `http://${HOST}:${typeof address === 'object' && address?.port}${loginPath}`;
      expect(openBrowser).toHaveBeenCalledExactlyOnceWith(url);
      expect(messages.log).toHaveBeenCalledExactlyOnceWith(`請在本機瀏覽器開啟一次性登入網址：${url}`);
      expect(messages.log.mock.invocationCallOrder[0]).toBeLessThan(openBrowser.mock.invocationCallOrder[0]);
    } finally {
      await result.close?.();
    }
  },
);

test.for(['401', 'timeout', 'malformed JSON', 'invalid path', 'redirect'])(
  '--open exits 1 without starting when the probe returns %s',
  { timeout: 10_000 },
  async (scenario, { dir }) => {
    await writeFile(join(environment(dir).platform, 'launcher-secret'), fakeToken);
    const messages = output();
    const openBrowser = vi.fn(async () => {});
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const received = vi.fn();
    const running = await holdPort(async (req, res) => {
      received(req.method, req.url, req.headers.authorization);
      if (req.url === environmentProofEndpoint) {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { nonce, scope } = JSON.parse(body);
        res.end(JSON.stringify({ proof: environmentProof(fakeToken, nonce, scope) }));
        return;
      }
      switch (scenario) {
        case '401':
          res.writeHead(401).end(JSON.stringify({ path: fakePath }));
          break;
        case 'timeout':
          res.writeHead(200).write('{"path":'); // Stall after sending the headers and part of the body.
          break;
        case 'malformed JSON':
          res.end('not JSON');
          break;
        case 'invalid path':
          res.end(JSON.stringify({ path: 'https://example.invalid/not-login' }));
          break;
        case 'redirect':
          res.writeHead(307, { location: '/redirected' }).end();
          break;
      }
    });
    try {
      const result = await startup(openArgs(dir), { apiPort: running.port, htmlPort: 0, openBrowser });
      try {
        expect(result.code).toBe(1);
        expect(result.close).toBeUndefined();
        expect(messages.error).toHaveBeenCalledExactlyOnceWith(occupied(running.port));
        expect(timeout).toHaveBeenCalledExactlyOnceWith(3_000);
        expect(received.mock.calls).toEqual([
          ['POST', environmentProofEndpoint, undefined],
          ['POST', ticketRoute, `Bearer ${fakeToken}`],
        ]);
        expect(createServer).not.toHaveBeenCalled();
        expect(openBrowser).not.toHaveBeenCalled();
      } finally {
        await result.close?.();
      }
    } finally {
      await running.close();
    }
  },
);

test.for(['apiPort', 'htmlPort'])(
  '--open reports the occupied %s and closes any listeners it started',
  async (slot, { dir }) => {
    const blocker = await holdPort();
    const messages = output();
    const openBrowser = vi.fn(async () => {});
    try {
      const result = await startup(openArgs(dir), { apiPort: 0, htmlPort: 0, [slot]: blocker.port, openBrowser });
      try {
        expect(result.code).toBe(1);
        expect(messages.error).toHaveBeenCalledExactlyOnceWith(occupied(blocker.port));
        expect(messages.log).not.toHaveBeenCalled();
        expect(openBrowser).not.toHaveBeenCalled();
        const { app } = await vi.mocked(createServer).mock.results[0].value;
        expect(app.server.listening).toBe(false);
        expect(vi.mocked(createSandbox).mock.results[0].value.server.listening).toBe(false);
      } finally {
        await result.close?.();
      }
    } finally {
      await blocker.close();
    }
  },
);

test('without --open it prints the usual login URL without probing or opening a browser', async ({ dir }) => {
  const messages = output();
  const openBrowser = vi.fn(async () => {});
  const requestLoginPath = vi.fn(async () => fakePath);
  const result = await startup(['--env', dir, '--dev'], { apiPort: 0, htmlPort: 0, requestLoginPath, openBrowser });
  try {
    expect(result.code).toBe(0);
    expect(requestLoginPath).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
    expect(messages.log).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^請在本機瀏覽器開啟一次性登入網址：http:\/\/127\.0\.0\.1:\d+\/login\?code=[0-9a-f]{32}$/),
    );
  } finally {
    await result.close?.();
  }
});

test('without --open an occupied port still throws EADDRINUSE', async ({ dir }) => {
  const blocker = await holdPort();
  const messages = output();
  try {
    await expect(startup(['--env', dir, '--dev'], { apiPort: blocker.port, htmlPort: 0 })).rejects.toMatchObject({
      code: 'EADDRINUSE',
    });
    expect(messages.error).not.toHaveBeenCalled();
  } finally {
    await blocker.close();
  }
});

test('browser launch failure warns and leaves a freshly started server running', async ({ dir }) => {
  const messages = output();
  const openBrowser = vi.fn(async () => {
    throw new Error('browser missing');
  });
  const result = await startup(openArgs(dir), { apiPort: 0, htmlPort: 0, openBrowser });
  try {
    expect(result.code).toBe(0);
    expect(messages.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('無法開啟預設瀏覽器'));
    expect((await vi.mocked(createServer).mock.results[0].value).app.server.listening).toBe(true);
  } finally {
    await result.close?.();
  }
});

test.each([
  ['win32', 'cmd'],
  ['darwin', 'open'],
  ['linux', 'xdg-open'],
] as const)('%s passes the entire URL with & to %s', async (platform, command) => {
  const url = `http://${host}/login?code=${'c'.repeat(32)}&return=%25done%25`;
  const child = new EventEmitter();
  const launch = vi.fn(() => {
    queueMicrotask(() => child.emit('exit', 0));
    return child as ChildProcess;
  });
  await platformOpenBrowser(url, platform, launch);
  if (platform === 'win32') {
    expect(launch).toHaveBeenCalledExactlyOnceWith(
      command,
      ['/d', '/v:off', '/c', 'start', '""', '"%SAKKAN_BROWSER_URL%"'],
      expect.objectContaining({
        windowsVerbatimArguments: true,
        env: expect.objectContaining({ SAKKAN_BROWSER_URL: url }),
      }),
    );
  } else expect(launch).toHaveBeenCalledExactlyOnceWith(command, [url], expect.any(Object));
});

test('Linux startup can finish even if xdg-open is waiting for the browser to close', async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const opened = platformOpenBrowser(`http://${host}${fakePath}`, 'linux', () => child as unknown as ChildProcess);
  await vi.advanceTimersByTimeAsync(1_000);
  await opened;
  expect(child.unref).toHaveBeenCalledOnce();
});
