import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, type CallToolResult, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { currentDebugLog, debugError, debugLog } from '../debug-log.js';
import { z } from 'zod';
import { itemSchema, labelSchema, SAKKAN_AUTHOR, type Actor } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { emitAfterTool, emitBeforeTool } from './cursor.js';
import type { CommentTarget } from './edit-tools.js';

export const id = itemSchema.shape.id;
export const label = labelSchema;
export const text = (value: unknown) => ({
  type: 'text' as const,
  text: typeof value === 'string' ? value : JSON.stringify(value),
});
export const result = (value: unknown): CallToolResult => ({ content: [text(value)] });
export const externalAuthor = label.refine((s) => s.toLowerCase() !== SAKKAN_AUTHOR.toLowerCase(), '系統署名不可使用');
const author = externalAuthor.optional().describe('Optional subagent name; omit when acting as the main agent.');

// Match SDK responses to tool calls, including validation failures before a tool handler is reached.
function observeCalls(transport: Transport, subject: string) {
  const calls = new Map<RequestId, string>();
  const receive = transport.onmessage;
  transport.onmessage = (message, extra) => {
    if ('id' in message && 'method' in message && message.method === 'tools/call') {
      const parsed = CallToolRequestSchema.safeParse(message);
      calls.set(message.id, parsed.success ? parsed.data.params.name : '（格式無效）');
    }
    receive?.(message, extra);
  };
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    if ('id' in message && message.id !== undefined && !('method' in message)) {
      const name = calls.get(message.id);
      if (name !== undefined) {
        calls.delete(message.id);
        const result = 'result' in message ? (message.result as CallToolResult) : undefined;
        const rejection =
          'error' in message
            ? message.error.message
            : result?.isError
              ? result.content
                  .filter((part) => part.type === 'text')
                  .map((part) => part.text)
                  .join(' ') || '工具執行失敗'
              : undefined;
        debugLog('MCP', `${subject} ${name} ${rejection === undefined ? '成功' : `被拒絕：${rejection}`}`);
      }
    }
    return send(message, options);
  };
}

export function toolsFor(
  server: McpServer,
  agentId: string,
  subject: string,
  requestSignal?: (id: RequestId) => AbortSignal,
  cursor?: { h: WorkHandle; commentTarget: () => CommentTarget | undefined },
) {
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (
      input: z.output<z.ZodObject<S>>,
      actor: Actor,
      signal: AbortSignal,
    ) => CallToolResult | Promise<CallToolResult>,
  ) {
    const schema = z.strictObject({ ...shape, author });
    server.registerTool<never, z.ZodType>(name, { description, inputSchema: schema }, async (args, extra) => {
      // The SDK validated args against the strict merged schema above.
      const { author: by, ...input } = args as { author?: string } & Record<string, unknown>;
      const actor: Actor = by ? `subagent:${agentId}:${by}` : `agent:${agentId}`;
      const signal = requestSignal ? AbortSignal.any([extra.signal, requestSignal(extra.requestId)]) : extra.signal;
      signal.throwIfAborted();
      if (cursor) {
        try {
          emitBeforeTool(cursor.h, agentId, actor, name, input, cursor.commentTarget);
        } catch (error) {
          debugError(error, `MCP cursor before ${subject} ${name}`);
        }
      }
      const out = await run(input as z.output<z.ZodObject<S>>, actor, signal);
      if (cursor) {
        try {
          emitAfterTool(cursor.h, agentId, actor, name, input, out, cursor.commentTarget);
        } catch (error) {
          debugError(error, `MCP cursor after ${subject} ${name}`);
        }
      }
      return out;
    });
  }
  return Object.assign(tool, {
    async connect(transport: Transport) {
      await server.connect(transport);
      if (currentDebugLog()) observeCalls(transport, subject);
    },
  });
}
export type Tool = ReturnType<typeof toolsFor>;
