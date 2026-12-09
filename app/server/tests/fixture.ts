import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect } from 'vitest';
import { API_PORT, HOST, rest, type Endpoint } from '@sakkan/shared';
import { createServer } from '../src/http/app.js';
import { mcpAgentToken, readAgentToken, readLauncherSecret, workspaceMcpToken } from '../src/http/security.js';
import { environment } from '../src/works/environment.js';
import type { InjectOptions } from 'fastify';
import type { revealFolder } from '../src/platform/reveal-folder.js';

export const host = `${HOST}:${API_PORT}`;
async function fixture() {
  const dir = realpathSync.native(await mkdtemp(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'sakkan-test-')));
  const env = environment(dir),
    revealed: { path: string; select: boolean }[] = [];
  const reveal: typeof revealFolder = async (path, _platform, select = false) => {
    revealed.push({ path, select });
  };
  const server = await createServer(env, { adapters: false, reveal });
  const { app, loginPath } = server;
  const agentToken = readAgentToken(env.platform)!;
  const launcherSecret = readLauncherSecret(env.platform)!;
  const mcpToken = (workId: string, agentId: string) => mcpAgentToken(agentToken, workId, agentId);
  const activeMcpToken = workspaceMcpToken(agentToken);
  const login = await app.inject({ url: loginPath, headers: { host } });
  const cookie = login.cookies[0].value;
  const inject = (opts: InjectOptions) =>
    app.inject({ ...opts, headers: { host, cookie: `sakkan=${cookie}`, ...opts.headers } });
  const call = (name: Endpoint, params: Record<string, string | number> = {}, payload?: unknown, query = '') => {
    const { method, path } = rest[name];
    const url = path.replace(/:(\w+)/g, (_, k: string) => String(params[k])) + query;
    return inject({ method, url, ...(payload === undefined ? {} : { payload: payload as InjectOptions['payload'] }) });
  };
  async function success<K extends Endpoint>(
    name: K,
    params: Record<string, string | number> = {},
    payload?: unknown,
    query = '',
  ) {
    const res = await call(name, params, payload, query);
    expect(res.statusCode, res.body).toBe(200);
    return rest[name].response.parse(res.json()) as ReturnType<(typeof rest)[K]['response']['parse']>;
  }
  async function upload(
    id: string,
    bytes: Buffer,
    name: string,
    kind = 'file',
    fields: Record<string, string> = {},
    mime = 'image/png',
  ) {
    const boundary = 'sakkan-boundary-5468329';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${boundary}\r\nContent-Disposition: form-data; name="bytes"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`,
      ),
      bytes,
      ...Object.entries(fields).map(([key, value]) =>
        Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}`),
      ),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return inject({
      method: 'POST',
      url: `/api/works/${id}/upload`,
      payload,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
  }
  return {
    ...server,
    agentToken,
    launcherSecret,
    mcpToken,
    workspaceMcpToken: activeMcpToken,
    login,
    cookie,
    dir,
    env,
    inject,
    success,
    call,
    upload,
    revealed,
    async close() {
      await app.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
export type TestEnv = Awaited<ReturnType<typeof fixture>>;
export async function withTestEnv<T>(run: (f: TestEnv) => Promise<T>) {
  const f = await fixture();
  try {
    return await run(f);
  } finally {
    await f.close();
  }
}
export const test = base.extend<{ f: TestEnv }>({
  f: async ({}, use) => withTestEnv(use),
});
