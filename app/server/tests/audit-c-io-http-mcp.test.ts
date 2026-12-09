import { mkdirSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { PSD_MAX_MB_RANGE } from '@sakkan/shared';
import { expect } from 'vitest';
import { downloadName } from '../src/blobs/download.js';
import { invalidPageSegment } from '../src/blobs/pages.js';
import { uploadLimit } from '../src/blobs/store.js';
import { webmMetadata } from '../src/blobs/video.js';
import { agentCommand } from '../src/platform/agent-command.js';
import { validTranscriptPath } from '../src/platform/terminal.js';
import { externalAuthor } from '../src/mcp/tools.js';
import { createServer } from '../src/http/app.js';
import { readAgentToken } from '../src/http/security.js';
import { createSandbox } from '../src/sandbox/server.js';
import { conversation } from './discussion-fixture.js';
import sharp from 'sharp';
import { host, test } from './fixture.js';

test('104/106/109/112: uploadLimit magic bytes, malformed download name, unknown-size WebM, and page segment validation', () => {
  // 104: dynamic staging limits
  expect(uploadLimit(Buffer.from('hello'), { filename: 'note.md' })).toBe(5 * 1024 ** 2);
  expect(uploadLimit(Buffer.from('8BPS\x00\x01'), { filename: 'art.psd' })).toBe(PSD_MAX_MB_RANGE.default * 1024 ** 2);
  expect(uploadLimit(Buffer.from('8BPS\x00\x01'), { filename: 'art.psd' }, 1024)).toBe(1024 * 1024 ** 2);
  expect(uploadLimit(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]), { filename: 'clip.webm' })).toBe(2 * 1024 ** 3);
  expect(uploadLimit(Buffer.from('\x00\x00\x00\x18ftypisom'), { filename: 'clip.mp4' })).toBe(2 * 1024 ** 3);
  expect(uploadLimit(Buffer.from('\x00\x00\x00\x18ftypavif'), { filename: 'img.avif' })).toBe(64 * 1024 ** 2);
  expect(uploadLimit(Buffer.from('<!doctype html>'), { filename: 'index.html' })).toBe(500 * 1024 ** 2);
  expect(uploadLimit(Buffer.from('\x89PNG\r\n\x1a\n'), { filename: 'pic.png' })).toBe(64 * 1024 ** 2);

  // 106: malformed percent-encoding falls back safely without throwing
  expect(downloadName(new URL('https://example.com/files/%E0%A4%A.png'))).toBe('%E0%A4%A.png');
  expect(downloadName(new URL('https://example.com/files/%E5%9C%96.png'))).toBe('圖.png');

  // 112: rejects trailing dot/space and control chars
  expect(invalidPageSegment.test('file.')).toBe(true);
  expect(invalidPageSegment.test('file ')).toBe(true);
  expect(invalidPageSegment.test('ok.html')).toBe(false);

  // 109: WebM with 1-byte unknown Segment length (0xFF) and Tracks appearing after >127 bytes
  const docType = Buffer.concat([Buffer.from([0x42, 0x82, 0x84]), Buffer.from('webm')]);
  const ebmlHeader = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | docType.length]), docType]);
  const padding = Buffer.alloc(150, 0x00);
  const voidElem = Buffer.concat([Buffer.from([0xec, 0x40, padding.length]), padding]);
  const video = Buffer.from([0xe0, 0x88, 0xb0, 0x82, 0x02, 0x80, 0xba, 0x82, 0x01, 0x68]);
  const trackEntry = Buffer.concat([Buffer.from([0xae, 0x80 | video.length]), video]);
  const tracks = Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x80 | trackEntry.length]), trackEntry]);
  const segmentUnknown = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67, 0xff]), voidElem, tracks]);
  const webm = Buffer.concat([ebmlHeader, segmentUnknown]);
  expect(webmMetadata(webm)).toMatchObject({ width: 640, height: 360 });
});

test('122/135: Windows cross-drive transcript rejected and project-local .bin npm shim resolved', ({ f }) => {
  const sid = '12345678-1234-1234-1234-123456789abc';
  expect(validTranscriptPath('C:\\Users\\me\\.claude\\projects', `D:\\${sid}.jsonl`, sid, win32)).toBe(false);
  expect(
    validTranscriptPath(
      'C:\\Users\\me\\.claude\\projects',
      `C:\\Users\\me\\.claude\\projects\\proj\\${sid}.jsonl`,
      sid,
      win32,
    ),
  ).toBe(true);

  if (process.platform === 'win32') {
    const binDir = join(f.env.root, 'local-proj', 'node_modules', '.bin');
    const pkgDir = join(f.env.root, 'local-proj', 'node_modules', '@earendil-works', 'pi-coding-agent');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(binDir, 'pi.cmd'), '@echo off\r\n');
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ bin: { pi: 'cli.js' } }));
    writeFileSync(join(pkgDir, 'cli.js'), 'console.log("ok");\n');
    const cmd = agentCommand('pi', binDir);
    expect(cmd.command).toBe(process.execPath);
    expect(cmd.args[0]).toBe(join(pkgDir, 'cli.js'));
  }
});

