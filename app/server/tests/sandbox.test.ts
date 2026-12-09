import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { ulid } from 'ulid';
import { API_PORT, BRIDGE_PATH, DEV_PORT, HOST, HTML_PORT, pageUrl } from '@sakkan/shared';
import { createSandbox } from '../src/sandbox/server.js';
import { putFile } from '../src/blobs/store.js';
import { placeItem } from '../src/db/canvas.js';
import { test as base } from './fixture.js';
import { placePage } from './page-fixture.js';

const test = base.extend<{ sandbox: ReturnType<typeof createSandbox> }>({
  sandbox: async ({ f }, use) => {
    const sandbox = createSandbox(f.works, { dev: true });
    try {
      await use(sandbox);
    } finally {
      await sandbox.close();
    }
  },
});
const host = `${HOST}:${HTML_PORT}`;
const path = (work: string, version: string) => pageUrl('', work, version);

test('rejects an unexpected Host for pages, bridge and unmapped paths', async ({ sandbox }) => {
  for (const url of [path(ulid(), ulid()), BRIDGE_PATH, '/missing']) {
    const res = await sandbox.inject({ url, headers: { host: `example.org:${HTML_PORT}` } });
    expect(res.statusCode).toBe(403);
    expect(res.headers['content-security-policy']).toBeTruthy();
  }
});

test('serves a page and its assets with injected bridge, correct cache and version CSP', async ({ f, sandbox }) => {
  const { id } = f.works.create();
  const h = f.works.get(id);
  const input = join(f.dir, 'web-input');
  await mkdir(join(input, 'assets'), { recursive: true });
  await writeFile(
    join(input, 'index.html'),
    '<!doctype html><html><head data-page="a>b"><title>Hi</title></head></html>',
  );
  await writeFile(join(input, 'assets', '花.css'), 'p { color: red; }');
  const { file } = await putFile(h, { directory: input }, { kind: 'upload', original: 'test.html' });
  const csp_domains = ['https://cdn.example.org:443', 'https://*.example.net'];
  const { version } = placeItem(h, 'user', file, { media_json: { csp_domains } });
  const url = path(id, version.id);
  const html = await sandbox.inject({ url, headers: { host: `localhost:${HTML_PORT}` } });
  expect(html.statusCode).toBe(200);
  expect(html.headers['content-type']).toMatch(/^text\/html/);
  expect(html.headers['cache-control']).toBe('no-cache');
  expect(html.body).toContain(`<head data-page="a>b"><script src="${BRIDGE_PATH}"></script><title>`);
  const css = await sandbox.inject({
    url: new URL('assets/%E8%8A%B1.css', `http://${host}${url}`).pathname,
    headers: { host },
  });
  expect(css.statusCode).toBe(200);
  expect(css.headers['content-type']).toMatch(/^text\/css/);
  expect(css.headers['cache-control']).toBe('max-age=31536000, immutable');
  expect(css.body).toBe('p { color: red; }');
  const domains = csp_domains.join(' ');
  expect(html.headers['content-security-policy']).toBe(
    [
      "default-src 'self' data: blob:",
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: ${domains}`,
      `style-src 'self' 'unsafe-inline' data: ${domains}`,
      `img-src 'self' data: blob: ${domains}`,
      `media-src 'self' data: blob: ${domains}`,
      `font-src 'self' data: ${domains}`,
      `connect-src 'self' data: blob: ${domains}`,
      "worker-src 'self' blob:",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
      `frame-ancestors http://${HOST}:${API_PORT} http://localhost:${API_PORT} http://${HOST}:${DEV_PORT} http://localhost:${DEV_PORT}`,
    ].join('; '),
  );
  expect(css.headers['content-security-policy']).toBe(html.headers['content-security-policy']);
});

test('keeps the preamble ahead of the bridge without an explicit head and omits dev ancestors in production', async ({
  f,
}) => {
  const { id } = f.works.create();
  const preamble =
    '\uFEFF<!-- <head> -->\n<!DOCTYPE html SYSTEM "about:legacy-compat">\n<!-- heading -->\n<html lang="zh-Hant">';
  const { version } = await placePage(f.works.get(id), `${preamble}<p>Hi</p>`);
  const production = createSandbox(f.works);
  try {
    const res = await production.inject({ url: path(id, version.id), headers: { host } });
    expect(res.body).toBe(`${preamble}<script src="${BRIDGE_PATH}"></script><p>Hi</p>`);
    expect(res.headers['content-security-policy']).toMatch(
      new RegExp(`frame-ancestors http://${HOST}:${API_PORT} http://localhost:${API_PORT}$`),
    );
  } finally {
    await production.close();
  }
});

test('returns 404 for missing work or version, non-pages, directories and paths escaping a page', async ({
  f,
  sandbox,
}) => {
  const { id } = f.works.create();
  const h = f.works.get(id);
  const { version } = await placePage(h, '<p>Hi</p>');
  const image = (
    await f.upload(id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'), 'image.svg')
  ).json();
  const { rel_path } = h.db.prepare('SELECT rel_path FROM files WHERE sha=?').get(version.blob_sha)!;
  await writeFile(join(f.dir, 'index.html'), 'outside content');
  await symlink(f.dir, join(h.dir, String(rel_path), 'outside'), 'junction');
  const base = new URL('.', `http://${host}${path(id, version.id)}`).pathname;
  for (const url of [
    path(ulid(), version.id),
    path(id, ulid()),
    path(id, image.version.id),
    base,
    ...[
      '../index.html',
      '%2e%2e%2findex.html',
      'assets%5c..%5cindex.html',
      '%00',
      'index.html:stream',
      'outside/index.html',
    ].map((name) => base + name),
  ]) {
    const res = await sandbox.inject({ url, headers: { host } });
    expect(res.statusCode, url).toBe(404);
  }
});
