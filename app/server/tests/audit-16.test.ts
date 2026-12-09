import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ResponseOf } from '@sakkan/shared';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { afterEach, expect, test as base, vi } from 'vitest';
import * as remote from '../src/blobs/download.js';
import * as mediaFiles from '../src/blobs/media.js';
import { filePath, fileRecord, setPoster } from '../src/blobs/store.js';
import { createAgent } from '../src/db/agents.js';
import { archiveItem, createItem } from '../src/db/canvas.js';
import { editTools } from '../src/mcp/edit-tools.js';
import { importMedia } from '../src/mcp/media-input.js';
import { readTools } from '../src/mcp/read-tools.js';
import { toolsFor } from '../src/mcp/tools.js';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { png } from './discussion-fixture.js';
import { firstText, imageBytes, json } from './mcp-fixture.js';
import { mp4 } from './video-fixture.js';

// Exercise SDK input parsing and real SQLite/filesystem commits, without listening on a port.
async function tools(h: WorkHandle) {
  const agent = createAgent(h, { kind: 'pi', name: '測試' });
  const server = new McpServer({ name: 'audit-16', version: '1' });
  const client = new Client({ name: 'audit-16-test', version: '1' });
  const abort = new AbortController();
  const tool = toolsFor(server, agent.id, 'test', () => abort.signal);
  editTools(tool, h, () => undefined);
  readTools(tool, h, agent.id);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await tool.connect(b);
  await client.connect(a);
  const call = async (name: string, args: Record<string, unknown>, error = false) => {
    const r = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    expect(!!r.isError, r.isError ? firstText(r) : name).toBe(error);
    return r;
  };
  const place = async (media: object, options: object = {}): Promise<ResponseOf<'upload'>> =>
    json(await call('place_item', { media, ...options }));
  return { call, place, client, abort };
}
const test = base.extend<{ h: WorkHandle; mcp: Awaited<ReturnType<typeof tools>> }>({
  h: async ({}, use) => {
    const dir = mkdtempSync(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'mcp-media-'));
    const works = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: join(dir, 'thumbs') });
    try {
      await use(works.get(works.create().id));
    } finally {
      works.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  mcp: async ({ h }, use) => {
    const mcp = await tools(h);
    try {
      await use(mcp);
    } finally {
      await mcp.client.close();
    }
  },
});
afterEach(() => vi.restoreAllMocks());
const embedded = (bytes: Buffer, mime = 'image/png') => ({ base64: bytes.toString('base64'), mime });
function inventory(h: WorkHandle) {
  const filesIn = (dir: string) => (existsSync(join(h.dir, dir)) ? readdirSync(join(h.dir, dir)).sort() : []);
  return {
    rows: h.db.prepare('SELECT sha, rel_path FROM files ORDER BY sha').all(),
    images: filesIn('images'),
    pages: filesIn('pages'),
    temp: readdirSync(h.dir).filter((name) => name.endsWith('.tmp') || name.startsWith('pagetmp')),
  };
}

test('141: invalid, archived, non-media targets and foreign parents are refused before any download', async ({
  h,
  mcp,
}) => {
  const { item } = await mcp.place({ html: '<p>target' });
  const other = await mcp.place({ html: '<p>other' });
  const note = createItem(h, 'user', { kind: 'note' });
  archiveItem(h, 'user', other.item.id);
  const download = vi.spyOn(remote, 'download').mockRejectedValue(new Error('unexpected download'));
  const before = inventory(h);
  for (const [item_id, parent_version_id, reason] of [
    [ulid(), undefined, '找不到物件'],
    [other.item.id, undefined, '請先還原物件'],
    [note.id, undefined, '這種物件不能加入版本'],
    [item.id, other.version.id, '版本不屬於這個物件'],
  ] as const) {
    const r = await mcp.call(
      'add_version',
      { item_id, parent_version_id, media: { url: 'https://example.org/new.png' } },
      true,
    );
    expect(firstText(r)).toContain(reason);
  }
  expect(download).not.toHaveBeenCalled();
  expect(inventory(h)).toEqual(before);
});

test('141: a target archived during import rolls back new content, preserves shared content, and can be retried', async ({
  h,
  mcp,
}) => {
  const { item, version } = await mcp.place({ html: '<p>target' });
  const before = inventory(h);
  const download = vi.spyOn(remote, 'download');
  for (const page of ['<p>new', '<p>target']) {
    download.mockImplementationOnce(async () => {
      archiveItem(h, 'user', item.id);
      return { stream: Readable.from([page]), name: 'next.html', mime: 'text/html' };
    });
    const r = await mcp.call(
      'add_version',
      { item_id: item.id, parent_version_id: version.id, media: { url: 'https://example.org/next.html' } },
      true,
    );
    expect(firstText(r)).toContain('請先還原物件');
    expect(inventory(h)).toEqual(before);
    expect(h.db.prepare('SELECT count(*) AS n FROM versions').get()?.n).toBe(1);
    archiveItem(h, 'user', item.id, false);
  }
  const retry = json(
    await mcp.call('add_version', { item_id: item.id, parent_version_id: version.id, media: { html: '<p>new' } }),
  );
  expect(retry.version).toMatchObject({ parent_version_id: version.id, num: 2 });
  expect(inventory(h).pages).toHaveLength(2);
});

