import { fileURLToPath } from 'node:url';
import { createServer as httpServer } from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acpAdapter, acpMcpBridgeArgs } from '../src/agents/acp.js';
import type { AgentContext, AgentProcess } from '../src/agents/adapter.js';
import { adapters } from '../src/agents/registry.js';
import { createServer } from '../src/http/app.js';
import { instructions } from '../src/mcp/instructions.js';
import { conversation } from './discussion-fixture.js';
import { host, test } from './fixture.js';
import { DebugLog } from '../src/debug-log.js';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const fake = fileURLToPath(new URL('./fake-acp.mjs', import.meta.url));
const mcp = { url: 'http://127.0.0.1:8800/fake', token: 'fake-acp-secret' };
const makeAdapter = (opts = {}) =>
  acpAdapter({ kind: 'agy', command: 'agy', args: [fake, JSON.stringify(opts)] }, () => ({
    command: process.execPath,
    args: [],
  }));
let opened: AgentProcess[];
beforeEach(() => {
  opened = [];
});
afterEach(async () => {
  await Promise.all(opened.map((p) => p.close()));
});
function context(extra: Partial<AgentContext> = {}): AgentContext {
  return {
    cwd: process.cwd(),
    nativeSessionId: null,
    mcp,
    onSessionId: vi.fn(),
    onExit: vi.fn(),
    ask: async () => null,
    ...extra,
  };
}
async function open(opts = {}, ctx = context()) {
  const proc = await makeAdapter(opts).open(ctx);
  opened.push(proc);
  return proc;
}
const input = (text: string) => ({ text, images: [] });
async function audit(proc: AgentProcess) {
  const result = await proc.run(input('audit'));
  expect(result.ok).toBe(true);
  return JSON.parse(result.text) as { method: string; params: Record<string, unknown> }[];
}

it('opens a fresh session, sends text and images, and only replies with this turn’s message text', async () => {
  const ctx = context();
  const proc = await open({ image: true, http: true }, ctx);
  expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('fake-new');
  expect(await proc.run({ text: '繪圖', images: [{ mime: 'image/png', base64: 'ZmFrZQ==' }] })).toEqual({
    ok: true,
    text: 'first second',
  });
  const [init, start, prompt] = await audit(proc);
  expect(init).toMatchObject({ method: 'initialize', params: { protocolVersion: 1 } });
  const caps = init.params.clientCapabilities;
  expect(caps).not.toHaveProperty('fs');
  expect(caps).not.toHaveProperty('terminal');
  expect(start).toEqual({
    method: 'session/new',
    params: {
      cwd: ctx.cwd,
      mcpServers: [
        {
          type: 'http',
          name: 'sakkan',
          url: mcp.url,
          headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }],
        },
      ],
    },
  });
  expect(prompt).toEqual({
    method: 'session/prompt',
    params: {
      sessionId: 'fake-new',
      prompt: [
        { type: 'text', text: '繪圖' },
        { type: 'image', mimeType: 'image/png', data: 'ZmFrZQ==' },
      ],
    },
  });
});

it.each([
  [{ resume: true, load: true }, 'session/resume'],
  [{ load: true }, 'session/load'],
  [{}, 'session/new'],
] as const)('restores the native session with %j using %s', async (opts, method) => {
  const ctx = context({ nativeSessionId: 'old' });
  const proc = await open(opts, ctx);
  expect(await proc.run({ text: 'next', images: [{ mime: 'image/png', base64: 'aQ==' }] })).toEqual({
    ok: true,
    text: 'first second',
  });
  const [_, start, prompt] = await audit(proc);
  const fresh = method === 'session/new';
  expect(start).toEqual({
    method,
    params: {
      cwd: ctx.cwd,
      ...(!fresh && { sessionId: 'old' }),
      mcpServers: [
        {
          name: 'sakkan',
          command: process.execPath,
          args: acpMcpBridgeArgs(),
          env: [
            { name: 'SAKKAN_MCP_URL', value: mcp.url },
            { name: 'SAKKAN_MCP_TOKEN', value: mcp.token },
          ],
        },
      ],
    },
  });
  expect(JSON.stringify(acpMcpBridgeArgs())).not.toContain(mcp.token);
  expect(prompt.params.prompt).toEqual([{ type: 'text', text: 'next' }]);
  expect(proc.nativeSessionId).toBe(fresh ? 'fake-new' : 'old');
  expect(ctx.onSessionId).toHaveBeenCalledTimes(fresh ? 1 : 0);
});

