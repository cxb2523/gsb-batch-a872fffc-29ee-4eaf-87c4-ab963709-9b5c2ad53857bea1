import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CancelledNotificationSchema, isInitializeRequest, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MCP_SERVER_NAME, type Agent, type Item } from '@sakkan/shared';
import { activeExternalAgent, connectExternal, getAgent } from '../db/agents.js';
import { claimedThread } from '../db/discussion.js';
import { getItem } from '../db/records.js';
import { commentPosition } from '../agents/input.js';
import { mcpPacketBytes } from '../agents/acp-mcp-stdio.js';
import type { Catalog, WorkHandle } from '../works/catalog.js';
import { toolsFor } from './tools.js';
import { instructions } from './instructions.js';
import { readTools } from './read-tools.js';
import type { Thumbnails } from '../blobs/store.js';
import { psdTools } from './psd-tools.js';
import { editTools, type CommentTarget } from './edit-tools.js';
import { debugError } from '../debug-log.js';
import { debugSubject } from '../debug-subject.js';

// Each POST has its own SDK server. Only live calls are shared between POSTs;
// qualify request IDs by the SDK client's handshake ID, work, agent and session.
function requestCancellations(active: Map<string, AbortController>, scope: string[], client: string | undefined) {
  let closed = false;
  const calls = new Map<RequestId, AbortController>();
  const key = (id: RequestId) => JSON.stringify([...scope, client, id]);
  return {
    start(id: RequestId) {
      if (closed) return;
      const controller = new AbortController();
      calls.set(id, controller);
      if (client) active.set(key(id), controller);
    },
    cancel(id: RequestId) {
      (calls.get(id) ?? (client ? active.get(key(id)) : undefined))?.abort();
    },
    signal(id: RequestId) {
      return calls.get(id)?.signal ?? AbortSignal.abort();
    },
    close() {
      closed = true;
      for (const [id, controller] of calls) {
        controller.abort();
        if (client && active.get(key(id)) === controller) active.delete(key(id));
      }
      calls.clear();
    },
  };
}

export const agentMcpPath = (work = ':work_id', agent = ':agent_id') => `/mcp/works/${work}/agents/${agent}`;
export const activeMcpPath = '/mcp/active';
const maxSessionClients = 512;

function initializeClientName(body: unknown) {
  const initialize = isInitializeRequest(body) ? body : undefined;
  const name =
    typeof initialize?.params.clientInfo.name === 'string'
      ? initialize.params.clientInfo.name.trim() || undefined
      : undefined;
  return { initialize, name };
}

export function mcpRoute(app: FastifyInstance, works: Catalog, thumbs?: Thumbnails) {
  const active = new Map<string, AbortController>();
  const sessionClients = new Map<string, string>();
  const getSessionClient = (id: string) => {
    const name = sessionClients.get(id);
    if (name === undefined) return undefined;
    sessionClients.delete(id);
    sessionClients.set(id, name);
    return name;
  };
  const rememberSessionClient = (id: string, name: string) => {
    sessionClients.delete(id);
    sessionClients.set(id, name);
    if (sessionClients.size > maxSessionClients) {
      const oldest = sessionClients.keys().next().value;
      if (oldest !== undefined) sessionClients.delete(oldest);
    }
  };

  async function handleMcpPost(
    request: FastifyRequest,
    reply: FastifyReply,
    h: WorkHandle,
    agent: Agent,
    options: {
      session?: unknown;
      includeActiveWork?: boolean;
      onInitialized?: (sessionId: string, clientName: string | undefined) => void;
    } = {},
  ) {
    const server = new McpServer({ name: MCP_SERVER_NAME, version: '1.0.0' }, { instructions });
    const subject = debugSubject(h, agent);
    const { session, includeActiveWork = false, onInitialized } = options;
    const client = request.headers['mcp-session-id'];
    const calls = requestCancellations(
      active,
      [h.id, agent.id, typeof session === 'string' ? session : ''],
      typeof client === 'string' ? client : undefined,
    );
    const commentTarget = (): CommentTarget | undefined => {
      const thread = typeof session === 'string' ? claimedThread(h, agent.id, session) : undefined;
      if (!thread) return undefined;
      const point = commentPosition(h, thread);
      let item: Item | undefined;
      if (thread.anchor_item_id) {
        try {
          const found = getItem(h.db, h.id, thread.anchor_item_id);
          if (!found.archived_at) item = found;
        } catch {
          /* Archived or missing anchor item falls back to comment point. */
        }
      }
      return { thread_id: thread.id, point, item };
    };
    const tool = toolsFor(server, agent.id, subject, calls.signal, { h, commentTarget });
    readTools(tool, h, agent.id, { includeActiveWork });
    editTools(tool, h, commentTarget, thumbs);
    psdTools(tool, h, thumbs);
    const { initialize, name: clientName } = initializeClientName(request.body);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: initialize ? randomUUID : undefined,
      onsessioninitialized: (sessionId) => {
        onInitialized?.(sessionId, clientName);
        if (agent.kind !== 'external' || agent.external_connected_at) return;
        if (clientName) connectExternal(h, agent.id, clientName);
      },
      enableJsonResponse: true,
    });
    server.server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
      if (params.requestId !== undefined) calls.cancel(params.requestId);
    });
    await tool.connect(transport);
    const receive = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if ('id' in message && 'method' in message && message.method === 'tools/call') calls.start(message.id);
      receive?.(message, extra);
    };
    reply.hijack();
    reply.raw.setHeader('X-Content-Type-Options', 'nosniff');
    reply.raw.setHeader('X-Frame-Options', 'DENY');
    reply.raw.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    reply.raw.setHeader('Cache-Control', 'no-store');
    // IncomingMessage.close can also mean a complete request body. The response
    // closing before finish is the indication that the caller has actually left.
    const onClose = () => {
      if (!reply.raw.writableFinished) calls.close();
    };
    reply.raw.once('close', onClose);
    try {
      if (!reply.raw.destroyed) await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      debugError(error, `MCP ${subject}`);
      throw error;
    } finally {
      reply.raw.off('close', onClose);
      calls.close();
      await server.close();
    }
  }

  app.route<{ Params: { work_id: string; agent_id: string }; Querystring: { session?: unknown } }>({
    method: ['POST', 'GET', 'DELETE'],
    url: agentMcpPath(),
    bodyLimit: mcpPacketBytes,
    config: { auth: 'mcp' },
    handler: async (request, reply) => {
      const h = works.get(request.params.work_id);
      const agent = getAgent(h, request.params.agent_id);
      if (request.method !== 'POST') return reply.header('Allow', 'POST').code(405).send();
      await handleMcpPost(request, reply, h, agent, { session: request.query.session });
    },
  });

  app.route({
    method: ['POST', 'GET', 'DELETE'],
    url: activeMcpPath,
    bodyLimit: mcpPacketBytes,
    config: { auth: 'mcp-workspace' },
    handler: async (request, reply) => {
      if (request.method !== 'POST') return reply.header('Allow', 'POST').code(405).send();
      const h = works.activeWork();
      const { name: initName } = initializeClientName(request.body);
      const client = request.headers['mcp-session-id'];
      const sessionClientName = initName ?? (typeof client === 'string' ? getSessionClient(client) : undefined);
      const agent = activeExternalAgent(h, sessionClientName);
      await handleMcpPost(request, reply, h, agent, {
        includeActiveWork: true,
        onInitialized: (sessionId, name) => {
          if (name) rememberSessionClient(sessionId, name);
        },
      });
    },
  });
}
