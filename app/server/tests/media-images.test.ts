import { crc32, deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, vi } from 'vitest';
import sharp from 'sharp';
import { test as it, type TestEnv } from './fixture.js';
import { conversation, screenshot } from './discussion-fixture.js';
import { connect, json, firstText } from './mcp-fixture.js';
import * as remote from '../src/blobs/download.js';
function chunk(name: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(name), data]),
    len = Buffer.alloc(4),
    crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function apng() {
  const control = (seq: number) => {
    const b = Buffer.alloc(26);
    b.writeUInt32BE(seq);
    b.writeUInt32BE(1, 4);
    b.writeUInt32BE(1, 8);
    return chunk('fcTL', b);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000001000000010806000000', 'hex')),
    chunk('acTL', Buffer.from('0000000200000000', 'hex')),
    control(0),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    control(1),
    chunk('fdAT', Buffer.concat([Buffer.from([0, 0, 0, 2]), deflateSync(Buffer.from([0, 0, 0, 255, 255]))])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const svg = Buffer.from(
  '\ufeff<?xml version="1.0"?>\n<!-- drawing --><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="-10 20 240 160"><rect width="20" height="20"/></svg>',
);
function animation(format: 'gif' | 'webp') {
  return sharp(Buffer.from([255, 0, 0, 0, 0, 255]), { raw: { width: 1, height: 2, pageHeight: 1, channels: 3 } })
    .toFormat(format, { delay: [100, 100] })
    .toBuffer();
}
const cases = [
  { name: 'APNG', filename: 'still.png', bytes: apng, mime: 'image/png', kind: 'image', meta: null },
  { name: 'SVG', filename: 'logo.dat', bytes: () => svg, mime: 'image/svg+xml', kind: 'svg', meta: null },
  {
    name: 'animated GIF',
    filename: 'clip.gif',
    bytes: () => animation('gif'),
    mime: 'image/gif',
    kind: 'animated',
    meta: { frames: 2 },
  },
  {
    name: 'animated WebP',
    filename: 'clip.webp',
    bytes: () => animation('webp'),
    mime: 'image/webp',
    kind: 'animated',
    meta: { frames: 2 },
  },
  {
    name: 'HTML',
    filename: 'index.htm',
    bytes: () => Buffer.from('<p>Hello</p>'),
    mime: 'text/html',
    kind: 'html',
    meta: { csp_domains: [] },
  },
] as const;
async function place(f: TestEnv, c: (typeof cases)[number]) {
  const { id, agent, body } = await conversation(f),
    { call } = await connect(f, id, agent.id);
  const path = join(f.dir, c.filename),
    bytes = await c.bytes();
  await writeFile(path, bytes);
  const media = c.kind === 'html' ? { html: bytes.toString() } : { path };
  const { item, version } = json(await call('place_item', { media, x: 0, y: 0, w: 120 }));
  return { id, item, version, call, body, bytes, path };
}
for (const c of cases) {
  it(`REST stores ${c.name} with its item kind, MIME and detected metadata`, async ({ f }) => {
    const { id } = await f.success('createWork', {}, {});
    const r = await f.upload(id, await c.bytes(), c.filename);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({
      item: { kind: c.kind === 'html' ? 'html' : 'image' },
      version: { mime: c.mime, media_json: c.meta },
    });
  });
  it(`MCP places ${c.name} and creates its next version from a checked URL`, async ({ f }) => {
    const { call, item, bytes } = await place(f, c);
    const spy = vi
      .spyOn(remote, 'download')
      .mockResolvedValueOnce({ stream: Readable.from([bytes]), name: c.filename, mime: c.mime });
    try {
      const next = json(
        await call('add_version', { item_id: item.id, media: { url: `https://example.org/${c.filename}` } }),
      );
      expect(next.version).toMatchObject({ num: 2, mime: c.mime, media_json: c.meta });
      expect(firstText(await call('list_canvas'))).toContain(`${item.id} ${c.kind} `);
    } finally {
      spy.mockRestore();
    }
  });
  if (c.kind === 'image') continue;
  it(`add_layer rejects a ${c.name} base before accessing the supplied path`, async ({ f }) => {
    const { call, item } = await place(f, c);
    expect(
      firstText(await call('add_layer', { item_id: item.id, name: 'bad', image: { path: 'missing' } }, true)),
    ).toBe('這種媒體不能加圖層');
  });
  it(`view_image returns the expected preview for ${c.name} and releases its source`, async ({ f }) => {
    const { call, item } = await place(f, c);
    const view = await call('view_image', { item_id: item.id });
    expect(json(view)).toMatchObject({ kind: c.kind, path: expect.any(String) });
    if (c.kind === 'svg') expect(view.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    if (c.kind === 'animated') expect(json(view)).toMatchObject({ frame: 0, frames: 2 });
    if (c.kind === 'html') expect(view.content).toHaveLength(1);
  });
  it(`get_feedback returns ${c.name} coordinates from the captured version`, async ({ f }) => {
    const { call, id, body, item, version } = await place(f, c);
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
            world_rect_json: { x: item.w / 4, y: item.h / 4, w: item.w / 2, h: item.h / 2 },
            screenshot: await screenshot(),
            ...(c.kind === 'animated' ? { context: { frame: 1 } } : {}),
          },
        ],
      },
    );
    const feedback = await call('get_feedback');
    const saved = feedback.content
      .filter((e) => e.type === 'text')
      .map((e) => JSON.parse(e.text))
      .find((o) => o.selection_id === msg.selections[0].id);
    expect(saved.media).toMatchObject({ kind: c.kind, mime: c.mime });
    if (c.kind === 'html')
      expect(saved.media).toMatchObject({
        index_path: join(saved.media.path, 'index.html'),
        page_rect: { x: 30, y: 200, w: 60, h: 400 },
      });
    if (c.kind === 'svg') expect(saved.media.viewbox_rect).toEqual({ x: 50, y: 60, w: 120, h: 80 });
    if (c.kind === 'animated') expect(saved.media.frame).toBe(1);
  });
}
