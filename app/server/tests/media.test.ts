import { expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test as it, type TestEnv } from './fixture.js';
import { conversation, png, screenshot } from './discussion-fixture.js';
import { connect, json, firstText } from './mcp-fixture.js';
import { mp4, webm } from './video-fixture.js';
import { inspectMedia } from '../src/blobs/media.js';
import * as remote from '../src/blobs/download.js';
async function video(f: TestEnv, id: string) {
  const r = await f.upload(id, mp4(), 'scene.mp4');
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
for (const [type, bytes] of [
  ['mp4', mp4],
  ['webm', webm],
] as const) {
  it(`parses ${type} dimensions and duration from container metadata`, async () => {
    expect(await inspectMedia(bytes())).toEqual({
      mime: `video/${type}`,
      width: 640,
      height: 360,
      media_json: { duration_sec: 2.5 },
    });
  });
  it(`REST upload detects ${type} video without relying on its filename`, async ({ f }) => {
    const { id } = await f.success('createWork', {}, {});
    const res = await f.upload(id, bytes(), 'misc.bin');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      item: { kind: 'video' },
      version: { mime: `video/${type}`, width: 640, height: 360, media_json: { duration_sec: 2.5 } },
    });
  });
  it(`MCP places ${type} by path and creates a new video version from base64`, async ({ f }) => {
    const { id, agent } = await conversation(f),
      { call } = await connect(f, id, agent.id);
    const path = join(f.dir, `v.${type}`);
    await writeFile(path, bytes());
    const { item } = json(await call('place_item', { media: { path } }));
    const next = json(
      await call('add_version', {
        item_id: item.id,
        media: { base64: bytes().toString('base64'), mime: `video/${type}` },
      }),
    );
    expect(next.version).toMatchObject({ num: 2, mime: `video/${type}`, media_json: { duration_sec: 2.5 } });
  });
}
for (const [name, mime, bytes, duration_sec] of [
  ['WebM without Duration', 'video/webm', webm({ hasDuration: false }), null],
  ['fragmented MP4 with mehd v0', 'video/mp4', mp4({ duration: 0, fragmentDuration: 3750 }), 3.75],
  [
    'fragmented MP4 with mehd v1',
    'video/mp4',
    mp4({ duration: 0, fragmentDuration: 2 ** 32 + 500, wide: true }),
    (2 ** 32 + 500) / 1000,
  ],
  ['MP4 without a usable duration', 'video/mp4', mp4({ duration: 0 }), null],
] as const) {
  it(`accepts ${name} and persists its duration`, async ({ f }) => {
    const { id } = await f.success('createWork', {}, {});
    const res = await f.upload(id, bytes, 'clip');
    expect(res.statusCode, res.body).toBe(200);
    expect((await f.success('getWork', { id })).items[0]).toMatchObject({
      kind: 'video',
      current_version: { mime, width: 640, height: 360, media_json: { duration_sec } },
    });
  });
}
it('rejects AVI input with the supported video formats', async () => {
  await expect(inspectMedia(Buffer.from('RIFF0000AVI '))).rejects.toThrow('影片請用 MP4 或 WebM');
});
it('rejects incomplete MP4 metadata with a dimensions error', async () => {
  await expect(inspectMedia(mp4().subarray(0, 28))).rejects.toThrow('讀不出影片的尺寸');
});
it('rejects an EBML document whose DocType is not webm', async () => {
  const bad = webm();
  bad.write('xxxx', bad.indexOf('webm'));
  await expect(inspectMedia(bad)).rejects.toThrow('影片請用 MP4 或 WebM');
});
it('streams the exact requested video bytes and returns HTTP 206', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {}),
    { version } = await video(f, id);
  const data = mp4();
  const url = `/api/works/${id}/blobs/${version.blob_sha}`;
  for (const [range, start, end] of [
    ['bytes=3-7', 3, 7],
    ['bytes=-9', data.length - 9, data.length - 1],
    ['bytes=10-', 10, data.length - 1],
  ] as const) {
    const res = await f.inject({ url, headers: { range } });
    expect(res.statusCode).toBe(206);
    expect(res.headers).toMatchObject({
      'accept-ranges': 'bytes',
      'content-range': `bytes ${start}-${end}/${data.length}`,
    });
    expect(res.rawPayload).toEqual(data.subarray(start, end + 1));
  }
  expect((await f.inject({ url, headers: { range: 'bytes=999999-' } })).statusCode).toBe(416);
  expect((await f.call('getThumb', { id, sha: version.blob_sha, size: 320 })).statusCode).toBe(404);
});
it('places a captured PNG at source canvas width and frame aspect ratio without resizing the stored image', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {}),
    { item: source, version } = await video(f, id);
  const item = await f.success(
    'patchItem',
    { id, item_id: source.id },
    { rev: source.rev, x: 32, y: 24, w: 480, h: 270 },
  );
  const bytes = await png(832, 1216, 'red');
  const capture = await f.upload(id, bytes, 'frame.png', 'clipboard', {
    source_version_id: version.id,
    at_sec: '1.25',
  });
  expect(capture.statusCode, capture.body).toBe(200);
  const frame = capture.json();
  expect(frame.item).toMatchObject({
    kind: 'image',
    x: item.x + item.w + 24,
    y: item.y,
    w: 480,
    h: (1216 * 480) / 832,
    data_json: { name: 'scene.mp4 定格' },
  });
  expect(frame.version).toMatchObject({ width: 832, height: 1216 });
  expect((await f.call('getBlob', { id, sha: frame.version.blob_sha })).rawPayload).toEqual(bytes);
  expect(frame.version.gen_meta_json).toEqual({ frame_from: { kind: 'video', at_sec: 1.25 } });
  expect(
    f.works
      .get(id)
      .db.prepare('SELECT relation,source_version_id FROM lineage WHERE child_version_id=?')
      .get(frame.version.id),
  ).toMatchObject({ relation: 'frame_from', source_version_id: version.id });
});
it('rejects video add_layer before loading the candidate', async ({ f }) => {
  const { id, agent } = await conversation(f),
    { call } = await connect(f, id, agent.id),
    { item } = await video(f, id);
  expect(firstText(await call('add_layer', { item_id: item.id, image: { path: 'missing' }, name: 'bad' }, true))).toBe(
    '這種媒體不能加圖層',
  );
});
it('get_feedback returns the captured video path and time after a cross-media version change', async ({ f }) => {
  const { id, agent, body } = await conversation(f),
    { call } = await connect(f, id, agent.id),
    { item, version } = await video(f, id);
  await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'area',
          item_id: item.id,
          images: [{ item_id: item.id, version_id: version.id }],
          world_rect_json: { x: 1, y: 2, w: 50, h: 40 },
          screenshot: await screenshot(),
          context: { time_sec: 1.25 },
        },
      ],
    },
  );
  const next = json(await call('add_version', { item_id: item.id, media: { html: '<p>new</p>' } }));
  expect(next.item.kind).toBe('html');
  const details = await call('get_feedback');
  const selection = details.content
    .filter((c) => c.type === 'text')
    .map((c) => JSON.parse(c.text))
    .find((o) => o.media);
  expect(selection.media).toMatchObject({ kind: 'video', mime: 'video/mp4', time_sec: 1.25 });
  expect(selection.media.path).toMatch(/scene_v1\.mp4$/);
  const pick = await f.success(
    'patchItem',
    { id, item_id: item.id },
    { rev: next.item.rev, current_version_id: version.id },
  );
  expect(pick.kind).toBe('video');
  await f.success('undo', { id });
  expect((await f.success('getWork', { id })).items[0].kind).toBe('html');
});
it('MCP uses the checked URL stream for placement and new versions', async ({ f }) => {
  const { id, agent } = await conversation(f),
    { call } = await connect(f, id, agent.id);
  const media = { url: 'https://example.org/movie.mp4' };
  const spy = vi.spyOn(remote, 'download').mockImplementation(async () => ({
    stream: Readable.from([mp4()]),
    name: 'movie.mp4',
    mime: 'application/octet-stream',
  }));
  try {
    const { item } = json(await call('place_item', { media }));
    const { version } = json(await call('add_version', { item_id: item.id, media }));
    expect(version).toMatchObject({ mime: 'video/mp4', num: 2, gen_meta_json: { source_url: media.url } });
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    spy.mockRestore();
  }
});
