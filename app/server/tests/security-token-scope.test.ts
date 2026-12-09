import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { EnvironmentProofError, verifiedPost } from '../src/agents/hook-client.js';
import * as hookClient from '../src/agents/hook-client.js';
import registerPiExtension from '../src/agents/pi-extension.js';
import { terminalFiles } from '../src/agents/terminal-files.js';
import { createServer } from '../src/http/app.js';
import { loadKeys, loginTicketEndpoint, mcpAgentToken, readLauncherSecret } from '../src/http/security.js';
import { activeMcpPath, agentMcpPath } from '../src/mcp/route.js';
import { conversation } from './discussion-fixture.js';
import { host, test } from './fixture.js';
import { terminalFixture } from './terminal-fixture.js';

const mcpHeaders = (bearer: string) => ({
  host,
  authorization: `Bearer ${bearer}`,
  accept: 'application/json, text/event-stream',
});
const sakkanInfoPayload = {
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'sakkan_info', arguments: {} },
};

test('scoped external MCP token cannot escalate to login-ticket, /api/agent/*, or browser routes', async ({ f }) => {
  const { id, body } = await conversation(f);
  const { thread } = await f.success('createMessage', { id }, body);
  const { agent, prompt } = await f.success('externalPrompt', { id });
  const extracted = prompt.match(/Authorization:\s*Bearer\s+([^\r\n]+)/i)?.[1]?.trim();
  expect(extracted).toMatch(/^[0-9a-f]{64}$/);
  expect(extracted).toBe(f.mcpToken(id, agent.id));
  expect(extracted).not.toBe(f.agentToken);
  expect(extracted).not.toBe(f.launcherSecret);

  // Scoped MCP token works on its own MCP endpoint
  const okMcp = await f.app.inject({
    method: 'POST',
    url: agentMcpPath(id, agent.id),
    headers: mcpHeaders(extracted!),
    payload: sakkanInfoPayload,
  });
  expect(okMcp.statusCode, okMcp.body).toBe(200);
  expect(okMcp.json().result.isError).not.toBe(true);

  // Cannot mint browser login ticket
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: loginTicketEndpoint,
        headers: { host, authorization: `Bearer ${extracted}` },
      })
    ).statusCode,
  ).toBe(401);

  // Cannot access any /api/agent/* internal routes
  for (const [url, payload] of [
    [`/api/agent/works/${id}/threads/${thread.id}/replies`, { text: 'escalate' }],
    ['/api/agent/hooks/pi-heartbeat', { work: id, agent: agent.id, session: 'native', file: null }],
    [
      '/api/agent/hooks/claude-stop',
      { work: id, agent: agent.id, session: 'native', transcript_path: '/tmp/t.jsonl', stop_hook_active: false },
    ],
  ] as const) {
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url,
          headers: { host, authorization: `Bearer ${extracted}` },
          payload,
        })
      ).statusCode,
    ).toBe(401);
  }

  // Cannot access browser routes as Bearer or cookie
  expect(
    (await f.app.inject({ url: '/api/works', headers: { host, authorization: `Bearer ${extracted}` } })).statusCode,
  ).toBe(401);
  expect((await f.app.inject({ url: '/api/works', headers: { host, cookie: `sakkan=${extracted}` } })).statusCode).toBe(
    401,
  );
});

test('raw master agent token cannot call login-ticket or MCP routes, while still working on /api/agent/*', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const { thread } = await f.success('createMessage', { id }, body);

  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: loginTicketEndpoint,
        headers: { host, authorization: `Bearer ${f.agentToken}` },
      })
    ).statusCode,
  ).toBe(401);

  for (const method of ['POST', 'GET', 'DELETE'] as const) {
    expect(
      (
        await f.app.inject({
          method,
          url: agentMcpPath(id, agent.id),
          headers: mcpHeaders(f.agentToken),
          ...(method === 'POST' && { payload: sakkanInfoPayload }),
        })
      ).statusCode,
    ).toBe(401);
  }

  // Master agent token still authenticates internal /api/agent/* routes
  const reply = await f.app.inject({
    method: 'POST',
    url: `/api/agent/works/${id}/threads/${thread.id}/replies`,
    headers: { host, authorization: `Bearer ${f.agentToken}` },
    payload: { text: 'internal reply' },
  });
  expect(reply.statusCode, reply.body).toBe(200);
});

