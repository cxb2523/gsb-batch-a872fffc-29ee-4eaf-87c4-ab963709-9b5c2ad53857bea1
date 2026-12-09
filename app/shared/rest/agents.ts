import { z } from 'zod';
import { BUILTIN_AGENT_KINDS } from '../constants.js';
import { commandCatalogSchema } from '../schemas/commands.js';
import {
  handoffOptionsSchema,
  handoffPreviewSchema,
  transferSessionBodySchema,
  transferSessionResultSchema,
} from '../schemas/handoff.js';
import { modelCatalogSchema, modelChoiceSchema } from '../schemas/models.js';
import { agentSchema, sessionSchema } from '../schemas/work.js';
import { emptyRequest, endpoint, idRequest } from './base.js';

const agentsPath = '/api/works/:id/agents';
const agentPath = `${agentsPath}/:agent_id` as const;
const sessionPath = '/api/works/:id/sessions/:session_id';
const sessionRequest = idRequest.extend({
  params: idRequest.shape.params.extend({ session_id: sessionSchema.shape.id }),
});
const agentRequest = idRequest.extend({ params: idRequest.shape.params.extend({ agent_id: agentSchema.shape.id }) });
const builtin = z.enum(BUILTIN_AGENT_KINDS);
const createBody = agentSchema.pick({ name: true }).extend({ kind: builtin });
const patchBody = agentSchema
  .pick({ name: true, permission: true })
  .partial()
  .refine((body) => body.name !== undefined || body.permission !== undefined, 'Provide a name or permission');

const hookBody = z.strictObject({
  work: idRequest.shape.params.shape.id,
  agent: agentSchema.shape.id,
  session: z.string().min(1),
});
const piBody = hookBody.extend({ file: z.string().min(1).nullable() });
export const agentEndpoints = {
  claudeStop: endpoint(
    'POST',
    '/api/agent/hooks/claude-stop',
    emptyRequest.extend({
      body: hookBody.extend({ transcript_path: z.string().min(1), stop_hook_active: z.boolean() }),
    }),
    z.union([z.strictObject({ decision: z.literal('block'), reason: z.string() }), emptyRequest]),
    'bearer',
  ),
  piHeartbeat: endpoint(
    'POST',
    '/api/agent/hooks/pi-heartbeat',
    emptyRequest.extend({ body: piBody }),
    emptyRequest,
    'bearer',
  ),
  piSettled: endpoint(
    'POST',
    '/api/agent/hooks/pi-settled',
    emptyRequest.extend({
      body: piBody.extend({
        cursor: z.string().min(1),
        text: z.string(),
        // Without a receipt this is only a request for input; it cannot finish a batch.
        delivery: z
          .strictObject({
            batch_id: z.string().min(1),
            status: z.enum(['accepted', 'completed', 'aborted']),
          })
          .optional(),
      }),
    }),
    z.strictObject({
      input: z
        .strictObject({
          batch_id: z.string().min(1),
          text: z.string(),
          images: z.array(z.strictObject({ mime: z.string(), base64: z.string() })),
        })
        .optional(),
    }),
    'bearer',
  ),
  handoff: endpoint('POST', `${sessionPath}/handoff`, sessionRequest, z.strictObject({ command: z.string().min(1) })),
  handoffSummary: endpoint(
    'POST',
    `${sessionPath}/handoff-summary`,
    sessionRequest.extend({ body: handoffOptionsSchema.prefault({}) }),
    handoffPreviewSchema,
  ),
  transferSession: endpoint(
    'POST',
    `${sessionPath}/transfer`,
    sessionRequest.extend({ body: transferSessionBodySchema }),
    transferSessionResultSchema,
  ),
  installedAgents: endpoint('GET', '/api/agents/installed', emptyRequest, z.array(builtin)),
  externalPrompt: endpoint(
    'POST',
    `${agentsPath}/external-prompt`,
    idRequest,
    z.strictObject({ agent: agentSchema, prompt: z.string().min(1) }),
  ),
  workspaceMcpPrompt: endpoint(
    'POST',
    '/api/mcp/active-prompt',
    emptyRequest,
    z.strictObject({ url: z.string().min(1), token: z.string().min(1), prompt: z.string().min(1) }),
  ),
  createAgent: endpoint('POST', agentsPath, idRequest.extend({ body: createBody }), agentSchema),
  patchAgent: endpoint('PATCH', agentPath, agentRequest.extend({ body: patchBody }), agentSchema),
  getAgentModels: endpoint('GET', `${agentPath}/models`, agentRequest, modelCatalogSchema),
  getAgentCommands: endpoint(
    'GET',
    `${agentPath}/commands`,
    agentRequest.extend({
      query: z
        .strictObject({ refresh: z.enum(['1', 'true']).optional(), session_id: sessionSchema.shape.id.optional() })
        .optional(),
    }),
    commandCatalogSchema,
  ),
  sessionInfo: endpoint(
    'GET',
    `${sessionPath}/info`,
    sessionRequest,
    z.strictObject({ text: z.string().min(1), native_session_id: z.string().min(1), cwd: z.string().min(1) }),
  ),
  patchSessionModel: endpoint(
    'PATCH',
    `${sessionPath}/model`,
    sessionRequest.extend({ body: modelChoiceSchema }),
    sessionSchema,
  ),
  createSession: endpoint(
    'POST',
    `${agentPath}/sessions`,
    agentRequest.extend({ body: modelChoiceSchema.partial().optional() }),
    sessionSchema,
  ),
};
