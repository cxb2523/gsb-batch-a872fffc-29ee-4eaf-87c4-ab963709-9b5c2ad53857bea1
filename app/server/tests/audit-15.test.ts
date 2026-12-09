import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import Fastify from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ulid } from 'ulid';
import { afterEach, expect, it, onTestFinished, test as base, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import { bridgeFetch, forwardTool, mcpPacketBytes, stdioTransport } from '../src/agents/acp-mcp-stdio.js';
import * as downloads from '../src/blobs/download.js';
import * as preview from '../src/mcp/image-output.js';
import { instructions, mediaSizeHint } from '../src/mcp/instructions.js';
import { agentMcpPath, mcpRoute } from '../src/mcp/route.js';
import { createAgent, createSession } from '../src/db/agents.js';
import { createMessage } from '../src/db/discussion.js';
import * as feedback from '../src/db/feedback.js';
import { Catalog } from '../src/works/catalog.js';
import { deferred } from './agent-fixture.js';
import { png, screenshot } from './discussion-fixture.js';

const MiB = 1024 ** 2;
const headers = { accept: 'application/json, text/event-stream' };
const initialize = {
  jsonrpc: '2.0',
  method: 'initialize',
  id: 1,
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
};
const toolCall = (name: string, args: object = {}, id = 2) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});
function endpoint(works: Catalog, work: string, agent: string) {
  const app = Fastify({ bodyLimit: downloads.maxBytes });
  mcpRoute(app, works);
  onTestFinished(() => app.close());
  const post = (body: object, client?: string) =>
    app.inject({
      method: 'POST',
      url: agentMcpPath(work, agent),
      headers: { ...headers, ...(client && { 'mcp-session-id': client }) },
      payload: body,
    });
  return { app, post };
}
function scene(works: Catalog) {
  const h = works.get(works.create().id);
  const agent = createAgent(h, { kind: 'pi', name: '畫師' });
  const { id: session_id } = createSession(h, agent.id);
  return {
    ...endpoint(works, h.id, agent.id),
    h,
    agent,
    body: { session_id, client_key: ulid(), text: '第一則留言', anchor_x: 1, anchor_y: 2, selections: [] },
  };
}
const test = base.extend<{ work: ReturnType<typeof scene> }>({
  work: async ({}, use) => {
    const dir = mkdtempSync(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'mcp-transport-'));
    const works = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: join(dir, 'thumbs') });
    try {
      await use(scene(works));
    } finally {
      works.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('008: the stdio bridge accepts an 8 MiB file after base64 framing, and still closes on overflow', async () => {
  const stdin = new PassThrough();
  const transport = stdioTransport(stdin, new PassThrough());
  const received = vi.fn(),
    error = vi.fn(),
    close = vi.fn();
  Object.assign(transport, { onmessage: received, onerror: error, onclose: close });
  await transport.start();
  try {
    const base64 = Buffer.alloc(8 * MiB).toString('base64');
    const message = toolCall('place_item', { media: { base64, mime: 'image/png' } });
    stdin.write(Buffer.from(JSON.stringify(message) + '\n'));
    expect(received.mock.calls[0]?.[0].params.arguments.media.base64.length).toBe(base64.length);
    expect(close).not.toHaveBeenCalled();
    // Include the byte reserved for the newline: this line cannot possibly fit.
    stdin.write(Buffer.alloc(mcpPacketBytes + 2));
    expect(error).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await transport.close();
  }
});

it('009: cancellation aborts just the original HTTP fetch; a slow call gets more than 60s, then an uncertain result without replay', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const started = [deferred<AbortSignal>(), deferred<AbortSignal>()];
  let posts = 0;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'GET') return new Response(null, { status: 405 });
    const message = JSON.parse(String(init.body));
    if (message.method === 'initialize')
      return Response.json({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'test', version: '1' },
        },
      });
    if (message.method !== 'tools/call') return new Response(null, { status: 202 });
    const signal = init.signal!;
    started[posts++].resolve(signal);
    return new Promise<Response>((_done, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  const client = new Client({ name: 'proxy', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://mcp.test'), { fetch: bridgeFetch }));
  try {
    const abort = new AbortController();
    const call = { method: 'tools/call' as const, params: { name: 'place_item' } };
    const stopped = forwardTool(client, call, abort.signal);
    const slow = forwardTool(client, call, new AbortController().signal);
    const [first, second] = await Promise.all(started.map((s) => s.promise));
    const rejected = expect(stopped).rejects.toThrow('explicit cancel');
    abort.abort(new Error('explicit cancel'));
    await rejected;
    expect(first.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(second.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await slow).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringMatching(/結果待確認.*勿直接重送/) }],
    });
    expect(second.aborted).toBe(true);
    expect(posts).toBe(2);
  } finally {
    await client.close();
  }
});