test.for(['place_item', 'add_version'] as const)(
  '142/141: %s cancelled after staging does not publish or mutate',
  async (name, { h, mcp }) => {
    const { item } = await mcp.place({ html: '<p>old' });
    const before = inventory(h);
    const inspect = mediaFiles.inspectMediaFile;
    vi.spyOn(mediaFiles, 'inspectMediaFile').mockImplementationOnce(async (...args) => {
      const inspected = await inspect(...args);
      mcp.abort.abort(new Error('cancelled after staging'));
      return inspected;
    });
    const r = await mcp.call(
      name,
      { media: { html: '<p>new' }, ...(name === 'add_version' && { item_id: item.id }) },
      true,
    );
    expect(firstText(r)).toContain('cancelled after staging');
    expect(inventory(h)).toEqual(before);
    expect(h.db.prepare('SELECT count(*) AS n FROM versions').get()?.n).toBe(1);
    expect(h.db.prepare('SELECT count(*) AS n FROM items').get()?.n).toBe(1);
  },
);

test('142: cancellation stops a layer media stream before it can create a layer', async ({ h, mcp }) => {
  const bytes = await png(6, 4, 'blue');
  const { item } = await mcp.place(embedded(bytes));
  const before = inventory(h);
  const stream = Readable.from(
    (async function* () {
      yield bytes.subarray(0, 4);
      mcp.abort.abort();
      yield bytes.subarray(4);
    })(),
  );
  vi.spyOn(remote, 'download').mockResolvedValueOnce({ stream, name: 'layer.png', mime: 'image/png' });
  await mcp.call(
    'add_layer',
    { item_id: item.id, image: { url: 'https://example.org/layer.png' }, name: 'candidate' },
    true,
  );
  expect(stream.destroyed).toBe(true);
  expect(inventory(h)).toEqual(before);
  expect(h.db.prepare('SELECT count(*) AS n FROM image_layers').get()?.n).toBe(0);
});

test('110/150: HTML and Markdown round once to positive design pixels, including on deduplicated versions', async ({
  h,
  mcp,
}) => {
  for (const media of [{ html: '<p>test' }, { markdown: 'test' }]) {
    const { item, version } = await mcp.place(media, { w: 80.7, h: 0.2, x: -8.75, y: 2.125 });
    expect(item).toMatchObject({ w: 81, h: 1, x: -8.75, y: 2.125 });
    expect(version).toMatchObject({ width: 81, height: 1 });
    expect(fileRecord(h, version.blob_sha)).toMatchObject({ width: 81, height: 1 });
    const added = json(await mcp.call('add_version', { item_id: item.id, media, w: 0.2, h: 14.5 }));
    expect(added.version).toMatchObject({ blob_sha: version.blob_sha, width: 1, height: 15 });
  }
  const before = inventory(h);
  const download = vi.spyOn(remote, 'download').mockRejectedValue(Error('unexpected download'));
  const remoteMedia = { url: 'https://example.org/doc.html' };
  for (const size of [0, -1, Infinity, Number.MAX_SAFE_INTEGER + 1])
    await expect(importMedia(h, remoteMedia, undefined, size)).rejects.toThrow();
  await mcp.call('place_item', { media: remoteMedia, h: -1 }, true);
  expect(download).not.toHaveBeenCalled();
  expect(inventory(h)).toEqual(before);
});

test('150: regular canvas placement and updates keep fractional world coordinates and dimensions', async ({ mcp }) => {
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'white' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const { item, version } = await mcp.place(embedded(bytes, 'image/jpeg'), { w: 8.5, x: -0.4, y: 3.12 });
  expect(item).toMatchObject({ w: 8.5, h: 17, x: -0.4, y: 3.12 });
  expect(version).toMatchObject({ width: 40, height: 20 });
  const updated = json(await mcp.call('update_item', { item_id: item.id, w: 7.9, h: 12.5 }));
  expect(updated).toMatchObject({ w: 7.9, h: 12.5 });
});

