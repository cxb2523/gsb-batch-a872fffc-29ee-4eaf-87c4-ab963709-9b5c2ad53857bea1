import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Route } from 'playwright-core';
import { expect, vi } from 'vitest';
import { API_PORT, HOST, HTML_PORT, cspDomainsSchema, pageUrl } from '@sakkan/shared';
import { stageMarkdown } from '../src/blobs/markdown.js';
import { stagePage } from '../src/blobs/pages.js';
import { filePath, fileRecord } from '../src/blobs/store.js';
import { placeItem } from '../src/db/canvas.js';
import { importMedia } from '../src/mcp/media-input.js';
import { createSandbox } from '../src/sandbox/server.js';
import { snapshotBrowser } from '../src/snapshots/chrome.js';
import { test } from './fixture.js';
import { png } from './discussion-fixture.js';
import { placePage } from './page-fixture.js';

const sandboxHost = `${HOST}:${HTML_PORT}`;

test('cspDomainsSchema and stageMarkdown reject localhost, local/internal, private IPv4 and IPv6 literals', async ({
  f,
}) => {
  const blocked = [
    'https://localhost',
    'https://localhost:8800',
    'https://api.localhost',
    'https://*.localhost',
    'https://printer.local',
    'https://*.local',
    'https://metadata.google.internal',
    'https://intranet',
    'https://127.0.0.1',
    'https://127.0.0.1:8800',
    'https://127.1',
    'https://2130706433',
    'https://0x7f000001',
    'https://0.0.0.0',
    'https://10.0.0.1',
    'https://172.16.0.1',
    'https://172.31.255.255',
    'https://192.168.1.1',
    'https://169.254.169.254',
    'https://100.64.0.1',
    'https://[::1]',
    'https://[fe80::1]',
    'https://[fc00::1]',
    'https://[::ffff:127.0.0.1]',
  ];
  for (const origin of blocked) {
    expect(cspDomainsSchema.safeParse([origin]).success, origin).toBe(false);
  }
  expect(cspDomainsSchema.safeParse(['https://cdn.example.org', 'https://*.example.net']).success).toBe(true);

  const mdPath = join(f.dir, 'note.md');
  const mdText = [
    ...blocked.map((origin, i) => `![b${i}](${origin}/img.png)`),
    '![ok](https://cdn.example.org/ok.png)',
  ].join('\n');
  await writeFile(mdPath, mdText);
  const workDir = join(f.dir, 'work-md');
  await mkdir(workDir);
  const staged = await stageMarkdown(workDir, { path: mdPath, bytes: Buffer.byteLength(mdText) }, undefined, [
    'https://localhost:8800',
    'https://127.0.0.1',
    'https://manual.example.org',
  ]);
  expect(staged.domains).toEqual(['https://manual.example.org', 'https://cdn.example.org']);
});

