import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, onTestFinished } from 'vitest';
import { ulid } from 'ulid';
import { API_PORT, HOST } from '@sakkan/shared';
import { createServer } from '../src/http/app.js';
import { loginTicketEndpoint, workspaceMcpToken } from '../src/http/security.js';
import { instructions } from '../src/mcp/instructions.js';
import { activeMcpPath, agentMcpPath } from '../src/mcp/route.js';
import { conversation, png } from './discussion-fixture.js';
import { host, test, type TestEnv } from './fixture.js';
import { firstText, json } from './mcp-fixture.js';

const mcpHeaders = (bearer: string, sessionId?: string) => ({
  host,
  authorization: `Bearer ${bearer}`,
  accept: 'application/json, text/event-stream',
  ...(sessionId && { 'mcp-session-id': sessionId }),
});

const initializePayload = (name: string) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '1.0.0' } },
});

const toolCallPayload = (name: string, args: Record<string, unknown> = {}, id = 2) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});

const localFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
  return new Promise((resolve, reject) => {
    request(
      req.url,
      { method: req.method, headers: { ...Object.fromEntries(req.headers), host }, signal: req.signal },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve(
            new Response(chunks.length ? Buffer.concat(chunks) : null, {
              status: res.statusCode,
              headers: res.headers as HeadersInit,
            }),
          ),
        );
      },
    )
      .on('error', reject)
      .end(body);
  });
};

async function connectActive(f: TestEnv, clientName = 'antigravity') {
  const listening = f.app.server.address();
  const addr =
    listening && typeof listening === 'object'
      ? `http://${HOST}:${listening.port}`
      : await f.app.listen({ host: HOST, port: 0 });
  const url = `${addr}${activeMcpPath}`;
  const auth = { authorization: `Bearer ${f.workspaceMcpToken}` };
  const client = new Client({ name: clientName, version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      fetch: localFetch,
      requestInit: { headers: auth },
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1,
        maxReconnectionDelay: 1,
        reconnectionDelayGrowFactor: 1,
      },
    }),
  );
  onTestFinished(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}, error = false) => {
    const response = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    expect(Boolean(response.isError), response.isError ? firstText(response) : name).toBe(error);
    return response;
  };
  return { client, call, url };
}

test('POST /api/mcp/active-prompt returns /mcp/active URL, scoped 64-hex token, open-tool-ceiling prompt, and no-store', async ({
  f,
}) => {
  const unauth = await f.app.inject({ method: 'POST', url: '/api/mcp/active-prompt', headers: { host } });
  expect(unauth.statusCode).toBe(401);

  const injected = await f.call('workspaceMcpPrompt');
  expect(injected.statusCode, injected.body).toBe(200);
  expect(injected.headers['cache-control']).toBe('no-store');
  const data = injected.json();
  expect(data.url).toBe(`http://${HOST}:${API_PORT}${activeMcpPath}`);
  expect(data.token).toMatch(/^[0-9a-f]{64}$/);
  expect(data.token).toBe(f.workspaceMcpToken);
  expect(data.token).toBe(workspaceMcpToken(f.agentToken));
  expect(data.token).not.toBe(f.agentToken);
  expect(data.token).not.toBe(f.launcherSecret);
  expect(data.prompt).toContain(data.url);
  expect(data.prompt).toContain(`Authorization: Bearer ${data.token}`);
  expect(data.prompt).toContain('自動跟隨');
  expect(data.prompt).toContain('能力上限就越高');
  expect(data.prompt).toContain('加掛生圖工具');

  const address = await f.app.listen({ host: HOST, port: 0 });
  const live = await f.success('workspaceMcpPrompt');
  expect(live.url).toBe(`${address}${activeMcpPath}`);
  expect(live.token).toBe(f.workspaceMcpToken);
  expect(live.prompt).toContain(`${address}${activeMcpPath}`);
});