test('145: the original basename survives ASCII naming and SHA reuse; an explicit title wins', async ({ h, mcp }) => {
  const bytes = await png(4, 3, 'white');
  const originalName = '白色的花.png';
  const path = join(h.dir, originalName);
  writeFileSync(path, bytes);
  const imported = await importMedia(h, { path });
  expect(imported.originalName).toBe(originalName);
  expect(imported.file.rel_path).toBe('images/image_v1.png');
  expect((await mcp.place({ path })).item.data_json.name).toBe(originalName);
  expect((await mcp.place({ path }, { title: '  草稿  ' })).item.data_json.name).toBe('草稿');
  vi.spyOn(remote, 'download').mockResolvedValueOnce({
    stream: Readable.from([bytes]),
    name: '雪.png',
    mime: 'image/png',
  });
  const url = await mcp.place({ url: 'https://example.org/art.png' });
  expect(url.item.data_json.name).toBe('雪.png');
  expect(url.version.blob_sha).toBe(imported.file.sha);
  expect((await mcp.place(embedded(bytes))).item.data_json.name).toBe('圖片');
});

test('149: mixed-case, parameterized base64 HTML reaches the same HTML importer and keeps supplied CSP and sizes', async ({
  h,
  mcp,
}) => {
  const html = '<p>星空</p>';
  const args = { w: 25, h: 13, csp_domains: ['https://example.org'] };
  const inline = await mcp.place({ html }, args);
  const page = await mcp.place(embedded(Buffer.from(html), ' Text/HTML ; Charset=UTF-8 '), args);
  expect(page.version).toMatchObject({
    blob_sha: inline.version.blob_sha,
    mime: 'text/html',
    width: 25,
    height: 13,
    media_json: { csp_domains: args.csp_domains },
  });
  expect(inventory(h).pages).toHaveLength(1);
  await mcp.call('place_item', { media: embedded(Buffer.from(html), 'text/htmlish') }, true);
});

test('144: cropped, resized HTML, Markdown and video posters overlay only this item’s visible user ink', async ({
  h,
  mcp,
}) => {
  const poster = await png(160, 80, 'white');
  for (const media of [{ html: '<p>x' }, { markdown: 'x' }, embedded(mp4(), 'video/mp4')]) {
    const { item, version } = await mcp.place(media);
    const opts = { item_id: item.id, max_size: 40, region: { x: 0.5, y: 0.25, w: 0.5, h: 0.5 } };
    const missing = await mcp.call('view_image', { ...opts, annotations: true });
    expect(missing.content).toHaveLength(1);
    expect(json(missing)).toMatchObject({ note: '尚無預覽圖' });
    await setPoster(h, version.id, poster);
    const mark = { tool: 'pen', color: 'black', width: 14, points: [0.75, 0.5] };
    const other = createItem(h, 'user', { kind: 'image' });
    for (const [parent_id, hidden] of [
      [other.id, false],
      [item.id, true],
    ] as const)
      createItem(h, 'user', { kind: 'stroke', parent_id, hidden, data_json: { ...mark, points: [0.625, 0.5] } });
    createItem(h, 'user', { kind: 'stroke', parent_id: item.id, data_json: mark });
    for (const annotations of [true, false]) {
      const result = await mcp.call('view_image', { ...opts, annotations });
      expect(json(result).path).toBe(filePath(h, fileRecord(h, version.blob_sha)));
      const { info, data } = await sharp(imageBytes(result)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      expect(info).toMatchObject({ width: 40, height: 20 });
      const pixel = (x: number) => data[(info.width * 10 + x) * info.channels];
      expect(pixel(10)).toBeGreaterThan(240);
      if (annotations) expect(pixel(20)).toBeLessThan(30);
      else expect(pixel(20)).toBeGreaterThan(240);
    }
  }
});

test('150: both MCP import tools advertise the shared design rule, inline size hint, and placement contract', async ({
  mcp,
}) => {
  const { tools } = await mcp.client.listTools();
  for (const name of ['place_item', 'add_version']) {
    const tool = tools.find((tool) => tool.name === name)!;
    expect(tool.inputSchema.properties).toMatchObject({
      w: { type: 'number', description: expect.stringContaining('rounded') },
      h: { type: 'number', description: expect.stringContaining('rounded') },
      media: { description: expect.stringContaining('64 MiB') },
    });
  }
  for (const name of ['place_item', 'add_note']) {
    const { description } = tools.find((tool) => tool.name === name)!;
    expect(description).toContain('place_here');
    expect(description).toContain('terminal');
  }
});

test('218: add_note preserves significant Markdown whitespace but rejects a blank note', async ({ mcp }) => {
  const text = '    example\n\nend  \n';
  expect(json(await mcp.call('add_note', { text })).note.data_json.text).toBe(text);
  await mcp.call('add_note', { text: '\t \n' }, true);
});
