import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import { HTML_PORT, HOST, markdownMime, type ResponseOf } from '@sakkan/shared';
import { maxMarkdownBytes } from '../src/blobs/markdown.js';
import { filePath, fileRecord, setPoster } from '../src/blobs/store.js';
import * as remote from '../src/blobs/download.js';
import { createSandbox } from '../src/sandbox/server.js';
import { conversation, png, screenshot } from './discussion-fixture.js';
import { test as base } from './fixture.js';
import { connect, firstText, imageBytes, json } from './mcp-fixture.js';

const source =
  '# 文件\r\n\r\n段落與 ~~刪除線~~，https://example.org\r\n\r\n<aside>HTML 原文</aside>\r\n\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |\r\n';
const bytes = Buffer.from(source);
const test = base.extend<{ scene: Awaited<ReturnType<typeof conversation>> & Awaited<ReturnType<typeof connect>> }>({
  scene: async ({ f }, use) => {
    const c = await conversation(f);
    await use({ ...c, ...(await connect(f, c.id, c.agent.id)) });
  },
});
type Placed = ResponseOf<'upload'>;

test('receives Markdown file drops and clipboard files and stores a styled, escaped page bundle', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {});
  const work = f.works.get(id);
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]);
  const drop = await f.upload(id, original, 'notes.MD');
  const paste = await f.upload(id, original, 'notes.markdown', 'clipboard', {}, markdownMime);
  for (const r of [drop, paste]) {
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({
      item: { kind: 'html', w: 800, h: 1000 },
      version: {
        mime: 'text/html',
        width: 800,
        height: 1000,
        media_json: { format: 'markdown', csp_domains: [], auto_height: true },
      },
    });
  }
  const { blob_sha } = (drop.json() as Placed).version;
  expect((paste.json() as Placed).version.blob_sha).toBe(blob_sha);
  const folder = filePath(work, fileRecord(work, blob_sha));
  expect(await readdir(join(work.dir, 'pages'))).toEqual([expect.stringMatching(/^page_\d{6}_\d+$/)]);
  const html = await readFile(join(folder, 'index.html'), 'utf8');
  expect(html).toContain('<style>');
  expect(html).toContain('background: #16171a');
  expect(html).toContain('padding: 32px 40px');
  expect(html).toContain('<h1>文件</h1>');
  expect(html).toContain('<s>刪除線</s>');
  expect(html).toContain('<a href="https://example.org">');
  expect(html).toContain('<base target="_blank">');
  expect(html).toContain('<table>');
  expect(html).toContain('&lt;aside&gt;HTML 原文&lt;/aside&gt;');
  expect(html).not.toContain('<aside>');
  expect(await readFile(join(folder, 'source.md'))).toEqual(original);
  const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex');
  expect(blob_sha).toBe(hash(`index.html\0${hash(html)}\nsource.md\0${hash(original)}\n`));
});

test('MCP accepts Markdown path, URL by extension or MIME, base64 and inline text', async ({ f, scene: { call } }) => {
  const path = join(f.dir, '文檔.markdown');
  await writeFile(path, bytes);
  const download = vi.spyOn(remote, 'download');
  try {
    const versions = [];
    for (const media of [
      { path },
      { url: 'https://example.org/example.md' },
      { url: 'https://example.org/note' },
      { base64: bytes.toString('base64'), mime: markdownMime },
      { markdown: source },
    ]) {
      if ('url' in media && typeof media.url === 'string') {
        download.mockResolvedValueOnce({
          stream: Readable.from([bytes]),
          name: 'response',
          mime: media.url.endsWith('.md') ? 'text/plain' : 'text/markdown; charset=utf-8',
        });
      }
      const result = json(await call('place_item', { media, w: 640, h: 380 })) as Placed;
      expect(result.item).toMatchObject({ kind: 'html', w: 640, h: 380 });
      expect(result.version).toMatchObject({
        width: 640,
        height: 380,
        media_json: { csp_domains: [], format: 'markdown' },
      });
      expect(result.version.media_json).not.toHaveProperty('auto_height');
      versions.push(result.version.blob_sha);
    }
    expect(new Set(versions).size).toBe(1);
  } finally {
    download.mockRestore();
  }
});