test('139: while the winner renders a selection, a second claimant gets neither the text nor a screenshot', async ({
  work: { h, post, body },
}) => {
  const { message } = await createMessage(h, {
    ...body,
    selections: [
      { kind: 'area', world_rect_json: { x: 0, y: 0, w: 12, h: 8 }, images: [], screenshot: await screenshot() },
    ],
  });
  const entered = deferred<void>(),
    release = deferred<void>();
  const render = preview.imageContent;
  const spy = vi.spyOn(preview, 'imageContent').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return render(...args);
  });
  const claim = toolCall('get_feedback', { claim: true });
  const first = post(claim).then((r) => r.json().result);
  try {
    await entered.promise;
    const second = (await post(claim)).json().result;
    expect(second.content).toEqual([{ type: 'text', text: 'No matching feedback.' }]);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
  }
  const won = await first;
  expect(JSON.parse(won.content[0].text)).toMatchObject({ message_id: message.id, text: body.text });
  expect(won.content[2].type).toBe('image');
  expect(JSON.parse(won.content.at(-1).text)).toEqual({ claimed: [message.id] });
});

test('139: when another worker takes part of the candidate batch, return only IDs that claimMessages actually acquired', async ({
  work: { h, post, body },
}) => {
  const lost = await createMessage(h, body);
  const kept = await createMessage(h, { ...body, client_key: ulid(), text: 'not yet claimed' });
  const claim = feedback.claimMessages;
  vi.spyOn(feedback, 'claimMessages').mockImplementationOnce((work, actor, candidates) => {
    claim(work, actor, [lost.message.id]);
    return claim(work, actor, candidates);
  });
  const result = (await post(toolCall('get_feedback', { claim: true }))).json().result;
  expect(result.content.map((part: { text: string }) => JSON.parse(part.text))).toEqual([
    expect.objectContaining({ message_id: kept.message.id, text: kept.message.text }),
    { claimed: [kept.message.id] },
  ]);
});

test('142: cancellation in another POST stops only the corresponding client before the async media write', async ({
  work: { h, post },
}) => {
  const handshake = async () => {
    const response = await post(initialize);
    const client = response.headers['mcp-session-id'];
    if (typeof client !== 'string') throw Error('Missing negotiated client ID');
    return client;
  };
  const clients = await Promise.all([handshake(), handshake()]);
  expect(clients[0]).not.toBe(clients[1]);
  const entered = clients.map(() => deferred<void>()),
    release = deferred<void>();
  const bytes = await png(4, 4, 'blue');
  vi.spyOn(downloads, 'download').mockImplementation(async (url) => {
    entered[Number(new URL(url).pathname.slice(1))].resolve();
    await release.promise;
    return { stream: Readable.from([bytes]), name: 'image.png', mime: 'image/png' };
  });
  const pending = clients.map((client, i) =>
    post(toolCall('place_item', { media: { url: `https://example.org/${i}` } }, 0), client).then(
      (r) => r.json().result,
    ),
  );
  try {
    await Promise.all(entered.map((e) => e.promise));
    const ack = await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 0 } }, clients[0]);
    expect(ack.statusCode).toBe(202);
  } finally {
    release.resolve();
  }
  const [cancelled, done] = await Promise.all(pending);
  expect(cancelled.isError).toBe(true);
  expect(done.isError).not.toBe(true);
  expect(h.db.prepare('SELECT COUNT(*) n FROM items').get()?.n).toBe(1);
  expect(h.db.prepare('SELECT COUNT(*) n FROM versions').get()?.n).toBe(1);
});

