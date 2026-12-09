import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Selection } from '@sakkan/shared';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { download } from '../src/blobs/download.js';
import { inspectMedia } from '../src/blobs/media.js';
import { stageFile } from '../src/blobs/stage.js';
import { putFile, Thumbnails } from '../src/blobs/store.js';
import { placeItem } from '../src/db/canvas.js';
import { selectionMedia } from '../src/db/selection-media.js';

const network = vi.hoisted(() => ({ request: vi.fn(), lookup: vi.fn() }));
vi.mock('node:http', async (original) => ({
  ...(await original<typeof import('node:http')>()),
  request: network.request,
}));
vi.mock('node:dns/promises', async (original) => ({
  ...(await original<typeof import('node:dns/promises')>()),
  lookup: network.lookup,
}));

const it = test.extend<{ h: WorkHandle }>({
  h: async ({}, use) => {
    const parent = process.env.SAKKAN_TEST_TMP ?? tmpdir();
    await mkdir(parent, { recursive: true });
    const dir = await mkdtemp(join(parent, 'audit-12-'));
    const works = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: dir });
    try {
      await use(works.get(works.create().id));
    } finally {
      works.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
});

async function store(h: WorkHandle, bytes: Buffer, filename: string) {
  return putFile(h, { stream: Readable.from([bytes]), filename }, { kind: 'upload', original: filename });
}
const norm = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
function selection(h: WorkHandle, { id, item_id }: { id: string; item_id: string }) {
  const s: Selection = {
    id,
    item_id,
    version_id: id,
    message_id: id,
    kind: 'area',
    item_title: null,
    version_num: 1,
    screenshot_blob: 'a'.repeat(64),
    image_refs_json: [],
    world_rect_json: norm,
    norm_rect_json: norm,
  };
  return selectionMedia(h, s);
}