test('uses HTTP 400 and Chinese reasons for invalid UTF-8 and Markdown over 5 MB', async ({
  f,
  scene: { id, call },
}) => {
  const invalid = Buffer.from([0xc3, 0x28]);
  const huge = Buffer.alloc(maxMarkdownBytes + 1, 0x61);
  for (const [input, reason] of [
    [invalid, 'Markdown 需要 UTF-8 文字'],
    [huge, 'Markdown 檔案不能超過 5MB'],
  ] as const) {
    const res = await f.upload(id, input, 'bad.md');
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().reason).toBe(reason);
    const result = await call('place_item', { media: { base64: input.toString('base64'), mime: markdownMime } }, true);
    expect(firstText(result)).toBe(reason);
  }
  expect(firstText(await call('place_item', { media: { markdown: '\ud800' } }, true))).toBe('Markdown 需要 UTF-8 文字');
  expect(await readdir(f.works.get(id).dir)).not.toEqual(
    expect.arrayContaining([expect.stringMatching(/^(?:upload\.|pagetmp)/)]),
  );
});

test('keeps only the local path images and leaves out-of-folder or missing URLs unchanged', async ({
  f,
  scene: { id, call },
}) => {
  const dir = join(f.dir, 'notes');
  await mkdir(join(dir, 'images'), { recursive: true });
  const image = await png(2, 3, 'red');
  await writeFile(join(dir, 'images', 'pic 1.png'), image);
  await writeFile(join(dir, 'images', 'cover'), image);
  await writeFile(join(dir, 'images', 'notes.txt'), '不應加入的檔案');
  await writeFile(join(f.dir, 'outside.png'), image);
  const path = join(dir, 'note.md');
  await writeFile(
    path,
    '![ok](<./images/pic 1.png>)\n![ref][pic]\n![cover](images/cover)\n![txt](images/notes.txt)\n![escape](../outside.png)\n![missing](missing.png)\n\n[pic]: ./images/pic%201.png',
  );
  const { version } = json(await call('place_item', { media: { path } })) as Placed;
  const h = f.works.get(id);
  const folder = filePath(h, fileRecord(h, version.blob_sha));
  expect(await readdir(folder)).toEqual(['images', 'index.html', 'source.md']);
  expect(await readdir(join(folder, 'images'))).toEqual(['cover', 'pic 1.png']);
  expect(await readFile(join(folder, 'images', 'pic 1.png'))).toEqual(image);
  const sandbox = createSandbox(f.works);
  try {
    const result = await sandbox.inject({
      url: `/p/${id}/${version.id}/images/cover`,
      headers: { host: `${HOST}:${HTML_PORT}` },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.rawPayload).toEqual(image);
  } finally {
    await sandbox.close();
  }
  const html = await readFile(join(folder, 'index.html'), 'utf8');
  expect(html).toContain('src="./images/pic%201.png" alt="ref"');
  expect(html).toContain('src="../outside.png" alt="escape"');
  expect(html).toContain('src="missing.png" alt="missing"');
  await symlink(f.dir, join(dir, 'link'), 'junction');
  await writeFile(path, '![link](link/outside.png)');
  expect(firstText(await call('place_item', { media: { path } }, true))).toContain('不支援連結');
});

test('merges unique HTTPS image origins into the sandbox CSP, capped at 20 per version', async ({
  f,
  scene: { id, call },
}) => {
  const csp_domains = ['https://manual.example.org'];
  const markdown = [
    '![one](https://manual.example.org/one.png)',
    '![two](https://cdn.example.org:9443/two.png)',
    '![http](http://excluded.example.org/http.png)',
    '[link](https://excluded.example.org/link)',
    ...Array.from({ length: 22 }, (_, i) => `![${i}](https://cdn${i}.example.org/pic.png)`),
  ].join('\n\n');
  const { version } = json(await call('place_item', { media: { markdown }, csp_domains })) as Placed;
  const expected = [
    ...csp_domains,
    'https://cdn.example.org:9443',
    ...Array.from({ length: 18 }, (_, i) => `https://cdn${i}.example.org`),
  ];
  expect(version.media_json).toEqual({ format: 'markdown', auto_height: true, csp_domains: expected });
  const sandbox = createSandbox(f.works);
  try {
    const page = `/p/${id}/${version.id}`;
    const result = await sandbox.inject({ url: `${page}/index.html`, headers: { host: `${HOST}:${HTML_PORT}` } });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.body).toContain('/_sakkan/bridge.js');
    expect(result.headers['content-security-policy']).toContain(`img-src 'self' data: blob: ${expected.join(' ')};`);
    expect(result.headers['content-security-policy']).not.toContain('excluded.example.org');
  } finally {
    await sandbox.close();
  }
});

