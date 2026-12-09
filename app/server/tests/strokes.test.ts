import { expect } from 'vitest';
import { ulid } from 'ulid';
import { test } from './fixture.js';
import { conversation, screenshot, uploadImage } from './discussion-fixture.js';
import { mp4 } from './video-fixture.js';
import { addMarks } from '../src/db/annotations.js';

const data = { tool: 'ellipse', width: 2, color: '#f00', points: [0.2, 0.25, 0.8, 1] };
test('image and annotations archive, undo, redo and restore as one history entry', async ({ f }) => {
  const { id, body } = await conversation(f);
  const { item: image } = await uploadImage(f, id, '圖.png');
  const child = () => f.success('createItem', { id }, { kind: 'stroke', parent_id: image.id, data_json: data });
  const stroke = await child(),
    other = await child();
  const early = await child();
  await f.success('archiveItem', { id, item_id: early.id });
  const { selections } = await f.success(
    'createMessage',
    { id },
    {
      ...body,
      selections: [
        {
          kind: 'element',
          images: [{ item_id: image.id, version_id: image.current_version_id }],
          item_id: stroke.id,
          world_rect_json: { x: 10, y: 22, w: 6, h: 4 },
          screenshot: await screenshot(),
        },
      ],
    },
  );
  expect(selections[0]).toMatchObject({ item_id: stroke.id, version_id: null, norm_rect_json: null });
  expect(selections[0].image_refs_json).toHaveLength(1);
  const p = { id, item_id: image.id };
  const ids = async () => (await f.success('getWork', { id })).items.map((item) => item.id).sort();
  const historySize = () => Number(f.works.get(id).db.prepare('SELECT COUNT(*) n FROM history').get()?.n);
  const count = historySize();
  const expected = [image.id, stroke.id, other.id].sort();
  await f.success('archiveItem', p);
  expect(historySize()).toBe(count + 1);
  expect(await ids()).toEqual([]);
  expect((await f.call('restoreItem', { id, item_id: stroke.id })).statusCode).toBe(409);
  f.works.get(id).close();
  await f.success('undo', { id });
  expect(await ids()).toEqual(expected);
  await f.success('redo', { id });
  expect(await ids()).toEqual([]);
  await f.success('restoreItem', p);
  expect(await ids()).toEqual(expected);
  await f.success('undo', { id });
  expect(await ids()).toEqual([]);
});

test('invalid stroke data and missing, foreign, archived or unsupported parents rejected on create and patch', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const { id: other } = await f.success('createWork', {}, {});
  const { id: foreign } = await f.success('createItem', { id: other }, { kind: 'image' });
  const image = await f.success('createItem', { id }, { kind: 'image' });
  const note = await f.success('createItem', { id }, { kind: 'note' });
  const archived = await f.success('createItem', { id }, { kind: 'image' });
  await f.success('archiveItem', { id, item_id: archived.id });
  const fields = { kind: 'stroke', data_json: data, parent_id: image.id };
  const stroke = await f.success('createItem', { id }, fields);
  const p = { id, item_id: stroke.id };
  const group = await f.success('createItem', { id }, { kind: 'group' });
  const otherStroke = await f.success('createItem', { id }, fields);
  for (const parent_id of [null, ulid(), note.id, group.id, otherStroke.id, foreign, archived.id]) {
    expect((await f.call('createItem', { id }, { ...fields, parent_id })).statusCode).toBe(400);
    expect((await f.call('patchItem', p, { rev: stroke.rev, parent_id })).statusCode).toBe(400);
  }
  for (const data_json of [
    { ...data, points: [1.1, 1] },
    { ...data, width: 0 },
    { ...data, tool: 'text' },
  ]) {
    expect((await f.call('createItem', { id }, { ...fields, data_json })).statusCode).toBe(400);
    expect((await f.call('patchItem', p, { rev: stroke.rev, data_json })).statusCode).toBe(400);
  }
  const moved = await f.success('patchItem', p, {
    rev: stroke.rev,
    data_json: { ...data, tool: 'text', text: '調亮' },
  });
  expect(moved.data_json.text).toBe('調亮');
});

for (const [filename, bytes, kind] of [
  ['page.html', Buffer.from('<p>Page</p>'), 'html'],
  ['clip.mp4', mp4(), 'video'],
] as const) {
  test(`allows user strokes on ${kind} objects`, async ({ f }) => {
    const { id } = await f.success('createWork', {}, {});
    const res = await f.upload(id, bytes, filename);
    expect(res.statusCode, res.body).toBe(200);
    const { item } = res.json();
    expect(item.kind).toBe(kind);
    const stroke = await f.success('createItem', { id }, { kind: 'stroke', parent_id: item.id, data_json: data });
    expect(stroke.parent_id).toBe(item.id);
  });

  test(`allows agent marks on ${kind} objects`, async ({ f }) => {
    const { id, agent } = await conversation(f);
    const res = await f.upload(id, bytes, filename);
    expect(res.statusCode, res.body).toBe(200);
    const { item } = res.json();
    expect(item.kind).toBe(kind);
    const result = addMarks(f.works.get(id), `agent:${agent.id}`, item.id, [{ tool: 'ellipse', points: data.points }]);
    expect(result.strokes[0].parent_id).toBe(item.id);
  });
}
