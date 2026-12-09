import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, vi } from 'vitest';
import { API_PORT, BRIDGE_PATH, HOST, HTML_PORT, pageUrl, sandboxOrigin, type ResponseOf } from '@sakkan/shared';
import { setupServer } from '../src/http/app.js';
import { newKeys } from '../src/http/security.js';
import { startup } from '../src/startup.js';
import { programRoot } from '../src/works/paths.js';
import { test } from './fixture.js';
import { conversation } from './discussion-fixture.js';
import { connect } from './mcp-fixture.js';

const execFileAsync = promisify(execFile);
const host = `${HOST}:${API_PORT}`;

let closeStarted: (() => Promise<void>) | undefined;
afterEach(async () => {
  try {
    await closeStarted?.();
  } finally {
    closeStarted = undefined;
    vi.restoreAllMocks();
  }
});

test('unauthenticated GET / returns dark HTML guidance for browsers while preserving JSON 401 for API and non-HTML requests', async ({
  f,
}) => {
  const htmlRes = await f.app.inject({
    method: 'GET',
    url: '/',
    headers: { host, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
  });
  expect(htmlRes.statusCode).toBe(401);
  expect(htmlRes.headers['content-type']).toMatch(/^text\/html\b/i);
  expect(htmlRes.headers['cache-control']).toBe('no-store');
  expect(htmlRes.body).toContain('<!doctype html>');
  expect(htmlRes.body).toContain('sakkan.cmd');
  expect(htmlRes.body).toContain('./sakkan --open');
  expect(htmlRes.body).toContain('一次性登入網址');

  const rawRoot = await f.app.inject({ method: 'GET', url: '/', headers: { host } });
  expect(rawRoot.statusCode).toBe(401);
  expect(rawRoot.headers['content-type']).toMatch(/^application\/json\b/i);
  expect(rawRoot.json()).toEqual({ reason: '請使用啟動時提供的一次性登入網址' });

  for (const url of ['/api/health', '/api/folders']) {
    const apiHtmlAccept = await f.app.inject({
      method: 'GET',
      url,
      headers: { host, accept: 'text/html' },
    });
    expect(apiHtmlAccept.statusCode).toBe(401);
    expect(apiHtmlAccept.headers['content-type']).toMatch(/^application\/json\b/i);
    expect(apiHtmlAccept.json()).toEqual({ reason: '請使用啟動時提供的一次性登入網址' });
  }

  const setup = await setupServer(
    { source: 'setup', agentDir: '', worksDir: '', configPath: join(f.dir, 'setup.json') },
    newKeys(),
    {},
    false,
    API_PORT,
  );
  try {
    const setupHtml = await setup.app.inject({
      method: 'GET',
      url: '/',
      headers: { host, accept: 'text/html' },
    });
    expect(setupHtml.statusCode).toBe(401);
    expect(setupHtml.headers['content-type']).toMatch(/^text\/html\b/i);
    expect(setupHtml.body).toContain('sakkan.cmd');
  } finally {
    await setup.app.close();
  }
});

test('MCP tool schemas clearly document add_note marks points, reply message_ids, stack_canvas_images blend modes, and edit_psd merge targets', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const { client, call } = await connect(f, id, agent.id);
  const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));

  const addNote = tools.get('add_note')!;
  const marksSchema = (addNote.inputSchema.properties as Record<string, Record<string, unknown>>).marks;
  const marksJson = JSON.stringify(marksSchema);
  expect(marksSchema.description).toContain('pen=');
  expect(marksSchema.description).toContain('ellipse=');
  expect(marksSchema.description).toContain('arrow=');
  expect(marksSchema.description).toContain('text=');
  expect(marksJson).toContain('bounding-box');
  expect(marksJson).toContain('arrowhead');
  expect(marksJson).toContain('top-left anchor');

  const reply = tools.get('reply')!;
  expect(reply.description).toContain('Optionally pass claimed message_ids');
  const messageIdsSchema = (reply.inputSchema.properties as Record<string, Record<string, unknown>>).message_ids;
  expect(String(messageIdsSchema.description)).toContain('Optional');

  const stack = tools.get('stack_canvas_images')!;
  const stackProps = stack.inputSchema.properties as Record<string, Record<string, unknown>>;
  const overrideProps = (stackProps.overrides.additionalProperties as Record<string, unknown>).properties as Record<
    string,
    Record<string, unknown>
  >;
  expect(overrideProps.blend_mode.enum).toEqual(
    expect.arrayContaining(['normal', 'multiply', 'color dodge', 'luminosity']),
  );
  expect(overrideProps.group_blend_mode.enum).toEqual(
    expect.arrayContaining(['pass through', 'normal', 'multiply', 'color dodge']),
  );
  // Invalid blend_mode in MCP stack_canvas_images overrides is rejected by schema.
  const badStack = await call(
    'stack_canvas_images',
    {
      item_ids: ['01ARZ3NDEKTSV4RRFFQ69G5FAV', '01ARZ3NDEKTSV4RRFFQ69G5FAW'],
      overrides: { '01ARZ3NDEKTSV4RRFFQ69G5FAV': { blend_mode: 'invalid-mode' } },
    },
    true,
  );
  expect(badStack.isError).toBe(true);

  const editPsd = tools.get('edit_psd')!;
  const actionSchema = (editPsd.inputSchema.properties as Record<string, Record<string, unknown>>).action;
  const variants = (actionSchema.oneOf ?? actionSchema.anyOf) as Record<string, unknown>[];
  const mergeVariant = variants.find((v) => {
    const props = v.properties as Record<string, Record<string, unknown>> | undefined;
    return props?.op?.const === 'merge';
  });
  expect(mergeVariant).toBeDefined();
  const mergeProps = mergeVariant!.properties as Record<string, Record<string, unknown>>;
  expect(String(mergeProps.mode.description)).toContain('merge-selected');
  expect(String(mergeProps.layer_id.description)).toContain('merge-up');
  expect(String(mergeProps.layer_ids.description)).toContain('merge-selected');
});

