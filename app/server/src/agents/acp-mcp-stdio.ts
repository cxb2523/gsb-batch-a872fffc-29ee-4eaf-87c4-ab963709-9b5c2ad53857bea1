import { AsyncLocalStorage } from 'node:async_hooks';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolRequest,
} from '@modelcontextprotocol/sdk/types.js';

// The standalone bridge also runs under Node's type stripper without a server build.
export const inlineMediaMiB = 64;
export const mcpPacketBytes = Math.ceil((inlineMediaMiB * 1024 ** 2) / 3) * 4 + 64 * 1024; // JSON envelope
export function stdioTransport(stdin?: Readable, stdout?: Writable) {
  return new StdioServerTransport(stdin, stdout, { maxBufferSize: mcpPacketBytes + 1 }); // NDJSON delimiter
}

// The SDK sends a cancellation notification but does not abort the original HTTP POST.
// Bind each fetch to its own call (never close the shared client to cancel a single tool).
const callScope = new AsyncLocalStorage<AbortSignal>();
export const bridgeFetch: typeof fetch = (url, init) => {
  const signal = callScope.getStore();
  return fetch(
    url,
    signal ? { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal } : init,
  );
};
const toolTimeoutMs = 5 * 60_000;
export async function forwardTool(client: Client, request: CallToolRequest, signal: AbortSignal) {
  const { params } = request;
  const deadline = new AbortController();
  try {
    return await callScope.run(AbortSignal.any([signal, deadline.signal]), () =>
      client.request({ method: 'tools/call', params }, CallToolResultSchema, { signal, timeout: toolTimeoutMs }),
    );
  } catch (error) {
    if (!signal.aborted && error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
      deadline.abort();
      return {
        isError: true,
        content: [{ type: 'text' as const, text: 'Sakkan 工具逾時，結果待確認。請先檢查畫布或留言狀態，勿直接重送。' }],
      };
    }
    throw error;
  }
}

async function bridge() {
  const { SAKKAN_MCP_URL: url, SAKKAN_MCP_TOKEN: token } = process.env;
  if (!url || !token) throw Error('Missing Sakkan MCP connection');
  // The stdio server advertises exactly the tool interface it proxies. Sakkan's
  // HTTP transport is stateless, so there are no server push events to forward.
  const client = new Client({ name: 'sakkan-stdio', version: '1.0.0' });
  const upstream = new StreamableHTTPClientTransport(new URL(url), {
    fetch: bridgeFetch,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  try {
    await client.connect(upstream);
    const server = new Server(client.getServerVersion()!, {
      instructions: client.getInstructions(),
      capabilities: { tools: {} },
    });
    server.setRequestHandler(ListToolsRequestSchema, ({ params }, { signal }) => client.listTools(params, { signal }));
    server.setRequestHandler(CallToolRequestSchema, (request, { signal }) => forwardTool(client, request, signal));
    server.onclose = () => void client.close().catch(() => undefined);
    process.stdin.once('end', () => void server.close().catch(() => undefined));
    await server.connect(stdioTransport());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void bridge().catch(() => {
    console.error('無法連線到 Sakkan MCP');
    process.exitCode = 1;
  });