it.for([
  ['', 200, 100, [-10, 45, 100, 50]], // default xMidYMid meet
  ['xMinYMax meet', 200, 100, [40, 45, 100, 50]],
  ['xMaxYMin', 200, 100, [-60, 45, 100, 50]],
  ['xMidYMax meet', 100, 200, [15, -30, 50, 100]],
  ['xMinYMin slice', 200, 100, [15, 32.5, 50, 25]],
  ['xMidYMid slice', 200, 100, [15, 57.5, 50, 25]],
  ['xMaxYMax slice', 200, 100, [15, 82.5, 50, 25]],
  ['xMaxYMin slice', 100, 200, [52.5, 45, 25, 50]],
  ['none', 200, 100, [15, 45, 50, 50]],
] as const)(
  '072: inverse-projects %s in a %d × %d SVG viewport',
  async ([aspect, width, height, [x, y, w, h]], { h: work }) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" data-label="a > b" width="${width}" height="${height}"
    viewBox="-10,20 100 100" ${aspect ? `preserveAspectRatio='${aspect}'` : ''}><rect width="10" height="10"/></svg>`;
    const { file } = await store(work, Buffer.from(svg), 'selection.svg');
    const { version } = placeItem(work, 'user', file);
    expect(selection(work, version)).toMatchObject({ viewbox_rect: { x, y, w, h } });
  },
);

it('079: old web selections prefer the captured version and use stored bundle dimensions only when reliable', async ({
  h,
}) => {
  const { file } = await store(h, Buffer.from('<p>Hello</p>'), 'index.html');
  const { version } = placeItem(h, 'user', file, { design: { width: 400, height: 200 } });
  const change = h.db.prepare('UPDATE versions SET width=?,height=? WHERE id=?');
  expect(selection(h, version)).toMatchObject({ page_rect: { x: 100, y: 50, w: 200, h: 100 } });
  for (const width of [file.width, null]) {
    change.run(width, null, version.id);
    expect(selection(h, version)).toMatchObject({ page_rect: { x: 320, y: 200, w: 640, h: 400 } });
  }
  change.run(400, null, version.id);
  expect(selection(h, version)).toMatchObject({ page_rect: null });
  change.run(null, null, version.id);
  h.db.prepare('UPDATE files SET height=0 WHERE sha=?').run(file.sha);
  expect(selection(h, version)).toMatchObject({ page_rect: null });
});

function movie(version: number, angle: 0 | 90 | 180 | 270) {
  const box = (name: string, payload: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(payload.length + 8);
    header.write(name, 4);
    return Buffer.concat([header, payload]);
  };
  const t = Buffer.alloc(version ? 96 : 84);
  t[0] = version;
  const start = version ? 52 : 40;
  const [a, b, c, d] = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0], 180: [-1, 0, 0, -1], 270: [0, -1, 1, 0] }[angle];
  // Zero perspective terms, arbitrary translation.
  [a, b, 0, c, d, 0, 120, 180].forEach((v, i) => t.writeInt32BE(v * 65536, start + i * 4));
  t.writeInt32BE(1 << 30, start + 32);
  t.writeUInt32BE(640 * 65536, start + 36);
  t.writeUInt32BE(360 * 65536, start + 40);
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('trak', box('tkhd', t)))]);
}

it('107: EXIF-aware size for placement agrees with the rotated thumbnail; version and original retain raw pixels', async ({
  h,
}) => {
  const raw = sharp({ create: { width: 12, height: 8, channels: 3, background: 'red' } });
  const thumbs = new Thumbnails(h.dir);
  for (const orientation of [2, 5, 6, 7, 8]) {
    const bytes = await raw.clone().withMetadata({ orientation }).jpeg().toBuffer();
    const { file, meta } = await store(h, bytes, 'photo.jpg');
    const design = meta.displaySize ?? meta;
    const { item, version } = placeItem(h, 'user', file, { design });
    const thumb = await sharp(await thumbs.get(h, file, 320)).metadata();
    expect([item.w, item.h]).toEqual([thumb.width, thumb.height]);
    expect([version.width, version.height]).toEqual([12, 8]);
  }
});

it('108/D10: tkhd v0/v1 keep raw pixels and supply the presentation dimensions for quarter turns', async () => {
  for (const v of [0, 1])
    for (const angle of [0, 90, 180, 270] as const) {
      const meta = await inspectMedia(movie(v, angle));
      expect([meta.width, meta.height]).toEqual([640, 360]);
      const design = meta.displaySize ?? meta;
      expect([design.width, design.height]).toEqual(angle % 180 ? [360, 640] : [640, 360]);
    }
});

it('108/D10: a portrait movie and a captured PNG have matching card proportions without changing either version', async ({
  h,
}) => {
  const { file, meta } = await store(h, movie(1, 90), 'phone.mp4');
  const source = placeItem(h, 'user', file, { design: meta.displaySize ?? meta, w: 180, media_json: meta.media_json });
  expect(source.item).toMatchObject({ w: 180, h: 320 });
  expect(source.version).toMatchObject({ width: 640, height: 360 });
  const png = await sharp({ create: { width: 36, height: 64, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const frame = placeItem(h, 'user', (await store(h, png, 'still.png')).file, { source_version_id: source.version.id });
  expect(frame.item).toMatchObject({ w: 180, h: 320 });
  expect(frame.version).toMatchObject({ width: 36, height: 64 });
});

function remote(sendHeaders = true) {
  const stream = new PassThrough();
  const response = Object.assign(stream, {
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    setTimeout: vi.fn((_ms: number, cb: () => void) => stream.once('timeout', cb)),
  });
  const req = Object.assign(new EventEmitter(), {
    end: () => {
      if (sendHeaders) req.emit('response', response);
    },
    destroy: vi.fn((error: Error) => {
      req.emit('error', error);
      req.emit('close');
    }),
  });
  network.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  network.request.mockReturnValue(req);
  return { req, response };
}

describe('105: remote import timeouts', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  const url = 'http://example.org/art.png';
  it('retains a deadline while waiting for the response headers', async () => {
    vi.useFakeTimers();
    const { req } = remote(false);
    const rejected = expect(download(url)).rejects.toMatchObject({ statusCode: 400 });
    await vi.advanceTimersByTimeAsync(14999);
    expect(req.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
  });
  it('returns a live stream past 15 seconds while data arrives and handles the socket idle event', async () => {
    vi.useFakeTimers();
    const { response, req } = remote();
    const { stream, name } = await download(url);
    expect(name).toBe('art.png');
    expect(response.setTimeout).toHaveBeenCalledWith(15000, expect.any(Function));
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    for (const c of ['a', 'b', 'c']) {
      await vi.advanceTimersByTimeAsync(10000);
      response.write(c);
    }
    expect(Buffer.concat(chunks).toString()).toBe('abc');
    expect(req.destroy).not.toHaveBeenCalled();
    const error = new Promise<Error>((resolve) => stream.once('error', resolve));
    response.emit('timeout');
    expect(await error).toHaveProperty('message', '圖片下載逾時');
    expect(stream.destroyed).toBe(true);
  });
  it('keeps streaming through the existing byte-count limit', async ({ h }) => {
    const { response } = remote();
    const { stream } = await download(url);
    const rejected = expect(stageFile(stream, join(h.dir, 'bounded-download'), 4)).rejects.toMatchObject({
      statusCode: 413,
    });
    response.end('12345');
    await rejected;
  });
});
