import { expect } from 'vitest';
import { test } from './fixture.js';
import { conversation } from './discussion-fixture.js';
import { connect, json } from './mcp-fixture.js';

test('MCP note width, fixed height and font size survive a fresh snapshot without losing Markdown or target', async ({
  f,
}) => {
  const { id, agent } = await conversation(f);
  const target = await f.success('createItem', { id }, { kind: 'image' });
  const { call } = await connect(f, id, agent.id);
  const text = '# Heading\n\n| a | b |\n|---|---|\n| 1 | 2 |';
  const { note } = json(await call('add_note', { text, w: 400, font_size: 200, item_id: target.id }));
  const data = { text, target_item_id: target.id, note_size: 'width', font_size: 200 };
  expect(note).toMatchObject({ w: 400, data_json: data });
  const change = async (fields: Record<string, unknown>) =>
    json(await call('update_item', { item_id: note.id, ...fields }));
  expect(await change({ font_size: 6 })).toMatchObject({ w: 400, data_json: { ...data, font_size: 6 } });
  expect(await change({ font_size: 400 })).toMatchObject({ w: 400, data_json: { ...data, font_size: 400 } });
  expect(await change({ h: 300 })).toMatchObject({ h: 300, data_json: { note_size: 'fixed' } });
  await change({ w: 320, title: '草稿' });
  expect((await f.success('getWork', { id })).items.find((t) => t.id === note.id)).toMatchObject({
    w: 320,
    h: 300,
    data_json: { ...data, note_size: 'fixed', font_size: 400, name: '草稿' },
  });
  const old = json(await call('add_note', { text })).note;
  expect(old.data_json).toEqual({ text });
  expect(json(await call('update_item', { item_id: old.id, w: 400 })).data_json).toEqual({ text, note_size: 'width' });
  for (const fields of [{ w: 79 }, { font_size: 401 }, { font_size: 5 }])
    await call('add_note', { text, ...fields }, true);
  for (const fields of [{ h: 31 }, { w: 79 }, { font_size: 401 }, { font_size: 12.5 }])
    await call('update_item', { item_id: note.id, ...fields }, true);
  await call('update_item', { item_id: target.id, font_size: 24 }, true);
});

test('one user undo per note resize and font edit; fresh work snapshots restore automatic sizing', async ({ f }) => {
  const { id, agent } = await conversation(f);
  const { call } = await connect(f, id, agent.id);
  const note = json(await call('add_note', { text: '**Sketch**' })).note;
  const params = { id, item_id: note.id };
  const snapshot = async () => (await f.success('getWork', { id })).items.find((t) => t.id === note.id)!;
  const resized = await f.success('patchItem', params, { rev: note.rev, w: 400, h: 300 });
  const styled = await f.success('patchItem', params, {
    rev: resized.rev,
    data_json: { ...resized.data_json, font_size: 200 },
  });
  expect(
    (await f.call('patchItem', params, { rev: styled.rev, data_json: { ...styled.data_json, font_size: 401 } }))
      .statusCode,
  ).toBe(400);
  // Discard the SQLite connection before fetching the snapshot a refreshed page would request.
  f.works.get(id).close();
  const saved = await snapshot();
  expect(saved).toMatchObject({ w: 400, h: 300 });
  expect(saved.data_json).toEqual({ ...note.data_json, note_size: 'fixed', font_size: 200 });
  await f.success('undo', { id });
  const previous = await snapshot();
  expect(previous).toMatchObject({ w: 400, h: 300 });
  expect(previous.data_json).toEqual({ ...note.data_json, note_size: 'fixed' });
  await f.success('undo', { id });
  const restored = await snapshot();
  expect(restored).toMatchObject({ w: note.w, h: note.h });
  expect(restored.data_json).toEqual(note.data_json);
});