it.each([
  [{ fork: true, cursors: true }, 'session/fork', 'saved-cursor', 'saved-cursor'],
  [{ fork: true }, 'session/fork', null, undefined],
  [{ resume: true }, 'session/new', 'saved-cursor', undefined],
] as const)('branches a copied session using %j → %s', async (opts, method, nativePosition, cursorId) => {
  const ctx = context({ nativeSessionId: 'original', forkPending: true, nativePosition, onNativePosition: vi.fn() });
  const proc = await open(opts, ctx);
  expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('fake-new');
  expect(proc.nativeSessionId).toBe('fake-new');
  await proc.run(input('next'));
  const [, start] = await audit(proc);
  expect(start.method).toBe(method);
  expect(start.params.sessionId).toBe(method === 'session/fork' ? 'original' : undefined);
  expect(start.params.cursorId).toBe(cursorId);
  if (cursorId) expect(ctx.onNativePosition).toHaveBeenCalledWith('fake-new', 'after-turn');
});

it('falls back to a fresh session instead of forking the full source when the agent rejects the saved cursor', async () => {
  const onSessionWarning = vi.fn();
  const onNativePosition = vi.fn();
  const ctx = context({
    nativeSessionId: 'original',
    forkPending: true,
    nativePosition: 'saved-cursor',
    onSessionWarning,
    onNativePosition,
  });
  const proc = await open({ fork: true, rejectCursor: true }, ctx);
  expect(proc.nativeSessionId).toBe('fake-new');
  expect(ctx.onSessionId).toHaveBeenCalledExactlyOnceWith('fake-new');
  expect(onNativePosition).toHaveBeenCalledWith('fake-new', null);
  expect(onSessionWarning).toHaveBeenCalledExactlyOnceWith('未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。');
  const calls = await audit(proc);
  expect(calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
});

it('only clears the saved position if the agent revokes that cursor', async () => {
  const onNativePosition = vi.fn();
  const ctx = context({ nativeSessionId: 'original', nativePosition: 'saved-cursor', onNativePosition });
  const proc = await open({ load: true, revokeCursor: true }, ctx);
  expect(onNativePosition).toHaveBeenCalledExactlyOnceWith('original', null);
  expect(await proc.run(input('next'))).toEqual({ ok: true, text: 'first second' });
});

it.each(['permit', 'permit-always', 'skip', 'skip-always', null])(
  'passes the permission choice %s through unchanged',
  async (selected) => {
    const ask = vi.fn(async () => selected);
    const proc = await open({}, context({ ask }));
    const result = await proc.run(input('permission'));
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.text)).toEqual(
      selected ? { outcome: 'selected', optionId: selected } : { outcome: 'cancelled' },
    );
    expect(ask).toHaveBeenCalledExactlyOnceWith({
      kind: 'tool',
      title: 'Write a note file',
      detail: '{"path":"note.txt"}',
      options: [
        { id: 'permit', label: 'Do it', role: 'allow' },
        { id: 'permit-always', label: 'Always do it', role: 'always' },
        { id: 'skip', label: 'Skip it', role: 'deny' },
        { id: 'skip-always', label: 'Never do it', role: 'deny' },
      ],
      signal: expect.any(AbortSignal),
    });
  },
);

it('uses session/cancel and cancels a pending permission when interrupted', async () => {
  let announce!: () => void;
  const asking = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const abort = vi.fn();
  const proc = await open(
    {},
    context({
      ask: ({ signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener(
            'abort',
            () => {
              abort();
              resolve(null);
            },
            { once: true },
          );
          announce();
        }),
    }),
  );
  const result = proc.run(input('wait'));
  await asking;
  await proc.interrupt();
  expect(await result).toEqual({ ok: false, text: '', error: 'agy 已中斷這一輪' });
  expect(abort).toHaveBeenCalledTimes(1);
  expect((await audit(proc)).some(({ method }) => method === 'session/cancel')).toBe(true);
});

it.each([
  ['refusal', '拒絕'],
  ['max_tokens', 'token 上限'],
  ['max_turn_requests', '請求上限'],
])('reports stop reason %s as a failed turn', async (stop, detail) => {
  const proc = await open({ stop });
  expect(await proc.run(input('next'))).toMatchObject({ ok: false, error: expect.stringContaining(detail) });
});

it('reads grouped models, changes only the affected configs, and keeps mode untouched', async () => {
  const proc = await open({}, context({ modelChoice: { model: 'a', effort: 'xhigh' } }));
  expect(await proc.listModels?.()).toMatchObject({
    current: { model: 'a', effort: 'high' },
    models: [
      { id: 'a', name: 'A', efforts: ['low', 'high', 'xhigh'] },
      { id: 'b', name: 'B' },
    ],
  });
  const warning = await proc.applyModel({ model: 'b', effort: 'xhigh' });
  expect(warning?.message).toContain('不支援指定的思考強度');
  expect((await proc.listModels?.())?.models[1].efforts).toEqual(['low', 'high']);
  expect(await proc.applyModel({ model: 'b', effort: 'low' })).toBeUndefined();
  await proc.applyModel({ model: 'b', effort: 'low' });
  await proc.applyModel({ model: null, effort: null });
  expect((await audit(proc)).filter(({ method }) => method.includes('/set_'))).toEqual(
    [
      ['thinking', 'xhigh'],
      ['engine', 'b'],
      ['thinking', 'low'],
      ['engine', 'a'],
      ['thinking', 'high'],
    ].map(([configId, value]) => ({
      method: 'session/set_config_option',
      params: { configId, value, sessionId: 'fake-new' },
    })),
  );
});

