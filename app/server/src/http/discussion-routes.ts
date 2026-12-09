import { AGENT_INFO, HOST, API_PORT } from '@sakkan/shared';
import { quoteTerminalArg } from '../platform/terminal.js';
import { installedAgentDiscovery } from '../agents/installed.js';
import { activeMcpPath, agentMcpPath } from '../mcp/route.js';
import { externalAuthor } from '../mcp/tools.js';
import { externalPrompt, workspaceExternalPrompt } from '../mcp/instructions.js';
import type { FastifyInstance } from 'fastify';
import type { Catalog } from '../works/catalog.js';
import {
  agentReply,
  replyActor,
  createMessage,
  retryMessage,
  patchThread,
  threadDetail,
  transferSession,
} from '../db/discussion.js';
import { handoffSummary } from '../db/handoff-summary.js';
import {
  pendingExternal,
  createAgent,
  createSession,
  getAgent,
  getSession,
  patchAgent,
  patchSessionModel,
  sessionDirectory,
} from '../db/agents.js';
import { fail } from '../works/paths.js';
import { currentDebugLog } from '../debug-log.js';
import type { AgentRunner } from '../agents/runner.js';
import { register } from './register.js';
import { mcpAgentToken, workspaceMcpToken } from './security.js';

export function discussionRoutes(app: FastifyInstance, works: Catalog, token: string, runner?: AgentRunner) {
  register(app, 'installedAgents', installedAgentDiscovery());
  register(app, 'externalPrompt', ({ params }, reply) => {
    const h = works.get(params.id),
      agent = pendingExternal(h);
    const address = app.server.address();
    const port = address && typeof address === 'object' ? address.port : API_PORT;
    const scopedToken = mcpAgentToken(token, h.id, agent.id);
    currentDebugLog()?.protect(scopedToken);
    reply.header('Cache-Control', 'no-store');
    return { agent, prompt: externalPrompt(`http://${HOST}:${port}${agentMcpPath(h.id, agent.id)}`, scopedToken) };
  });
  register(app, 'workspaceMcpPrompt', (_input, reply) => {
    const address = app.server.address();
    const port = address && typeof address === 'object' ? address.port : API_PORT;
    const scopedToken = workspaceMcpToken(token);
    const url = `http://${HOST}:${port}${activeMcpPath}`;
    currentDebugLog()?.protect(scopedToken);
    reply.header('Cache-Control', 'no-store');
    return { url, token: scopedToken, prompt: workspaceExternalPrompt(url, scopedToken) };
  });
  register(app, 'createMessage', async ({ params, body }) => {
    const h = works.get(params.id);
    const result = await createMessage(h, body);
    if (result.message.status === 'queued') runner?.wake(h, result.thread.session_id);
    return result;
  });
  register(app, 'retryMessage', ({ params }) => {
    const h = works.get(params.id);
    const message = retryMessage(h, params.message_id);
    if (message.status === 'queued')
      runner?.wake(
        h,
        String(h.db.prepare('SELECT session_id FROM threads WHERE id=?').get(message.thread_id)!.session_id),
      );
    return message;
  });
  register(app, 'getThread', ({ params }) => threadDetail(works.get(params.id), params.thread_id));
  register(app, 'patchThread', ({ params, body }) => patchThread(works.get(params.id), params.thread_id, body));
  register(app, 'createAgent', ({ params, body }) => createAgent(works.get(params.id), body));
  register(app, 'patchAgent', ({ params, body }) => patchAgent(works.get(params.id), params.agent_id, body));
  register(app, 'getAgentModels', ({ params }) => {
    const h = works.get(params.id);
    if (!runner) fail(503, '伺服器沒啟用 agent');
    return runner.models(h, params.agent_id);
  });
  register(app, 'getAgentCommands', ({ params, query }) => {
    const h = works.get(params.id);
    if (!runner) fail(503, '伺服器沒啟用 agent');
    return runner.commands(h, params.agent_id, query?.refresh !== undefined, query?.session_id);
  });
  register(app, 'handoffSummary', ({ params, body }) => handoffSummary(works.get(params.id), params.session_id, body));
  register(app, 'transferSession', ({ params, body }) => {
    const h = works.get(params.id);
    const result = transferSession(h, params.session_id, body);
    if (result.message.status === 'queued') runner?.wake(h, result.session.id);
    return result;
  });
  register(app, 'sessionInfo', ({ params }) => {
    const h = works.get(params.id);
    const session = getSession(h, params.session_id);
    const agent = getAgent(h, session.agent_id);
    if (agent.kind === 'external') fail(409, '外部 agent 沒有內建對話資訊');
    const id = session.native_session_id;
    if (!id) fail(409, '這段對話還沒開始，送出一則留言後才會有 Session ID');
    if (/[\0\r\n]/.test(id)) fail(409, 'Session ID 含有無法用於終端指令的字元');
    const cwd = sessionDirectory(h, session.id);
    const resume = { 'claude-code': 'claude --resume', pi: 'pi --session', codex: 'codex resume', agy: 'agy --resume' };
    const arg = /^[\w./:-]+$/.test(id) ? id : quoteTerminalArg(id);
    const text = `作品：${h.work.title}（${AGENT_INFO[agent.kind].name}）\nSession ID：${id}\n工作目錄：${cwd}\n終端續聊：${resume[agent.kind]} ${arg}`;
    return { text, native_session_id: id, cwd };
  });
  register(app, 'patchSessionModel', ({ params, body }) =>
    patchSessionModel(works.get(params.id), params.session_id, body),
  );
  register(app, 'createSession', ({ params, body }) => createSession(works.get(params.id), params.agent_id, body));
  register(app, 'agentReply', ({ params, body }) => {
    if (body.author !== undefined && !externalAuthor.safeParse(body.author).success) fail(400, '系統署名不可使用');
    const h = works.get(params.id);
    return agentReply(h, replyActor(h, params.thread_id, body.author), params.thread_id, body.text);
  });
}