test('127/129/130/131/136: dev localhost redirect, HEAD /login does not consume ticket, HEAD SSE/blob, and case-insensitive Range', async ({
  f,
}) => {
  const dev = await createServer(f.env, { adapters: false, dev: true });
  try {
    const headLogin = await dev.app.inject({ method: 'HEAD', url: dev.loginPath, headers: { host: 'localhost:8800' } });
    expect(headLogin.statusCode).toBe(404);
    const getLogin = await dev.app.inject({ method: 'GET', url: dev.loginPath, headers: { host: 'localhost:8800' } });
    expect(getLogin.statusCode).toBe(302);
    const cookie = String(getLogin.headers['set-cookie']);
    const rootRes = await dev.app.inject({ method: 'GET', url: '/', headers: { host: 'localhost:8800', cookie } });
    expect(rootRes.statusCode).toBe(302);
    expect(rootRes.headers.location).toBe('http://localhost:5173/');
  } finally {
    await dev.app.close();
  }

  const work = await f.success('createWork', {}, {});
  expect((await f.inject({ method: 'HEAD', url: '/api/events' })).statusCode).toBe(404);
  expect((await f.inject({ method: 'HEAD', url: `/api/works/${work.id}/events` })).statusCode).toBe(404);

  const pngBytes = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const upRes = await f.upload(work.id, pngBytes, 'pic.png', 'file', {}, 'image/png');
  expect(upRes.statusCode).toBe(200);
  const sha = upRes.json().version.blob_sha as string;
  const headBlob = await f.inject({ method: 'HEAD', url: `/api/works/${work.id}/blobs/${sha}` });
  expect(headBlob.statusCode).toBe(200);
  expect(Number(headBlob.headers['content-length'])).toBe(pngBytes.byteLength);
  expect(headBlob.rawPayload.byteLength).toBe(0);

  const rangeBlob = await f.inject({
    method: 'GET',
    url: `/api/works/${work.id}/blobs/${sha}`,
    headers: { range: 'Bytes=0-7' },
  });
  expect(rangeBlob.statusCode).toBe(206);
  expect(rangeBlob.rawPayload.byteLength).toBe(8);
});

test('143: rejects Sakkan reserved author on MCP and REST agentReply', async ({ f }) => {
  expect(externalAuthor.safeParse('Sakkan').success).toBe(false);
  expect(externalAuthor.safeParse('sakkan').success).toBe(false);
  expect(externalAuthor.safeParse('畫師小幫手').success).toBe(true);

  const { id, body } = await conversation(f, 'claude-code');
  const { thread } = await f.success('createMessage', { id }, body);
  const token = readAgentToken(f.env.platform)!;
  const res = await f.app.inject({
    method: 'POST',
    url: `/api/agent/works/${id}/threads/${thread.id}/replies`,
    headers: { host, authorization: `Bearer ${token}` },
    payload: { text: 'spoof', author: 'Sakkan' },
  });
  expect(res.statusCode).toBe(400);
});

test('115/116: sandbox serves UTF-16LE HTML transcoded to UTF-8 and streams large UTF-8 HTML with injected bridge', async ({
  f,
}) => {
  const work = await f.success('createWork', {}, {});
  const utf16Html = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('<!doctype html><html><head><title>你好</title></head><body>世界</body></html>', 'utf16le'),
  ]);
  const up16 = await f.upload(work.id, utf16Html, 'legacy.html', 'file', {}, 'text/html');
  expect(up16.statusCode).toBe(200);

  const pad = 'x'.repeat(80 * 1024);
  const bigHtml = Buffer.from(`<!doctype html><html><head><title>big</title></head><body>${pad}</body></html>`, 'utf8');
  const upBig = await f.upload(work.id, bigHtml, 'big.html', 'file', {}, 'text/html');
  expect(upBig.statusCode).toBe(200);

  const sandbox = createSandbox(f.works);
  try {
    const r16 = await sandbox.inject({
      method: 'GET',
      url: `/p/${work.id}/${up16.json().version.id}/index.html`,
      headers: { host: '127.0.0.1:8801' },
    });
    expect(r16.statusCode).toBe(200);
    expect(r16.headers['content-type']).toContain('utf-8');
    expect(r16.body).toContain('你好');
    expect(r16.body).toContain('世界');
    expect(r16.body).toContain('/_sakkan/bridge.js');

    const rBig = await sandbox.inject({
      method: 'GET',
      url: `/p/${work.id}/${upBig.json().version.id}/index.html`,
      headers: { host: '127.0.0.1:8801' },
    });
    expect(rBig.statusCode).toBe(200);
    expect(rBig.body).toContain('/_sakkan/bridge.js');
    expect(rBig.body.length).toBeGreaterThan(80 * 1024);
  } finally {
    await sandbox.close();
  }
});
