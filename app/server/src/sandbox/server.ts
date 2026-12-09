import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { BRIDGE_PATH, HOST, HTML_PORT } from '@sakkan/shared';
import { canvasOrigins, loopbackHosts } from '../http/origins.js';
import { fail } from '../works/paths.js';
import type { Catalog } from '../works/catalog.js';
import { bridgeScript } from './bridge.js';
import { openPageFile, pageFile, pageHtml } from './files.js';
import { contentPolicy, markdownContentPolicy } from './policy.js';
import type { DebugLog } from '../debug-log.js';
import { debugHttp } from '../http/debug-http.js';

// Use the same MIME database and charset rules as @fastify/static without reopening the file by name.
const { mime, isUtf8MimeType } = createRequire(createRequire(import.meta.url).resolve('@fastify/static'))(
  '@fastify/send',
) as {
  mime: { getType(path: string): string | null };
  isUtf8MimeType(type: string): boolean;
};

export function createSandbox(
  works: Catalog,
  {
    dev = false,
    port = HTML_PORT,
    apiPort,
    log,
  }: { dev?: boolean; port?: number; apiPort?: number | (() => number); log?: DebugLog } = {},
) {
  const app = Fastify({ forceCloseConnections: true });
  if (log) debugHttp(app, log);
  const fixedOrigins = typeof apiPort === 'function' ? undefined : canvasOrigins(dev, apiPort);
  const resolveOrigins = () => fixedOrigins ?? canvasOrigins(dev, (apiPort as () => number)());
  const fixedPolicy = fixedOrigins && contentPolicy(fixedOrigins);
  const fixedMarkdownPolicy = fixedOrigins && markdownContentPolicy(fixedOrigins);
  const fixedBridge = fixedOrigins && bridgeScript(fixedOrigins);
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', fixedPolicy ?? contentPolicy(resolveOrigins()));
    reply.header('X-Content-Type-Options', 'nosniff');
    const bound = app.server.address();
    const hosts = loopbackHosts(bound && typeof bound === 'object' ? bound.port : port);
    if (!hosts.includes(req.headers.host ?? '')) fail(403, '不允許此 Host');
  });
  app.get(BRIDGE_PATH, (_req, reply) =>
    reply
      .header('Cache-Control', 'no-cache')
      .type('application/javascript; charset=utf-8')
      .send(fixedBridge ?? bridgeScript(resolveOrigins())),
  );
  app.get<{ Params: { work_id: string; version_id: string; '*': string } }>(
    '/p/:work_id/:version_id/*',
    async (req, reply) => {
      const { work_id, version_id, '*': asset } = req.params;
      const entry = works.readKnown(work_id, (h) => pageFile(h, version_id, asset));
      if (entry.markdown) {
        reply.header(
          'Content-Security-Policy',
          !entry.domains.length && fixedMarkdownPolicy
            ? fixedMarkdownPolicy
            : markdownContentPolicy(resolveOrigins(), entry.domains),
        );
      } else if (entry.domains.length) {
        reply.header('Content-Security-Policy', contentPolicy(resolveOrigins(), entry.domains));
      }
      if (asset.split('/').some((part) => part.startsWith('.'))) fail(404, '找不到網頁檔案');
      const html = /\.html?$/i.test(entry.path);
      const { file, size } = await openPageFile(entry);
      let stream: Readable | undefined;
      try {
        if (html) {
          const { body, length } = await pageHtml(file, size);
          reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').header('Content-Length', length);
          if (body instanceof Readable) stream = body;
          if (req.method === 'HEAD') {
            stream?.destroy();
            await file.close();
            return reply.send(Readable.from([]));
          }
          if (!stream) await file.close();
          return reply.send(body);
        }
        const type = mime.getType(entry.path) ?? 'application/octet-stream';
        reply
          .type(isUtf8MimeType(type) ? `${type}; charset=utf-8` : type)
          .header('Cache-Control', 'max-age=31536000, immutable')
          .header('Content-Length', size);
        if (req.method === 'HEAD' || size === 0) {
          await file.close();
          return reply.send(req.method === 'HEAD' ? Readable.from([]) : Buffer.alloc(0));
        }
        stream = file.createReadStream({ end: size - 1 });
        return reply.send(stream);
      } catch (error) {
        stream?.destroy();
        await file.close();
        throw error;
      }
    },
  );
  return app;
}

export function listenSandbox(app: FastifyInstance, port = HTML_PORT) {
  return app.listen({ host: HOST, port });
}