test('startup exposes dynamic html_port via /api/folders, aligns sandbox CSP/bridge with custom apiPort, and blocks custom sandbox origin on API', async ({
  f,
}) => {
  const agentDir = join(f.dir, 'env-agent');
  await mkdir(agentDir, { recursive: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  let loginUrl = '';
  const started = await startup(['--env', agentDir, '--open'], {
    apiPort: 0,
    htmlPort: 0,
    adapters: false,
    openBrowser: async (url) => {
      loginUrl = url;
    },
  });
  expect(started.code).toBe(0);
  closeStarted = started.close;

  const apiOrigin = new URL(loginUrl).origin;
  const apiPort = Number(new URL(loginUrl).port);
  expect(apiPort).toBeGreaterThan(0);
  expect(apiPort).not.toBe(API_PORT);

  const loginRes = await fetch(loginUrl, { redirect: 'manual' });
  expect(loginRes.status).toBe(302);
  const cookie = loginRes.headers.getSetCookie()[0].split(';')[0];

  const foldersRes = await fetch(`${apiOrigin}/api/folders`, { headers: { cookie } });
  expect(foldersRes.status).toBe(200);
  const folders = (await foldersRes.json()) as ResponseOf<'getFolders'>;
  expect(folders.html_port).toBeTypeOf('number');
  expect(folders.html_port).toBeGreaterThan(0);
  expect(folders.html_port).not.toBe(HTML_PORT);

  const customSandbox = sandboxOrigin(HOST, folders.html_port);
  const bridgeRes = await fetch(`${customSandbox}${BRIDGE_PATH}`);
  expect(bridgeRes.status).toBe(200);
  expect(bridgeRes.headers.get('content-security-policy')).toContain(
    `frame-ancestors http://${HOST}:${apiPort} http://localhost:${apiPort}`,
  );
  const bridgeJs = await bridgeRes.text();
  expect(bridgeJs).toContain(`http://${HOST}:${apiPort}`);
  expect(bridgeJs).toContain(`http://localhost:${apiPort}`);

  // Create a work and verify an HTML page serves on the dynamic sandbox port with matching CSP.
  const workRes = await fetch(`${apiOrigin}/api/works`, {
    method: 'POST',
    headers: { cookie, origin: apiOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'dynamic-port' }),
  });
  expect(workRes.status).toBe(200);
  const work = (await workRes.json()) as { id: string };
  const form = new FormData();
  form.set('kind', 'file');
  form.set('bytes', new Blob(['<!doctype html><p>hi</p>'], { type: 'text/html' }), 'card.html');
  const uploadRes = await fetch(`${apiOrigin}/api/works/${work.id}/upload`, {
    method: 'POST',
    headers: { cookie, origin: apiOrigin },
    body: form,
  });
  expect(uploadRes.status).toBe(200);
  const uploaded = (await uploadRes.json()) as { version: { id: string } };
  const pageRes = await fetch(pageUrl(customSandbox, work.id, uploaded.version.id));
  expect(pageRes.status).toBe(200);
  expect(pageRes.headers.get('content-security-policy')).toContain(`http://${HOST}:${apiPort}`);

  // API server must reject requests whose Origin is the custom sandbox origin.
  for (const hostName of [HOST, 'localhost']) {
    const blocked = await fetch(`${apiOrigin}/api/health`, {
      headers: { cookie, origin: sandboxOrigin(hostName, folders.html_port) },
    });
    expect(blocked.status).toBe(403);
  }
});

test('launcher scripts keep proper line endings and sakkan.cmd fails cleanly without hanging under cmd /c when dist is missing', async () => {
  const shRaw = await readFile(join(programRoot, 'sakkan'), 'utf8');
  const cmdRaw = await readFile(join(programRoot, 'sakkan.cmd'), 'utf8');
  expect(shRaw).not.toContain('\r');
  expect(cmdRaw).toContain('\r\n');
  expect(shRaw).toContain('pnpm install && pnpm build');
  expect(shRaw).toContain('Node.js 22');

  if (process.platform === 'win32') {
    const dir = await mkdtemp(join(tmpdir(), 'sakkan-launcher-'));
    try {
      const cmdCopy = join(dir, 'sakkan.cmd');
      await copyFile(join(programRoot, 'sakkan.cmd'), cmdCopy);
      let code: number | undefined;
      let stderr = '';
      try {
        await execFileAsync('cmd.exe', ['/c', cmdCopy], { timeout: 5000, encoding: 'utf8' });
        code = 0;
      } catch (error) {
        const err = error as { code?: number; stderr?: string };
        code = err.code;
        stderr = err.stderr ?? '';
      }
      expect(code).toBe(1);
      expect(stderr).toContain('pnpm install && pnpm build');

      // With a built entry present, cmd /c sakkan.cmd must NOT auto-inject --open.
      await mkdir(join(dir, 'app', 'server', 'dist'), { recursive: true });
      await writeFile(
        join(dir, 'app', 'server', 'dist', 'index.js'),
        'console.log(JSON.stringify(process.argv.slice(2)));\n',
      );
      const run = await execFileAsync('cmd.exe', ['/c', cmdCopy], { timeout: 5000, encoding: 'utf8' });
      expect(JSON.parse(run.stdout.trim())).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