test('/mcp/active follows work switching via createWork, getWork, and SSE without changing URL or token', async ({
  f,
}) => {
  const workA = await f.success('createWork', {}, { title: '晨光草圖' });
  const { call } = await connectActive(f, 'antigravity');

  expect(firstText(await call('sakkan_info'))).toBe(`Active work: ${workA.title} (${workA.id})\n\n${instructions}`);
  const noteA = json(await call('add_note', { text: '留在 A 作品' })).note;
  expect((await f.success('getWork', { id: workA.id })).items.map((i) => i.id)).toEqual([noteA.id]);

  // Creating a new work switches the active canvas automatically
  const workB = await f.success('createWork', {}, { title: '夜景定稿' });
  expect(firstText(await call('sakkan_info'))).toBe(`Active work: ${workB.title} (${workB.id})\n\n${instructions}`);
  const noteB = json(await call('add_note', { text: '留在 B 作品' })).note;
  expect((await f.success('getWork', { id: workB.id })).items.map((i) => i.id)).toEqual([noteB.id]);

  // Opening workA snapshot switches active work back to workA
  await f.success('getWork', { id: workA.id });
  expect(firstText(await call('sakkan_info'))).toBe(`Active work: ${workA.title} (${workA.id})\n\n${instructions}`);
  expect(firstText(await call('list_canvas'))).toContain(noteA.id);
  expect(firstText(await call('list_canvas'))).not.toContain(noteB.id);

  // Subscribing to workB SSE switches active work to workB
  const address = f.app.server.address();
  const port = typeof address === 'object' && address ? address.port : API_PORT;
  await new Promise<void>((resolve, reject) => {
    const req = request(
      `http://${HOST}:${port}/api/works/${workB.id}/events`,
      { method: 'GET', headers: { host, cookie: `sakkan=${f.cookie}` } },
      (res) => {
        expect(res.statusCode).toBe(200);
        res.destroy();
        req.destroy();
        resolve();
      },
    );
    req.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    req.end();
  });

  expect(firstText(await call('sakkan_info'))).toBe(`Active work: ${workB.title} (${workB.id})\n\n${instructions}`);
  expect(firstText(await call('list_canvas'))).toContain(noteB.id);

  // Archiving active workB falls back to remaining non-archived workA
  await f.success('archiveWork', { id: workB.id });
  expect(firstText(await call('sakkan_info'))).toBe(`Active work: ${workA.title} (${workA.id})\n\n${instructions}`);

  // Fresh server instance with no activeId yet falls back to the most recently opened non-archived work
  const workC = await f.success('createWork', {}, { title: '最新作品' });
  const fresh = await createServer(f.env, { adapters: false });
  try {
    const res = await fresh.app.inject({
      method: 'POST',
      url: activeMcpPath,
      headers: mcpHeaders(f.workspaceMcpToken),
      payload: toolCallPayload('sakkan_info'),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.content[0].text).toBe(`Active work: ${workC.title} (${workC.id})\n\n${instructions}`);
  } finally {
    await fresh.app.close();
  }
});

test('/mcp/active preserves client identity across initialize + tools/call via mcp-session-id and enforces per-work permissions', async ({
  f,
}) => {
  const work = await f.success('createWork', {}, { title: '權限測試' });

  // Handshake for client 1 ("cursor")
  const initCursor = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: initializePayload('cursor'),
  });
  expect(initCursor.statusCode, initCursor.body).toBe(200);
  const cursorSession = initCursor.headers['mcp-session-id'];
  expect(typeof cursorSession).toBe('string');

  // Handshake for client 2 ("antigravity") creates a distinct external agent record
  const initAgy = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: initializePayload('antigravity'),
  });
  expect(initAgy.statusCode, initAgy.body).toBe(200);
  const agySession = initAgy.headers['mcp-session-id'];
  expect(typeof agySession).toBe('string');
  expect(agySession).not.toBe(cursorSession);

  const agents = (await f.success('getWork', { id: work.id })).agents;
  const cursorAgent = agents.find((a) => a.name === 'cursor');
  const agyAgent = agents.find((a) => a.name === 'antigravity');
  expect(cursorAgent).toMatchObject({
    kind: 'external',
    permission: 'edit',
    external_connected_at: expect.any(String),
  });
  expect(agyAgent).toMatchObject({ kind: 'external', permission: 'edit', external_connected_at: expect.any(String) });
  expect(cursorAgent!.id).not.toBe(agyAgent!.id);

  // Restrict cursor to 'view' while leaving antigravity on 'edit'
  await f.success('patchAgent', { id: work.id, agent_id: cursorAgent!.id }, { permission: 'view' });

  const image = { base64: (await png(32, 32, '#ff0000')).toString('base64'), mime: 'image/png' };

  // cursor's subsequent tools/call uses mcp-session-id and is blocked by its 'view' permission
  const blocked = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken, String(cursorSession)),
    payload: toolCallPayload('place_item', { media: image }),
  });
  expect(blocked.statusCode, blocked.body).toBe(200);
  expect(blocked.json().result.isError).toBe(true);
  expect(blocked.json().result.content[0].text).toBe('這個 agent 的權限是只能看');

  // antigravity still succeeds under its own 'edit' permission, owned by agyAgent
  const allowed = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken, String(agySession)),
    payload: toolCallPayload('place_item', { media: image, title: '由 antigravity 放入' }),
  });
  expect(allowed.statusCode, allowed.body).toBe(200);
  expect(allowed.json().result.isError).not.toBe(true);
  const placed = JSON.parse(allowed.json().result.content[0].text);
  expect(placed.item.owner).toBe(`agent:${agyAgent!.id}`);

  // No duplicate agents created on repeated calls
  expect((await f.success('getWork', { id: work.id })).agents).toHaveLength(2);

  // Switching to a new work binds the same client identity on the new work with default 'edit' permission
  const work2 = await f.success('createWork', {}, { title: '第二張畫布' });
  const cursorOnWork2 = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken, String(cursorSession)),
    payload: toolCallPayload('place_item', { media: image, title: 'cursor 在新作品' }),
  });
  expect(cursorOnWork2.statusCode, cursorOnWork2.body).toBe(200);
  expect(cursorOnWork2.json().result.isError).not.toBe(true);
  const work2Agents = (await f.success('getWork', { id: work2.id })).agents;
  expect(work2Agents).toMatchObject([{ kind: 'external', name: 'cursor', permission: 'edit' }]);

  // Feedback threads for that external agent are readable through /mcp/active
  const session = await f.success('createSession', { id: work2.id, agent_id: work2Agents[0].id });
  const { message } = await f.success(
    'createMessage',
    { id: work2.id },
    { session_id: session.id, text: '請調整飽和度', client_key: ulid(), selections: [], anchor_x: 10, anchor_y: 20 },
  );
  const feedback = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken, String(cursorSession)),
    payload: toolCallPayload('get_feedback', { claim: true }),
  });
  expect(feedback.statusCode, feedback.body).toBe(200);
  expect(feedback.json().result.content[0].text).toContain(message.id);

  // Headerless call (no mcp-session-id) reuses the already-connected external agent without duplicating
  const headerless = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: toolCallPayload('add_note', { text: '無 session header 筆記' }),
  });
  expect(headerless.statusCode, headerless.body).toBe(200);
  expect(JSON.parse(headerless.json().result.content[0].text).note.owner).toBe(`agent:${work2Agents[0].id}`);
  expect((await f.success('getWork', { id: work2.id })).agents).toHaveLength(1);

  // Reuses an unconnected pendingExternal agent when the first named client connects on a fresh work
  const work3 = await f.success('createWork', {}, { title: '待連線作品' });
  const { agent: pending } = await f.success('externalPrompt', { id: work3.id });
  expect(pending.external_connected_at).toBeNull();
  const initNamed = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: initializePayload('claude-desktop'),
  });
  expect(initNamed.statusCode, initNamed.body).toBe(200);
  expect((await f.success('getWork', { id: work3.id })).agents).toMatchObject([
    { id: pending.id, kind: 'external', name: 'claude-desktop', external_connected_at: expect.any(String) },
  ]);
});

