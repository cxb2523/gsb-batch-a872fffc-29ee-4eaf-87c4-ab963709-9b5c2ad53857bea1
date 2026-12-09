import { createServer as createHttp, type IncomingMessage } from 'node:http';
import { createHmac } from 'node:crypto';
import { existsSync, fsyncSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { HOST, imageBackground, rest } from '@sakkan/shared';
import { environmentProofEndpoint, postHook, positionHeader } from '../src/agents/hook-client.js';
import { loginTicketEndpoint, secure } from '../src/http/security.js';
import { startup } from '../src/startup.js';
import { folderPath } from '../src/works/environment.js';
import { conversation, png } from './discussion-fixture.js';
import { test, host } from './fixture.js';
import { mp4 } from './video-fixture.js';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, existsSync: vi.fn(fs.existsSync), fsyncSync: vi.fn(fs.fsyncSync), linkSync: vi.fn(fs.linkSync) };
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Reply = { data: unknown; status?: number; headers?: Record<string, string> };
async function listener(handle: (req: IncomingMessage, body: string) => Reply | Promise<Reply>) {
  const server = createHttp(async (req, res) => {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) body += chunk;
    const { data, status = 200, headers } = await handle(req, body);
    res.writeHead(status, headers).end(JSON.stringify(data));
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, HOST, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Expected test TCP port');
  return {
    port: address.port,
    origin: `http://${HOST}:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
const heartbeat = { work: ulid(), agent: ulid(), session: 'test-session', file: null };

test('041: hook and --open request a fresh proof, then send their Bearer and payload on the proven socket', async ({
  f,
}) => {
  const tokenPath = join(f.env.platform, 'token');
  const token = readFileSync(tokenPath, 'utf8');
  const launcher = readFileSync(join(f.env.platform, 'launcher-secret'), 'utf8');
  const requests: {
    path?: string;
    authorized: boolean;
    hasAuth: boolean;
    socket?: number;
    position?: string | string[];
    body: string;
  }[] = [];
  const running = await listener(async (req, body) => {
    requests.push({
      path: req.url,
      authorized:
        req.url === loginTicketEndpoint
          ? req.headers.authorization === `Bearer ${launcher}`
          : req.headers.authorization === `Bearer ${token}`,
      hasAuth: req.headers.authorization !== undefined,
      socket: req.socket.remotePort,
      position: req.headers[positionHeader],
      body,
    });
    if (req.url === rest.piHeartbeat.path) return { data: {} };
    const reply = await f.app.inject({
      method: 'POST',
      url: req.url!,
      headers: { host, ...(req.headers.authorization && { authorization: req.headers.authorization }) },
      ...(body && { payload: JSON.parse(body) }),
    });
    return { status: reply.statusCode, data: reply.json() };
  });
  try {
    await expect(postHook({ origin: running.origin, tokenPath }, 'piHeartbeat', heartbeat, 'leaf')).resolves.toEqual(
      {},
    );
    const openBrowser = vi.fn(async (_url: string) => {});
    await expect(
      startup(['--env', f.dir, '--open'], { apiPort: running.port, htmlPort: 0, openBrowser }),
    ).resolves.toEqual({ code: 0 });
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/login\?code=[0-9a-f]{32}$/),
    );
    expect(requests.map((r) => [r.path, r.hasAuth, r.authorized])).toEqual([
      [environmentProofEndpoint, false, false],
      [rest.piHeartbeat.path, true, true],
      [environmentProofEndpoint, false, false],
      [loginTicketEndpoint, true, true],
    ]);
    expect(requests[0].socket).toBe(requests[1].socket);
    expect(requests[2].socket).toBe(requests[3].socket);
    const nonces = [requests[0], requests[2]].map((r, index) => {
      const value = JSON.parse(r.body);
      expect(value).toEqual({
        nonce: expect.stringMatching(/^[a-f0-9]{64}$/),
        ...(index === 1 && { scope: 'launcher' }),
      });
      expect(r.position).toBeUndefined();
      expect(r.body.includes(token)).toBe(false);
      expect(r.body.includes(launcher)).toBe(false);
      return value.nonce;
    });
    expect(new Set(nonces).size).toBe(2);
    expect(requests[1].position).toBe('leaf');
    expect(JSON.parse(requests[1].body)).toEqual(heartbeat);
  } finally {
    await running.close();
  }
});

test('041: a foreign key, stale nonce, redirect, or closed proof connection receives no hook or ticket request', async ({
  f,
}) => {
  const tokenPath = join(f.env.platform, 'token');
  const token = readFileSync(tokenPath, 'utf8');
  const launcher = readFileSync(join(f.env.platform, 'launcher-secret'), 'utf8');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const openBrowser = vi.fn(async () => {});
  for (const scenario of ['wrong key', 'old nonce', 'redirect', 'closed'] as const) {
    const received: { url?: string; auth: boolean; position: boolean; body: string }[] = [];
    const running = await listener((req, body): Reply => {
      received.push({
        url: req.url,
        auth: req.headers.authorization !== undefined,
        position: positionHeader in req.headers,
        body,
      });
      const { nonce, scope } = JSON.parse(body || '{}');
      const domain = scope === 'launcher' ? 'sakkan:launcher-proof:v1:' : 'sakkan:environment-proof:v1:';
      const key = scenario === 'wrong key' ? 'fixture-only-other-key' : scope === 'launcher' ? launcher : token;
      const proof = createHmac('sha256', key)
        .update(`${domain}${scenario === 'old nonce' ? '0'.repeat(64) : nonce}`)
        .digest('hex');
      if (scenario === 'redirect') return { status: 307, headers: { location: '/other' }, data: {} };
      return { data: { proof }, ...(scenario === 'closed' && { headers: { connection: 'close' } }) };
    });
    try {
      await expect(postHook({ origin: running.origin, tokenPath }, 'piHeartbeat', heartbeat, 'leaf')).rejects.toThrow(
        '重開 Sakkan',
      );
      await expect(
        startup(['--env', f.dir, '--open'], { apiPort: running.port, htmlPort: 0, openBrowser }),
      ).resolves.toEqual({ code: 1 });
      expect(received.map((r) => [r.url, r.auth, r.position])).toEqual(
        Array(2).fill([environmentProofEndpoint, false, false]),
      );
      expect(Object.keys(JSON.parse(received[0].body))).toEqual(['nonce']);
      expect(Object.keys(JSON.parse(received[1].body)).sort()).toEqual(['nonce', 'scope']);
    } finally {
      await running.close();
    }
  }
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('重開 Sakkan'));
  expect(error).toHaveBeenCalledWith(expect.stringContaining('重開 Sakkan'));
  expect(openBrowser).not.toHaveBeenCalled();
});

test('041: public proof route validates the nonce, Host and Origin, and grants neither a ticket nor authorization', async ({
  f,
}) => {
  const nonce = 'c'.repeat(64);
  const post = (payload: object, headers: Record<string, string> = {}) =>
    f.app.inject({ method: 'POST', url: environmentProofEndpoint, headers: { host, ...headers }, payload });
  expect((await post({ nonce: 'bad' })).statusCode).toBe(400);
  expect((await post({ nonce, scope: 'invalid' })).statusCode).toBe(400);
  expect((await post({ nonce }, { host: 'example.invalid' })).statusCode).toBe(403);
  expect((await post({ nonce }, { origin: 'http://localhost:8801' })).statusCode).toBe(403);
  const valid = await post({ nonce });
  expect(valid.statusCode).toBe(200);
  expect(valid.headers['cache-control']).toBe('no-store');
  expect(valid.json()).toEqual({ proof: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const launcherProof = await post({ nonce, scope: 'launcher' });
  expect(launcherProof.statusCode).toBe(200);
  expect(launcherProof.json()).toEqual({ proof: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(launcherProof.json().proof).not.toBe(valid.json().proof);
  for (const proof of [valid.json().proof, launcherProof.json().proof]) {
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url: loginTicketEndpoint,
          headers: { host, authorization: `Bearer ${proof}` },
        })
      ).statusCode,
    ).toBe(401);
  }
});

test('094: only works may use a not-yet-created descendant of a valid root', ({ f }) => {
  const child = join(f.dir, 'not-created', 'nested');
  expect(folderPath('works', child)).toBe(join(folderPath('agent', f.dir), 'not-created', 'nested'));
  expect(() => folderPath('agent', child)).toThrow('找不到這個資料夾');
});

test('120: failed startup on either port preserves the pending question; successful recovery cancels before login', async ({
  f,
}) => {
  const { id, session } = await conversation(f);
  const db = f.works.get(id).db;
  db.prepare(
    `INSERT INTO permission_requests(id,session_id,kind,title,detail,options_json,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)`,
  ).run(
    ulid(),
    session.id,
    'confirm',
    'test',
    '',
    '[{"id":"ok","label":"Ok","role":"allow"}]',
    new Date().toISOString(),
  );
  const status = () => db.prepare('SELECT status FROM permission_requests').get()?.status;
  const blocker = await listener(() => ({ data: {} }));
  const args = ['--env', f.dir, '--dev', '--open'];
  const openBrowser = vi.fn(async () => {
    expect(status()).toBe('cancelled');
  });
  const requestLoginPath = async () => {
    throw Object.assign(Error('fixture offline'), { code: 'ECONNREFUSED' });
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    for (const port of ['apiPort', 'htmlPort']) {
      await expect(
        startup(args, { openBrowser, requestLoginPath, apiPort: 0, htmlPort: 0, [port]: blocker.port }),
      ).resolves.toEqual({ code: 1 });
      expect(status()).toBe('pending');
    }
  } finally {
    await blocker.close();
  }
  const started = await startup(args, { openBrowser, requestLoginPath, apiPort: 0, htmlPort: 0 });
  try {
    expect(started.code).toBe(0);
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(status()).toBe('cancelled');
  } finally {
    await started.close?.();
  }
});

test('125: rejects both page and video file records without changing the selected background or rev', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const patch = (sha: string) => f.call('patchWork', { id }, { background_json: imageBackground(sha) });
  const upload = async (bytes: Buffer, name: string) => {
    const r = await f.upload(id, bytes, name);
    expect(r.statusCode, r.body).toBe(200);
    return rest.upload.response.parse(r.json()).version.blob_sha;
  };
  const page = await upload(Buffer.from('<p>Fixture</p>'), 'page.html'),
    movie = await upload(mp4(), 'movie.mp4');
  const image = await upload(await png(8, 8, 'white'), 'image.png');
  const before = await patch(image);
  expect(before.statusCode).toBe(200);
  for (const sha of [page, movie]) {
    const r = await patch(sha);
    expect(r.statusCode).toBe(400);
    expect(r.json().reason).toContain('背景需要圖片');
    expect(f.works.get(id).work).toMatchObject({ rev: before.json().rev, background_json: imageBackground(image) });
  }
});

for (const name of ['token', 'browser-secret', 'launcher-secret'])
  test(`128: a damaged ${name} stays intact and the error explains how to reset it`, async ({ f }) => {
    const dir = join(f.dir, 'damaged');
    mkdirSync(dir);
    writeFileSync(join(dir, 'token'), 'a'.repeat(32));
    writeFileSync(join(dir, 'browser-secret'), 'b'.repeat(32));
    writeFileSync(join(dir, 'launcher-secret'), 'c'.repeat(32));
    writeFileSync(join(dir, name), 'short');
    const app = Fastify();
    try {
      await expect(secure(app, dir, false)).rejects.toThrow(new RegExp(`${name}.*備份.*重設`));
    } finally {
      await app.close();
    }
    expect(readFileSync(join(dir, name), 'utf8') === 'short').toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['browser-secret', 'launcher-secret', 'token']);
  });

test('128: identical otherwise valid credentials give a reset instruction without rewriting either one', async ({
  f,
}) => {
  const dir = join(f.dir, 'same');
  mkdirSync(dir);
  const value = 'f'.repeat(32);
  for (const name of ['token', 'browser-secret']) writeFileSync(join(dir, name), value);
  const app = Fastify();
  try {
    await expect(secure(app, dir, false)).rejects.toThrow(/不能共用.*備份.*browser-secret.*重設/);
  } finally {
    await app.close();
  }
  expect(['token', 'browser-secret'].every((name) => readFileSync(join(dir, name), 'utf8') === value)).toBe(true);
});

test('128: a staging failure leaves no final credential or partial temp, so retry succeeds', async ({ f }) => {
  const dir = join(f.dir, 'interrupted');
  mkdirSync(dir);
  vi.mocked(fsyncSync).mockImplementationOnce(() => {
    expect(existsSync(join(dir, 'token'))).toBe(false);
    throw Error('simulated staging failure');
  });
  const app = Fastify();
  try {
    await expect(secure(app, dir, false)).rejects.toThrow('simulated staging failure');
  } finally {
    await app.close();
  }
  expect(readdirSync(dir)).toEqual([]);
  const retry = Fastify();
  try {
    await secure(retry, dir, false);
  } finally {
    await retry.close();
  }
  expect(readdirSync(dir).sort()).toEqual(['browser-secret', 'launcher-secret', 'token']);
});

test('128: competing publication sees only complete files, never overwrites the winning credential, and cleans its temp', async ({
  f,
}) => {
  const dir = join(f.dir, 'race');
  mkdirSync(dir);
  const winner = 'a'.repeat(32);
  const { linkSync: actualLink } = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(linkSync).mockImplementationOnce((src, dest) => {
    expect(basename(String(dest))).toBe('token');
    expect(existsSync(dest)).toBe(false);
    expect(/^[a-f0-9]{32}$/.test(readFileSync(src, 'utf8'))).toBe(true);
    writeFileSync(dest, winner, { flag: 'wx' });
    actualLink(src, dest);
  });
  const app = Fastify();
  try {
    const { agentToken } = await secure(app, dir, false);
    expect(agentToken === winner && readFileSync(join(dir, 'token'), 'utf8') === winner).toBe(true);
    expect(readFileSync(join(dir, 'browser-secret'), 'utf8') !== winner).toBe(true);
    expect(readFileSync(join(dir, 'launcher-secret'), 'utf8') !== winner).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['browser-secret', 'launcher-secret', 'token']);
  } finally {
    await app.close();
  }
});
