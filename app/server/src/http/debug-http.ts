import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { rest } from '@sakkan/shared';
import { debugError, debugLog, type DebugLog } from '../debug-log.js';

const quietGet = new Set<string>([rest.getThumb.path, rest.getBlob.path, rest.downloadItem.path, rest.getCover.path]);
const done = new WeakSet<FastifyRequest>();

export function debugResponse(reply: FastifyReply, error?: Error) {
  const req = reply.request;
  if (done.has(req)) return;
  done.add(req);
  const path = req.url.split('?', 1)[0];
  const code = reply.raw.statusCode;
  const event = `${req.method} ${path} ${code}`;
  if (code >= 500) {
    if (error) debugError(error, event);
    else debugLog('錯誤', event);
  }
  if (path !== '/login' && !path.startsWith('/api/') && !path.startsWith('/mcp/')) return;
  if (req.method === 'GET' && code >= 200 && code < 400 && quietGet.has(req.routeOptions.url ?? '')) return;
  debugLog('網頁', `${event} ${reply.elapsedTime.toFixed(1)}ms`);
}

export function debugHttp(app: FastifyInstance, log: DebugLog) {
  const errors = new WeakMap<FastifyRequest, Error>();
  app.addHook('onRequest', (_req, _reply, next) => log.run(next));
  app.addHook('onError', async (req, _reply, error) => {
    errors.set(req, error);
  });
  app.addHook('onResponse', async (req, reply) => log.run(() => debugResponse(reply, errors.get(req))));
}
