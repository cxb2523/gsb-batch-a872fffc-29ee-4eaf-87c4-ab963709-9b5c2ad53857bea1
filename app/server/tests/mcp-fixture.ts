import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, onTestFinished } from 'vitest';
import { mcpAgentToken } from '../src/http/security.js';
import { host, type TestEnv } from './fixture.js';

// Native fetch replaces Host. Preserve the production allowlist while dialing a random local port.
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
export async function connect(f: TestEnv, id: string, agentId: string, session?: string, clientName = 'canvas-tests') {
  const listening = f.app.server.address();
  const addr =
    listening && typeof listening === 'object'
      ? `http://127.0.0.1:${listening.port}`
      : await f.app.listen({ host: '127.0.0.1', port: 0 });
  const url = `${addr}/mcp/works/${id}/agents/${agentId}${session ? `?session=${session}` : ''}`;
  const auth = {
    authorization: `Bearer ${mcpAgentToken(await readFile(join(f.env.platform, 'token'), 'utf8'), id, agentId)}`,
  };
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
  return {
    client,
    call,
    post: (path = url, headers: HeadersInit = auth) => localFetch(path, { method: 'POST', headers }),
    url,
  };
}
export function firstText(r: CallToolResult) {
  const entry = r.content[0];
  if (entry?.type !== 'text') throw Error('Missing MCP text content');
  return entry.text;
}
export function json(r: CallToolResult) {
  return JSON.parse(firstText(r));
}
export function imageBytes(r: CallToolResult) {
  const image = r.content.find((c) => c.type === 'image');
  expect(image?.mimeType).toBe('image/webp');
  return Buffer.from(image!.data, 'base64');
}
