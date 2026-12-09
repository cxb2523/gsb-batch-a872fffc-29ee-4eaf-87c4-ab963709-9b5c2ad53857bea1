import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { rest, type Endpoint } from '@sakkan/shared';
import { fail } from '../works/paths.js';

type Input<K extends Endpoint> = ReturnType<(typeof rest)[K]['request']['parse']>;
export function register<K extends Endpoint>(
  app: FastifyInstance,
  name: K,
  handler: (input: Input<K>, reply: FastifyReply) => unknown,
  prepare?: (request: FastifyRequest) => Promise<unknown>,
) {
  const contract = rest[name];
  app.route({
    method: contract.method,
    url: contract.path,
    ...((name === 'events' || name === 'globalEvents') && { exposeHeadRoute: false }),
    config: { auth: contract.auth },
    handler: async (req, reply) => {
      const fields: Record<string, unknown> = {};
      if (Object.keys(req.params as object).length) fields.params = req.params;
      if (Object.keys(req.query as object).length) fields.query = req.query;
      if (prepare) fields.body = await prepare(req);
      else if (req.body !== undefined) fields.body = req.body;
      if (name === 'events' && req.headers['last-event-id'] !== undefined)
        fields.headers = { 'last-event-id': req.headers['last-event-id'] };
      if (name === 'getBlob' && req.headers.range !== undefined) fields.headers = { range: req.headers.range };
      const invalid = '請求欄位或格式無效';
      const input = contract.request.safeParse(fields, { error: () => invalid });
      if (!input.success) fail(400, name === 'patchSettings' ? (input.error.issues[0]?.message ?? invalid) : invalid);
      const value = await handler(input.data as Input<K>, reply);
      if (reply.sent) return;
      return req.method === 'HEAD' ? value : contract.response.parse(value);
    },
  });
}