test('reports markdown in list_canvas, the original and page_rect in feedback, and the poster in view_image', async ({
  f,
  scene: { id, body, call },
}) => {
  const { item, version } = json(
    await call('place_item', { media: { markdown: source }, x: 0, y: 0, w: 400, h: 600 }),
  ) as Placed;
  expect(firstText(await call('list_canvas'))).toContain(`${item.id} markdown `);
  const args = { item_id: item.id };
  const placeholder = await call('view_image', args);
  expect(json(placeholder)).toMatchObject({ kind: 'markdown', note: '尚無預覽圖' });
  const path = join(json(placeholder).path, 'source.md');
  const msg = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'area',
          item_id: item.id,
          images: [{ item_id: item.id, version_id: version.id }],
          world_rect_json: { x: 100, y: 150, w: 200, h: 300 },
          screenshot: await screenshot(),
        },
      ],
    },
  );
  const feedback = await call('get_feedback');
  const match = feedback.content
    .flatMap((e) => (e.type === 'text' ? [JSON.parse(e.text)] : []))
    .find((s) => s.selection_id === msg.selections[0].id);
  expect(match.media).toEqual({
    kind: 'markdown',
    mime: markdownMime,
    path,
    page_rect: { x: 100, y: 150, w: 200, h: 300 },
  });
  await setPoster(f.works.get(id), version.id, await png(20, 15, 'blue'));
  const view = await call('view_image', args);
  expect(json(view)).toMatchObject({ kind: 'markdown', path: dirname(path) });
  expect(await sharp(imageBytes(view)).metadata()).toMatchObject({ width: 20, height: 15 });
});

test('add_version preserves Markdown metadata; download and reveal select the current source.md', async ({
  f,
  scene: { id, call },
}) => {
  const first = await f.upload(id, bytes, 'notes.markdown');
  expect(first.statusCode, first.body).toBe(200);
  const { item, version } = first.json() as Placed;
  const next = json(await call('add_version', { item_id: item.id, media: { markdown: '# 下一版' } })) as Placed;
  expect(next.version).toMatchObject({
    num: 2,
    parent_version_id: version.id,
    media_json: { format: 'markdown', auto_height: true },
  });
  const params = { id, item_id: item.id };
  const file = await f.call('downloadItem', params);
  expect(file.statusCode, file.body).toBe(200);
  expect(file.headers['content-type']).toMatch(/^text\/markdown/);
  expect(file.headers['content-disposition']).toContain("filename*=UTF-8''notes_v2.md");
  expect(file.rawPayload).toEqual(Buffer.from('# 下一版'));
  const { items } = await f.success('getWork', { id });
  expect(items.find((t) => t.id === item.id)?.current_version?.downloadable).toBe(true);
  await f.success('revealItem', params);
  const h = f.works.get(id);
  expect(f.revealed.at(-1)).toEqual({
    path: join(filePath(h, fileRecord(h, next.version.blob_sha)), 'source.md'),
    select: true,
  });
});