test('security isolation: workspaceMcpToken cannot escalate and other credentials are rejected on /mcp/active', async ({
  f,
}) => {
  const { id, agent, body } = await conversation(f);
  const { thread } = await f.success('createMessage', { id }, body);
  const wsToken = f.workspaceMcpToken;
  const perWorkToken = f.mcpToken(id, agent.id);
  expect(wsToken).not.toBe(perWorkToken);

  // workspaceMcpToken works on /mcp/active and returns defensive headers
  const ok = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(wsToken),
    payload: toolCallPayload('sakkan_info'),
  });
  expect(ok.statusCode, ok.body).toBe(200);
  expect(ok.headers['x-content-type-options']).toBe('nosniff');
  expect(ok.headers['x-frame-options']).toBe('DENY');
  expect(ok.headers['content-security-policy']).toBe("frame-ancestors 'none'");
  expect(ok.headers['cache-control']).toBe('no-store');

  // GET and DELETE with valid workspace token return 405 Allow: POST
  for (const method of ['GET', 'DELETE'] as const) {
    const res = await f.app.inject({ method, url: activeMcpPath, headers: mcpHeaders(wsToken) });
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe('POST');
  }

  // workspaceMcpToken is rejected with 401 on login-ticket, /api/agent/*, browser routes, and per-work /mcp/works/...
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: loginTicketEndpoint,
        headers: { host, authorization: `Bearer ${wsToken}` },
      })
    ).statusCode,
  ).toBe(401);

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
          headers: { host, authorization: `Bearer ${wsToken}` },
          payload,
        })
      ).statusCode,
    ).toBe(401);
  }

  expect(
    (await f.app.inject({ url: '/api/works', headers: { host, authorization: `Bearer ${wsToken}` } })).statusCode,
  ).toBe(401);
  expect((await f.app.inject({ url: '/api/works', headers: { host, cookie: `sakkan=${wsToken}` } })).statusCode).toBe(
    401,
  );

  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: agentMcpPath(id, agent.id),
        headers: mcpHeaders(wsToken),
        payload: toolCallPayload('sakkan_info'),
      })
    ).statusCode,
  ).toBe(401);

  // Conversely, per-work mcpAgentToken, master token, launcher-secret, browser cookie, and missing auth all get 401 on /mcp/active
  for (const method of ['POST', 'GET', 'DELETE'] as const) {
    for (const headers of [
      { host, accept: 'application/json, text/event-stream' },
      { host, cookie: `sakkan=${f.cookie}`, accept: 'application/json, text/event-stream' },
      mcpHeaders(f.cookie),
      mcpHeaders(f.agentToken),
      mcpHeaders(f.launcherSecret),
      mcpHeaders(perWorkToken),
      mcpHeaders(wsToken.toUpperCase()),
    ]) {
      expect(
        (
          await f.app.inject({
            method,
            url: activeMcpPath,
            headers,
            ...(method === 'POST' && { payload: toolCallPayload('sakkan_info') }),
          })
        ).statusCode,
      ).toBe(401);
    }
  }
});

test('returns 404 when no open or unarchived works exist', async ({ f }) => {
  const emptyRes = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: toolCallPayload('sakkan_info'),
  });
  expect(emptyRes.statusCode).toBe(404);
  expect(emptyRes.json()).toEqual({ reason: '目前沒有開啟中的作品，請先在 Sakkan 建立或開啟一個作品' });

  const work = await f.success('createWork', {}, { title: '唯一作品' });
  await f.success('archiveWork', { id: work.id });

  const archivedRes = await f.app.inject({
    method: 'POST',
    url: activeMcpPath,
    headers: mcpHeaders(f.workspaceMcpToken),
    payload: toolCallPayload('sakkan_info'),
  });
  expect(archivedRes.statusCode).toBe(404);
  expect(archivedRes.json()).toEqual({ reason: '目前沒有開啟中的作品，請先在 Sakkan 建立或開啟一個作品' });
});