test('009/142: a dropped response cancels even a headerless POST before it can publish media', async ({
  work: { app, post, h },
}) => {
  const entered = deferred<void>(),
    release = deferred<void>();
  let response!: ServerResponse;
  app.addHook('onRequest', async (_request, reply) => {
    response = reply.raw;
  });
  const bytes = await png(3, 3, 'blue');
  vi.spyOn(downloads, 'download').mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return { stream: Readable.from([bytes]), name: 'image.png', mime: 'image/png' };
  });
  const closed = vi.spyOn(McpServer.prototype, 'close');
  const pending = expect(
    post(toolCall('place_item', { media: { url: 'https://example.org/pending.png' } })),
  ).rejects.toThrow('response destroyed before completion');
  try {
    await entered.promise;
    expect(response.writableFinished).toBe(false);
    response.emit('close'); // simulate the peer's socket closing after the tool has started
  } finally {
    release.resolve();
  }
  await pending;
  // A disconnected peer cannot receive a tool result. Wait for the route's own cleanup.
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  expect(h.db.prepare('SELECT COUNT(*) n FROM items').get()?.n).toBe(0);
  expect(h.db.prepare('SELECT COUNT(*) n FROM files').get()?.n).toBe(0);
});

test('148: the MCP limit includes base64 and an envelope, rejects overflow and does not raise the REST limit', async ({
  work: { h, agent, app },
}) => {
  app.post('/control', async () => ({}));
  const route = agentMcpPath(h.id, agent.id);
  const send = (url: string, length: number) =>
    app.inject({
      method: 'POST',
      url,
      headers: { ...headers, 'content-type': 'application/json', 'content-length': String(length) },
      payload: '{}',
    });
  const legal = Math.ceil(downloads.maxBytes / 3) * 4 + 1024;
  // Fastify checks the declared size before reading. A mismatched short body gets 400
  // only after passing that gate, so these boundary tests do not allocate several 85 MiB strings.
  expect((await send(route, legal)).json().code).toBe('FST_ERR_CTP_INVALID_CONTENT_LENGTH');
  expect((await send(route, mcpPacketBytes + 1)).statusCode).toBe(413);
  expect((await send('/control', legal)).statusCode).toBe(413);
});

test('151/148: handshake and sakkan_info agree on managed vs terminal coordinates and the path threshold; labels still trim, reply bodies do not', async ({
  work: { h, post, body },
}) => {
  const guide = (await post(initialize)).json().result.instructions;
  expect(guide).toBe(instructions);
  expect(guide).toMatch(/place_here, omit both x and y/);
  expect(guide).toContain('first free spot to the right of the commented item');
  expect(guide).toMatch(/terminal turns[^.]+free spot/);
  expect(guide).toContain(mediaSizeHint);
  expect(guide).toMatch(/absolute local path[^.]+64 MiB/);
  expect((await post(toolCall('sakkan_info'))).json().result.content[0].text).toBe(guide);
  const { tools } = (await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).json().result;
  for (const [name, param] of [
    ['place_item', 'media'],
    ['add_version', 'media'],
    ['add_layer', 'image'],
  ]) {
    const tool = tools.find((t: { name: string }) => t.name === name);
    expect(tool.inputSchema.properties[param].description).toContain(mediaSizeHint);
  }
  const { thread } = await createMessage(h, body);
  const text = '    indented Markdown\n';
  const reply = (await post(toolCall('reply', { thread_id: thread.id, author: '  ink  ', text }))).json().result;
  expect(JSON.parse(reply.content[0].text)).toMatchObject({ author: 'ink', text });
});