test('scoped MCP tokens are strictly bound to (work_id, agent_id) and reject cross-work, cross-agent, and delimiter-spoofed calls', async ({
  f,
}) => {
  const { id: workA, agent: agentA } = await conversation(f, 'pi');
  const agentB = await f.success('createAgent', { id: workA }, { kind: 'codex', name: 'Agent B' });
  const workB = (await f.success('createWork', {}, { title: 'Work B' })).id;
  // Insert an agent with the exact same agent ID in workB (as occurs on copied works)
  f.works
    .get(workB)
    .db.prepare('INSERT INTO agents(id,kind,name,model,permission,avatar_blob,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(agentA.id, 'pi', 'Copied Agent A', null, 'full', null, agentA.created_at);

  const tokenA = f.mcpToken(workA, agentA.id);
  const tokenWorkB = f.mcpToken(workB, agentA.id);
  const tokenAgentB = f.mcpToken(workA, agentB.id);
  expect(new Set([tokenA, tokenWorkB, tokenAgentB]).size).toBe(3);

  // Valid target succeeds
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: agentMcpPath(workA, agentA.id),
        headers: mcpHeaders(tokenA),
        payload: sakkanInfoPayload,
      })
    ).statusCode,
  ).toBe(200);

  // Cross-work (even with identical agent_id) and cross-agent (same work_id) are rejected
  for (const [targetWork, targetAgent] of [
    [workB, agentA.id],
    [workA, agentB.id],
    [workB, agentB.id],
  ]) {
    expect(
      (
        await f.app.inject({
          method: 'POST',
          url: agentMcpPath(targetWork, targetAgent),
          headers: mcpHeaders(tokenA),
          payload: sakkanInfoPayload,
        })
      ).statusCode,
    ).toBe(401);
  }

  // Colon delimiter smuggling in URL params cannot collide with another (work_id, agent_id) split
  const spoofedToken = mcpAgentToken(f.agentToken, `${workA}:x`, 'y');
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: `/mcp/works/${encodeURIComponent(`${workA}:x`)}/agents/y`,
        headers: mcpHeaders(spoofedToken),
        payload: sakkanInfoPayload,
      })
    ).statusCode,
  ).toBe(401);
});

test('launcher-secret works only for login-ticket via launcher-scoped verifiedPost and is rejected on MCP, /api/agent/*, and browser routes', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const { thread } = await f.success('createMessage', { id }, body);

  // launcher-secret is rejected on MCP, /api/agent/*, and browser routes
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: agentMcpPath(id, agent.id),
        headers: mcpHeaders(f.launcherSecret),
        payload: sakkanInfoPayload,
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: `/api/agent/works/${id}/threads/${thread.id}/replies`,
        headers: { host, authorization: `Bearer ${f.launcherSecret}` },
        payload: { text: 'nope' },
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (await f.app.inject({ url: '/api/works', headers: { host, authorization: `Bearer ${f.launcherSecret}` } }))
      .statusCode,
  ).toBe(401);
  expect(
    (await f.app.inject({ url: '/api/works', headers: { host, cookie: `sakkan=${f.launcherSecret}` } })).statusCode,
  ).toBe(401);

  // Spin up an ephemeral real listener to verify verifiedPost with scope: 'launcher'
  const live = await createServer(f.env, { adapters: false, port: 0 });
  try {
    const origin = await live.app.listen({ host: '127.0.0.1', port: 0 });

    // Launcher scope succeeds with launcherSecret and mints a working login ticket
    const minted = await verifiedPost(origin, f.launcherSecret, loginTicketEndpoint, {
      scope: 'launcher',
      timeoutMs: 3000,
    });
    expect(minted.status).toBe(200);
    const ticketPath = (minted.value as { path?: string }).path;
    expect(ticketPath).toMatch(/^\/login\?code=[0-9a-f]{32}$/);

    // Domain separation: master token fails launcher proof, launcher secret fails agent proof
    await expect(
      verifiedPost(origin, f.agentToken, loginTicketEndpoint, { scope: 'launcher', timeoutMs: 3000 }),
    ).rejects.toThrow(EnvironmentProofError);
    await expect(
      verifiedPost(origin, f.launcherSecret, '/api/agent/hooks/pi-heartbeat', {
        scope: 'agent',
        body: { work: id, agent: agent.id, session: 's', file: null },
        timeoutMs: 3000,
      }),
    ).rejects.toThrow(EnvironmentProofError);
  } finally {
    await live.app.close();
  }
});

test('main server sets X-Frame-Options: DENY and CSP frame-ancestors none across API, HTML, login, proof, and MCP responses', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const responses = await Promise.all([
    f.inject({ url: '/api/health' }),
    f.app.inject({ url: '/', headers: { host, accept: 'text/html' } }),
    f.app.inject({ url: f.loginPath, headers: { host } }),
    f.app.inject({
      method: 'POST',
      url: '/api/environment-proof',
      headers: { host },
      payload: { nonce: 'a'.repeat(64) },
    }),
    f.app.inject({
      method: 'POST',
      url: agentMcpPath(id, agent.id),
      headers: mcpHeaders(f.mcpToken(id, agent.id)),
      payload: sakkanInfoPayload,
    }),
    f.app.inject({
      method: 'POST',
      url: activeMcpPath,
      headers: mcpHeaders(f.workspaceMcpToken),
      payload: sakkanInfoPayload,
    }),
  ]);
  for (const res of responses) {
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'");
  }
});

