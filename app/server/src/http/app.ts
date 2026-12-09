import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import { DEV_PORT } from '@sakkan/shared';
import { Catalog } from '../works/catalog.js';
import type { FolderSelection, environment } from '../works/environment.js';
import { folderRoutes, type FolderControl } from './folders.js';
import { programRoot } from '../works/paths.js';
import { Thumbnails } from '../blobs/store.js';
import { maxBytes } from '../blobs/download.js';
import { mcpRoute } from '../mcp/route.js';
import { routes } from './routes.js';
import { discussionRoutes } from './discussion-routes.js';
import { AgentRunner } from '../agents/runner.js';
import { adapters } from '../agents/registry.js';
import { terminalRoutes } from './terminal-routes.js';
import { secure, type Keys } from './security.js';
import { cancelOrphanPermissions } from '../db/permissions-ask.js';
import { DebugLog, debugLog } from '../debug-log.js';
import { debugHttp } from './debug-http.js';
import { register } from './register.js';

export async function webRoutes(app: FastifyInstance, dev?: boolean) {
  if (dev) app.get('/', (req, reply) => reply.redirect(`http://${req.headers.host!.split(':')[0]}:${DEV_PORT}/`));
  else await app.register(fastifyStatic, { root: join(programRoot, 'app', 'web', 'dist') });
}
export async function setupServer(
  selection: FolderSelection,
  keys: Keys,
  folders: FolderControl,
  dev: boolean,
  port: number,
  log?: DebugLog,
) {
  const app = Fastify({ forceCloseConnections: true });
  if (log) debugHttp(app, log);
  const { loginPath } = await secure(app, keys, dev, log, { setup: true, port });
  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ reason: error.statusCode ? error.message : '無法完成資料夾設定' }),
  );
  folderRoutes(app, selection, folders);
  await webRoutes(app, dev);
  return { app, loginPath };
}
export async function createServer(
  env: ReturnType<typeof environment>,
  options: {
    folders?: FolderControl;
    keys?: Keys;
    transition?: string;
    port?: number;
    htmlPort?: number | (() => number | undefined);
    dev?: boolean;
    debug?: boolean | DebugLog;
    adapters?: typeof adapters | false;
    reveal?: (dir: string) => Promise<void>;
  } = {},
) {
  const app = Fastify({ bodyLimit: maxBytes, forceCloseConnections: true });
  const log = options.debug === true ? new DebugLog(env.platform) : options.debug || undefined;
  const works = new Catalog(env),
    thumbs = new Thumbnails(env.thumbs);
  try {
    if (log) debugHttp(app, log);
    app.setErrorHandler((error: Error & { statusCode?: number; publicBody?: unknown }, _req, reply) => {
      const code = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
      reply
        .code(code)
        .type('application/json')
        .send(error.publicBody ?? { reason: code === 500 ? '伺服器處理失敗' : error.message });
    });
    const htmlPort =
      options.htmlPort === undefined
        ? undefined
        : typeof options.htmlPort === 'function'
          ? options.htmlPort
          : () => options.htmlPort as number;
    const { loginPath, agentToken } = await secure(app, options.keys ?? env.platform, !!options.dev, log, {
      transition: options.transition,
      port: options.port,
      htmlPort,
    });
    folderRoutes(app, env, { ...options.folders, ...(htmlPort && { htmlPort }) });
    await app.register(multipart, { limits: { fileSize: maxBytes, files: 1, fields: 2, parts: 3 } });
    app.addContentTypeParser(
      /^(?:image\/[\w.+-]+|application\/octet-stream)(?:;|$)/i,
      { parseAs: 'buffer' },
      (_req, bytes, done) => done(null, bytes),
    );
    routes(app, works, thumbs, options.reveal, !!log);
    if (log) {
      register(app, 'postDebugLog', ({ body }) => {
        if (body.source === 'input') log.emit('網頁操作', body.message, true);
        else debugLog('網頁錯誤', `${body.source} ${body.message}`);
        return { ok: true };
      });
    }
    const runner =
      options.adapters === false ? undefined : new AgentRunner(works, options.adapters ?? adapters, agentToken);
    discussionRoutes(app, works, agentToken, runner);
    if (runner) terminalRoutes(app, works, runner);
    mcpRoute(app, works, thumbs);
    await webRoutes(app, options.dev);
    app.addHook('onClose', async () => {
      try {
        await runner?.close();
      } finally {
        try {
          await thumbs.drain();
          works.close();
        } finally {
          if (options.debug === true) log?.close();
        }
      }
    });
    return {
      app,
      loginPath,
      works,
      thumbs,
      recoverOrphanPermissions() {
        for (const h of works.workHandles()) cancelOrphanPermissions(h);
      },
      recoverQueued: () => (log ? log.run(() => runner?.recover()) : runner?.recover()),
    };
  } catch (error) {
    works.close();
    if (options.debug === true) log?.close();
    throw error;
  }
}
