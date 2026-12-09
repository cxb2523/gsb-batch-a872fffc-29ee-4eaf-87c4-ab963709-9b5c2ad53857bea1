import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import cookie from '@fastify/cookie';
import { sandboxOrigin, HOST, API_PORT, HTML_PORT, type rest, type Endpoint } from '@sakkan/shared';
import { directPath, fail } from '../works/paths.js';
import { canvasOrigins, loopbackHosts } from './origins.js';
import type { DebugLog } from '../debug-log.js';
import { environmentProof, environmentProofEndpoint } from '../agents/hook-client.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: (typeof rest)[Endpoint]['auth'] | 'launcher' | 'mcp' | 'mcp-workspace';
  }
}

const cookieName = 'sakkan';
const tokenFile = 'token';
const browserFile = 'browser-secret';
const launcherFile = 'launcher-secret';
export const loginTicketEndpoint = '/api/login-ticket';
const loginRequiredHtml = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sakkan</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1222;color:#e9eaee;font:15px/1.7 system-ui,-apple-system,"Noto Sans TC",sans-serif}
main{max-width:520px;padding:28px 32px;text-align:center}
h1{margin:0 0 8px;font-size:18px;font-weight:600;color:#f1f2f5}
p{margin:0;color:#a3a6ae}
code{padding:1px 6px;border-radius:6px;background:rgba(255,255,255,.08);color:#e9eaee;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
</style>
</head>
<body>
<main>
<h1>請透過一次性登入網址開啟 Sakkan</h1>
<p>請雙擊 <code>sakkan.cmd</code>、執行 <code>./sakkan --open</code>，或貼上終端機顯示的一次性登入網址。</p>
</main>
</body>
</html>`;
const match = (a: string, b: string) =>
  a.length === b.length && /^[a-f0-9]+$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function readCredential(path: string) {
  const token = readFileSync(path, 'utf8');
  if (!/^[0-9a-f]{32}$/.test(token))
    throw new Error(`本機驗證檔 ${basename(path)} 格式錯誤。請關閉 Sakkan，先備份該檔，再移走原檔並重開以重設。`);
  return token;
}

export function readAgentToken(platform: string) {
  try {
    return readCredential(directPath(platform, tokenFile));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function readLauncherSecret(platform: string) {
  try {
    return readCredential(directPath(platform, launcherFile));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export const mcpAgentToken = (masterToken: string, workId: string, agentId: string) =>
  createHmac('sha256', masterToken).update(`sakkan:mcp-agent:v1:${workId}:${agentId}`).digest('hex');

export const workspaceMcpToken = (masterToken: string) =>
  createHmac('sha256', masterToken).update('sakkan:mcp-workspace:v1').digest('hex');

function credential(platform: string, name: string, initial?: string) {
  const path = directPath(platform, name);
  try {
    return readCredential(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Publish a closed, complete file without replacing a credential won by another starter.
  const tmp = directPath(platform, `.${name}.${randomBytes(16).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, initial ?? randomBytes(16).toString('hex'));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(tmp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    return readCredential(directPath(platform, name));
  } finally {
    unlinkSync(tmp);
  }
}
export const newKeys = () => ({
  token: randomBytes(16).toString('hex'),
  browser: randomBytes(16).toString('hex'),
  launcher: randomBytes(16).toString('hex'),
});
export type Keys = ReturnType<typeof newKeys>;
export function loadKeys(platform: string, initial?: Keys): Keys {
  const token = credential(platform, tokenFile, initial?.token);
  const browser = credential(platform, browserFile, initial?.browser);
  if (match(token, browser))
    throw Error('本機驗證檔不能共用。請關閉 Sakkan，先備份 browser-secret，再移走該檔並重開以重設。');
  const launcher = credential(platform, launcherFile, initial?.launcher);
  if (match(token, launcher) || match(browser, launcher))
    throw Error('本機驗證檔不能共用。請關閉 Sakkan，先備份 launcher-secret，再移走該檔並重開以重設。');
  return { token, browser, launcher };
}
export function setBrowserCookie(reply: FastifyReply, browser: string) {
  return reply.setCookie(cookieName, browser, { httpOnly: true, sameSite: 'strict', path: '/' });
}
export async function secure(
  app: FastifyInstance,
  platform: string | Keys,
  dev: boolean,
  log?: DebugLog,
  {
    setup = false,
    transition,
    port = API_PORT,
    htmlPort,
  }: { setup?: boolean; transition?: string; port?: number; htmlPort?: number | (() => number | undefined) } = {},
) {
  const { token, browser, launcher } = typeof platform === 'string' ? loadKeys(platform) : platform;
  const workspaceToken = workspaceMcpToken(token);
  const transitionDeadline = Date.now() + 120_000;
  log?.protect(token, browser, launcher, workspaceToken, transition ?? '');
  let ticket = '';
  const issueTicket = () => {
    ticket = randomBytes(16).toString('hex');
    log?.protect(ticket);
    return `/login?code=${ticket}`;
  };
  const loginPath = issueTicket();
  await app.register(cookie);
  app.addHook('onRequest', async (req, reply) => {
    const bound = app.server.address();
    // Port 0 is an explicit request for an ephemeral listener. Inject-only servers retain the production allowlist.
    const apiPort = port || (bound && typeof bound !== 'string' ? bound.port : API_PORT);
    const sandboxPort = (typeof htmlPort === 'function' ? htmlPort() : htmlPort) || HTML_PORT;
    if (!loopbackHosts(apiPort).includes(req.headers.host ?? '')) fail(403, '不允許此 Host');
    if ([sandboxOrigin(HOST, sandboxPort), sandboxOrigin('localhost', sandboxPort)].includes(req.headers.origin ?? ''))
      fail(403, '不允許此 Origin');
    const path = req.url.split('?')[0];
    if (
      (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) || path.endsWith('/events')) &&
      req.headers.origin !== undefined &&
      !canvasOrigins(dev, apiPort).includes(req.headers.origin)
    )
      fail(403, '不允許此 Origin');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Content-Security-Policy', "frame-ancestors 'none'");
    if (setup && /^\/(api|mcp)(?:\/|$)/.test(path) && !setupRoutes.has(`${req.method} ${path}`))
      return reply.header('x-sakkan-mode', 'setup').code(503).send({ reason: '尚未設定資料夾' });
    const auth = req.routeOptions.config.auth;
    if (auth === 'launcher') {
      const credential = /^Bearer ([a-f0-9]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!match(launcher, credential ?? '')) fail(401, '需要有效的啟動器驗證');
    } else if (auth === 'mcp-workspace') {
      const credential = /^Bearer ([a-f0-9]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!match(workspaceToken, credential ?? '')) fail(401, '需要有效的 MCP 驗證');
    } else if (auth === 'mcp') {
      const params = req.params as { work_id?: unknown; agent_id?: unknown } | undefined;
      const workId = params?.work_id;
      const agentId = params?.agent_id;
      const credential = /^Bearer ([a-f0-9]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (
        typeof workId !== 'string' ||
        !workId ||
        workId.includes(':') ||
        typeof agentId !== 'string' ||
        !agentId ||
        agentId.includes(':')
      )
        fail(401, '需要有效的 MCP 驗證');
      const expected = mcpAgentToken(token, workId, agentId);
      if (!match(expected, credential ?? '')) fail(401, '需要有效的 MCP 驗證');
      log?.protect(expected);
    } else if (auth === 'bearer' || path.startsWith('/api/agent/')) {
      const credential = /^Bearer ([a-f0-9]+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!match(token, credential ?? '')) fail(401, '需要有效的 agent 驗證');
    } else if (
      path !== '/login' &&
      !(req.method === 'POST' && path === environmentProofEndpoint) &&
      !match(browser, req.cookies[cookieName] ?? '')
    ) {
      if (!transition || Date.now() > transitionDeadline || !match(transition, req.cookies['sakkan-change'] ?? '')) {
        if (req.method === 'GET' && path === '/' && /\btext\/html\b/i.test(req.headers.accept ?? ''))
          return reply
            .code(401)
            .header('Cache-Control', 'no-store')
            .type('text/html; charset=utf-8')
            .send(loginRequiredHtml);
        fail(401, '請使用啟動時提供的一次性登入網址');
      }
      setBrowserCookie(reply, browser).clearCookie('sakkan-change', { path: '/' });
      transition = undefined;
    }
  });
  app.post(environmentProofEndpoint, { bodyLimit: 256 }, (req, reply) => {
    const body = req.body as { nonce?: unknown; scope?: unknown } | null;
    const nonce = body?.nonce;
    const scope = body?.scope === undefined ? 'agent' : body.scope;
    if (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce) || (scope !== 'agent' && scope !== 'launcher'))
      fail(400, '環境驗證碼格式錯誤');
    const secret = scope === 'launcher' ? launcher : token;
    return reply.header('Cache-Control', 'no-store').send({ proof: environmentProof(secret, nonce, scope) });
  });
  app.post(loginTicketEndpoint, { config: { auth: 'launcher' } }, (_req, reply) =>
    reply.header('Cache-Control', 'no-store').send({ path: issueTicket() }),
  );
  app.get('/login', { exposeHeadRoute: false }, (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    if (match(browser, req.cookies[cookieName] ?? '')) return reply.redirect('/');
    const code = (req.query as { code?: unknown }).code;
    if (!ticket || typeof code !== 'string' || !match(ticket, code)) fail(403, '登入網址已失效');
    ticket = '';
    return setBrowserCookie(reply, browser).redirect('/');
  });
  return { loginPath, agentToken: token, browser, launcher };
}
const setupRoutes = new Set([
  'GET /api/folders',
  'POST /api/folders/check',
  'POST /api/folders/pick',
  'POST /api/setup',
]);