test('loadKeys enforces pairwise distinctness for launcher-secret and auto-creates it on upgrade from legacy folders', ({
  f,
}) => {
  for (const [label, files, expectedFile] of [
    [
      'launcher === token',
      { token: 'a'.repeat(32), 'browser-secret': 'b'.repeat(32), 'launcher-secret': 'a'.repeat(32) },
      'launcher-secret',
    ],
    [
      'launcher === browser',
      { token: 'a'.repeat(32), 'browser-secret': 'b'.repeat(32), 'launcher-secret': 'b'.repeat(32) },
      'launcher-secret',
    ],
    [
      'token === browser',
      { token: 'a'.repeat(32), 'browser-secret': 'a'.repeat(32), 'launcher-secret': 'c'.repeat(32) },
      'browser-secret',
    ],
  ] as const) {
    const dir = join(f.dir, label.replace(/[^a-z]+/g, '-'));
    mkdirSync(dir);
    for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), value);
    expect(() => loadKeys(dir)).toThrow(new RegExp(`不能共用.*${expectedFile}.*重設`));
    for (const [name, value] of Object.entries(files)) expect(readFileSync(join(dir, name), 'utf8')).toBe(value);
  }

  // Upgrade path: existing folder with only token + browser-secret auto-creates launcher-secret without friction
  const upgradeDir = join(f.dir, 'upgrade');
  mkdirSync(upgradeDir);
  const existingToken = '1'.repeat(32);
  const existingBrowser = '2'.repeat(32);
  writeFileSync(join(upgradeDir, 'token'), existingToken);
  writeFileSync(join(upgradeDir, 'browser-secret'), existingBrowser);
  expect(readLauncherSecret(upgradeDir)).toBeUndefined();
  const keys = loadKeys(upgradeDir);
  expect(keys.token).toBe(existingToken);
  expect(keys.browser).toBe(existingBrowser);
  expect(keys.launcher).toMatch(/^[0-9a-f]{32}$/);
  expect(new Set([keys.token, keys.browser, keys.launcher]).size).toBe(3);
  expect(readLauncherSecret(upgradeDir)).toBe(keys.launcher);
  if (process.platform !== 'win32') expect(statSync(join(upgradeDir, 'launcher-secret')).mode & 0o777).toBe(0o600);
  unlinkSync(join(upgradeDir, 'launcher-secret'));
  expect(readLauncherSecret(upgradeDir)).toBeUndefined();
});

test('AgentRunner and terminalFiles/pi-extension pass scoped MCP tokens without exposing the master token', async ({
  f,
}) => {
  const t = await terminalFixture(f, 'pi');
  try {
    await t.send('hello');
    await vi.waitFor(() => expect(t.open).toHaveBeenCalledOnce());
    const [ctx] = t.open.mock.calls[0];
    const expectedScoped = f.mcpToken(t.id, t.agent.id);
    expect(ctx.mcp.token).toBe(expectedScoped);
    expect(ctx.mcp.token).not.toBe(f.agentToken);
    t.done();

    // Terminal handoff files for pi carry scoped mcpToken alongside tokenPath
    const dir = terminalFiles(f.env.platform, t.id, t.agent, f.agentToken);
    const bridgeSource = readFileSync(join(dir, 'pi-bridge.mjs'), 'utf8');
    const config = JSON.parse(bridgeSource.match(/sakkan\(pi, (\{.*\})\)/)![1]);
    expect(config.mcpToken).toBe(expectedScoped);
    expect(config.tokenPath).toBe(join(f.env.platform, 'token'));

    // pi-extension registers MCP with config.mcpToken (and falls back to tokenPath only for legacy files)
    const postSpy = vi.spyOn(hookClient, 'postHook').mockResolvedValue({});
    try {
      const fakeCtx = {
        sessionManager: { getSessionId: () => ulid(), getSessionFile: () => undefined, getBranch: () => [] },
      };
      const runExtension = async (bridgeConfig: typeof config) => {
        const registered: string[] = [];
        const handlers = new Map<string, (e: unknown, ctx: unknown) => Promise<void>>();
        registerPiExtension(
          {
            registerMcpServer: (_name, server) => registered.push(server.headers.Authorization),
            on: (event, fn) => {
              handlers.set(event, fn as (e: unknown, ctx: unknown) => Promise<void>);
            },
          },
          bridgeConfig,
        );
        await handlers.get('session_start')!({}, fakeCtx);
        await handlers.get('session_shutdown')!({}, fakeCtx);
        return registered;
      };
      expect(await runExtension(config)).toEqual([`Bearer ${expectedScoped}`]);
      const { mcpToken: _omitted, ...legacyConfig } = config;
      expect(await runExtension(legacyConfig)).toEqual([`Bearer ${f.agentToken}`]);
    } finally {
      postSpy.mockRestore();
    }
  } finally {
    await t.stop();
  }
});