it('falls back to the legacy models field and set_model', async () => {
  const proc = await open({ legacy: true }, context({ modelChoice: { model: 'b', effort: null } }));
  expect(await proc.listModels?.()).toEqual({
    current: { model: 'a', effort: null },
    models: [
      { id: 'a', name: 'A', efforts: [] },
      { id: 'b', name: 'B', efforts: [] },
    ],
  });
  expect((await audit(proc)).filter(({ method }) => method.includes('/set_'))).toEqual([
    { method: 'session/set_model', params: { modelId: 'b', sessionId: 'fake-new' } },
  ]);
});

it.each(['initialize', 'session/new'])('reports login required during %s without signing in', async (auth) => {
  await expect(open({ auth })).rejects.toThrow('agy 還沒登入，請在終端執行 agy 登入');
});
it('reports login required during the prompt', async () => {
  const proc = await open({ auth: 'session/prompt' });
  expect(await proc.run(input('text'))).toMatchObject({ ok: false, error: 'agy 還沒登入，請在終端執行 agy 登入' });
});

test('only discovers models using a closeable temporary session and logs methods without credentials', async ({
  f,
}) => {
  const log = new DebugLog(f.dir);
  try {
    await log.run(async () => {
      const data = await makeAdapter({ reportClose: true }).listModels({ cwd: f.dir });
      expect(data.current).toEqual({ model: 'a', effort: 'high' });
      await expect(makeAdapter({ close: false }).listModels({ cwd: f.dir })).rejects.toThrow('不支援關閉暫時對話');
      const proc = await open({ http: true, reportClose: true }, context({ cwd: f.dir }));
      await proc.run(input('permission'));
      await proc.close();
    });
  } finally {
    log.close();
  }
  const directory = join(f.dir, 'logs');
  const text = await readFile(join(directory, (await readdir(directory))[0]), 'utf8');
  for (const item of [
    '→ initialize',
    '→ session/new',
    '→ session/close',
    'fixture closed the session',
    '← session/update',
    '← session/request_permission',
    '權限詢問',
  ])
    expect(text).toContain(item);
  expect(text.match(/→ session\/new/g)).toHaveLength(2);
  expect(text).not.toContain(mcp.token);
});

test('agy handoff returns HTTP 409 even before it has started a native session', async ({ f }) => {
  const { id, session } = await conversation(f, 'agy');
  await f.app.close();
  const { app } = await createServer(f.env, { adapters });
  try {
    const reply = await app.inject({
      method: 'POST',
      url: `/api/works/${id}/sessions/${session.id}/handoff`,
      headers: { host, cookie: `sakkan=${f.cookie}` },
    });
    expect(reply.statusCode).toBe(409);
    expect(reply.json()).toEqual({ reason: 'agy 還不能交給終端' });
  } finally {
    await app.close();
  }
});

it('forwards identical MCP instructions, tools and tool results from stateless HTTP over stdio', async () => {
  const origin = httpServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${mcp.token}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const server = new McpServer({ name: 'sakkan-canvas', version: '1.0.0' }, { instructions });
    server.registerTool(
      'sakkan_info',
      { description: 'Sakkan documentation', inputSchema: { prefix: z.string() } },
      ({ prefix }) => ({ content: [{ type: 'text', text: prefix + instructions }] }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    void server
      .connect(transport)
      .then(() => transport.handleRequest(req, res))
      .finally(() => server.close());
  }).listen(0, '127.0.0.1');
  const direct = new Client({ name: 'test', version: '1' });
  const via = new Client({ name: 'test-stdio', version: '1' });
  try {
    await once(origin, 'listening');
    const addr = origin.address();
    if (!addr || typeof addr === 'string') throw Error('Expected TCP listener');
    const url = `http://127.0.0.1:${addr.port}`;
    await direct.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } },
      }),
    );
    await via.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: acpMcpBridgeArgs(),
        env: { SAKKAN_MCP_URL: url, SAKKAN_MCP_TOKEN: mcp.token },
        stderr: 'pipe',
      }),
    );
    expect(via.getInstructions()).toBe(instructions);
    expect(via.getServerVersion()).toEqual(direct.getServerVersion());
    expect(await via.listTools()).toEqual(await direct.listTools());
    const call = { name: 'sakkan_info', arguments: { prefix: 'prefix: ' } };
    expect(await via.callTool(call)).toEqual(await direct.callTool(call));
  } finally {
    await Promise.all([direct.close(), via.close()]);
    await new Promise<void>((resolve, reject) => origin.close((error) => (error ? reject(error) : resolve())));
  }
});