test('sandbox applies strict markdownContentPolicy to Markdown cards with or without image domains', async ({ f }) => {
  const { id } = f.works.create();
  const h = f.works.get(id);
  const plainImported = await importMedia(h, { markdown: '# Plain Markdown' });
  const plainMd = placeItem(h, 'user', plainImported.file, {
    design: plainImported,
    media_json: plainImported.media_json,
  });
  const imgImported = await importMedia(h, {
    markdown: '# With image\n\n![ok](https://cdn.example.org/pic.png)',
  });
  const imgMd = placeItem(h, 'user', imgImported.file, {
    design: imgImported,
    media_json: imgImported.media_json,
  });
  const htmlCard = await placePage(h, '<p>Regular HTML</p>');

  const sandbox = createSandbox(f.works);
  try {
    const ancestors = `frame-ancestors http://${HOST}:${API_PORT} http://localhost:${API_PORT}`;

    const plainRes = await sandbox.inject({
      url: pageUrl('', id, plainMd.version.id),
      headers: { host: sandboxHost },
    });
    expect(plainRes.statusCode).toBe(200);
    expect(plainRes.headers['content-security-policy']).toBe(
      [
        "default-src 'self' data: blob:",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'none'",
        "font-src 'self' data:",
        "connect-src 'none'",
        "worker-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
        ancestors,
      ].join('; '),
    );

    const imgRes = await sandbox.inject({
      url: pageUrl('', id, imgMd.version.id),
      headers: { host: sandboxHost },
    });
    expect(imgRes.statusCode).toBe(200);
    const imgCsp = String(imgRes.headers['content-security-policy']);
    expect(imgCsp).toContain("script-src 'self';");
    expect(imgCsp).not.toContain("'unsafe-eval'");
    expect(imgCsp).toContain("style-src 'self' 'unsafe-inline';");
    expect(imgCsp).toContain("img-src 'self' data: blob: https://cdn.example.org;");
    expect(imgCsp).toContain("connect-src 'none';");
    expect(imgCsp).toContain("media-src 'none';");
    expect(imgCsp).toContain("worker-src 'none';");
    // Approved image domain must ONLY appear in img-src, never in script-src/style-src/connect-src.
    expect(imgCsp.match(/https:\/\/cdn\.example\.org/g)).toHaveLength(1);

    const htmlRes = await sandbox.inject({
      url: pageUrl('', id, htmlCard.version.id),
      headers: { host: sandboxHost },
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.headers['content-security-policy']).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  } finally {
    await sandbox.close();
  }
});

test('snapshotBrowser allows only local sandbox origin, data:, and blob:, aborting external requests', async () => {
  const targetUrl = 'http://127.0.0.1:8801/p/work1/ver1/index.html';
  let routeHandler: ((route: Route) => unknown) | undefined;
  const image = await png(4, 4, 'green');
  const page = {
    once: vi.fn(),
    goto: vi.fn().mockResolvedValue({ ok: () => true }),
    waitForFunction: vi.fn(),
    evaluate: vi.fn(),
    setViewportSize: vi.fn(),
    screenshot: vi.fn().mockResolvedValue(image),
  };
  const browser = {
    isConnected: () => true,
    newContext: vi.fn().mockResolvedValue({
      newPage: async () => page,
      route: vi.fn(async (_pattern: string, handler: (route: Route) => unknown) => {
        routeHandler = handler;
      }),
      close: vi.fn(),
    }),
    close: vi.fn(),
  };

  const snap = snapshotBrowser(browser as unknown as Browser, async () => {});
  await snap.capture(targetUrl, { width: 800, height: 600 });
  expect(routeHandler).toBeDefined();

  const check = (reqUrl: string, isNavigation = false) => {
    const cont = vi.fn();
    const abort = vi.fn();
    routeHandler!({
      request: () => ({ url: () => reqUrl, isNavigationRequest: () => isNavigation }),
      continue: cont,
      abort,
    } as unknown as Route);
    return { continued: cont.mock.calls.length === 1, aborted: abort.mock.calls.length === 1 };
  };

  for (const [reqUrl, isNav] of [
    [targetUrl, true],
    ['http://127.0.0.1:8801/_sakkan/bridge.js', false],
    ['http://127.0.0.1:8801/p/work1/ver1/images/pic.png', false],
    ['data:image/png;base64,iVBORw0KGgo=', false],
    ['blob:http://127.0.0.1:8801/550e8400-e29b-41d4-a716-446655440000', false],
  ] as const) {
    expect(check(reqUrl, isNav), reqUrl).toEqual({ continued: true, aborted: false });
  }

  for (const [reqUrl, isNav] of [
    ['https://tracker.example/pixel.png', false],
    ['http://tracker.example/pixel.png', false],
    ['http://127.0.0.1:8800/api/works', false],
    ['https://127.0.0.1:8801/p/work1/ver1/pic.png', false],
    ['http://localhost:8801/p/work1/ver1/pic.png', false],
    ['file:///etc/passwd', false],
    ['http://127.0.0.1:8801/p/work1/ver1/other.html', true],
    ['https://evil.example/redirect', true],
    ['not a valid url', false],
  ] as const) {
    expect(check(reqUrl, isNav), reqUrl).toEqual({ continued: false, aborted: true });
  }
});

test('stagePage skips dotfiles and dot-directories, and sandbox returns 404 for all dot segments including .html', async ({
  f,
}) => {
  const input = join(f.dir, 'site');
  const work = join(f.dir, 'work-pages');
  await mkdir(join(input, 'assets', '.hidden'), { recursive: true });
  await mkdir(join(input, '.git'), { recursive: true });
  await mkdir(work);
  await writeFile(join(input, 'index.html'), '<p>Home</p>');
  await writeFile(join(input, 'assets', 'app.js'), 'console.log(1);');
  await writeFile(join(input, '.env'), 'SECRET=123');
  await writeFile(join(input, '.npmrc'), '//registry/:_authToken=secret');
  await writeFile(join(input, '.DS_Store'), 'junk');
  await writeFile(join(input, '.secret.html'), '<p>secret</p>');
  await writeFile(join(input, '.git', 'config'), '[core]');
  await writeFile(join(input, 'assets', '.env'), 'NESTED=1');
  await writeFile(join(input, 'assets', '.hidden', 'leak.html'), '<p>leak</p>');

  const staged = await stagePage(work, input);
  expect((await readdir(staged.path)).sort()).toEqual(['assets', 'index.html']);
  expect(await readdir(join(staged.path, 'assets'))).toEqual(['app.js']);
  expect(existsSync(join(staged.path, '.env'))).toBe(false);
  expect(existsSync(join(staged.path, '.git'))).toBe(false);
  expect(existsSync(join(staged.path, '.secret.html'))).toBe(false);

  // Even if legacy dotfiles exist inside a stored page directory on disk, :8801 must return 404 for ALL of them.
  const { id } = f.works.create();
  const h = f.works.get(id);
  const { version } = await placePage(h, '<p>Public</p>');
  const dir = filePath(h, fileRecord(h, version.blob_sha));
  await mkdir(join(dir, 'sub'), { recursive: true });
  await mkdir(join(dir, '.hidden'), { recursive: true });
  await writeFile(join(dir, '.secret.html'), '<p>secret</p>');
  await writeFile(join(dir, '.secret.htm'), '<p>secret</p>');
  await writeFile(join(dir, '.env'), 'TOKEN=1');
  await writeFile(join(dir, 'sub', '.secret.html'), '<p>nested secret</p>');
  await writeFile(join(dir, '.hidden', 'index.html'), '<p>hidden dir</p>');

  const sandbox = createSandbox(f.works);
  try {
    const ok = await sandbox.inject({
      url: `/p/${id}/${version.id}/index.html`,
      headers: { host: sandboxHost },
    });
    expect(ok.statusCode).toBe(200);

    for (const asset of [
      '.secret.html',
      '.secret.htm',
      '.env',
      'sub/.secret.html',
      '.hidden/index.html',
      '%2esecret.html',
    ]) {
      const res = await sandbox.inject({
        url: `/p/${id}/${version.id}/${asset}`,
        headers: { host: sandboxHost },
      });
      expect(res.statusCode, asset).toBe(404);
    }
  } finally {
    await sandbox.close();
  }
});
