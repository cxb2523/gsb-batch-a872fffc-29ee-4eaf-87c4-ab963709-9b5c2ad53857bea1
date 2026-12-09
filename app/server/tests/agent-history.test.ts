import { expect } from 'vitest';
import { test } from './fixture.js';
import { scene, dropAgentColumns } from './agent-fixture.js';
import { patchItem } from '../src/db/canvas.js';
import { addNote } from '../src/db/annotations.js';
import { getItem } from '../src/db/records.js';
import { replay } from '../src/db/events.js';

test('Ctrl+Z skips agents; per-step revert and reapply survive a new user branch', async ({ f }) => {
  const { id, h, sub } = await scene(f),
    p = { id };
  const user = await f.success('createItem', p, { kind: 'image', data_json: { name: '背景' } });
  await f.success('patchItem', { id, item_id: user.id }, { x: 3, rev: user.rev });
  const { note } = addNote(h, sub, { text: '改亮一點' });
  expect(note).toMatchObject({ owner: sub, new_by: sub });
  const rows = await f.success('listHistory', p);
  expect(rows.map((r) => r.summary)).toEqual(['加入備註「改亮一點」', '移動了「背景」', '放了「背景」']);
  expect(await f.success('listHistory', p, undefined, `?before=${rows[0].id}&limit=1`)).toEqual([rows[1]]);
  await f.success('undo', p);
  expect(getItem(h.db, id, user.id).x).toBe(0);
  expect(getItem(h.db, id, note.id).archived_at).toBeNull();
  await f.success('redo', p);
  expect(getItem(h.db, id, user.id).x).toBe(3);
  const history = { id, history_id: rows[0].id };
  await f.success('revert', history);
  expect(getItem(h.db, id, note.id).archived_at).toBeTruthy();
  await f.success('undo', p);
  await f.success('createItem', p, { kind: 'image' });
  expect((await f.success('redo', p)).applied).toBe(false);
  expect((await f.success('listHistory', p)).find((r) => r.id === rows[0].id)?.applied).toBe(false);
  await f.success('reapply', history);
  expect(getItem(h.db, id, note.id).archived_at).toBeNull();
  const events = replay(h, 0).filter((e) => e.type === 'history.updated');
  expect(events.at(-1)?.payload).toEqual(rows[0]);
});

test('undo, revert and reapply refuse a later applied change, naming its agent and item', async ({ f }) => {
  const { id, h, actor } = await scene(f);
  const item = await f.success('createItem', { id }, { kind: 'note', data_json: { name: '立繪' } });
  const [userStep] = await f.success('listHistory', { id });
  patchItem(h, actor, item.id, { x: 160 });
  const [agentStep] = await f.success('listHistory', { id });
  for (const name of ['undo', 'revert'] as const) {
    const response = await f.call(name, { id, history_id: userStep.id });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      reason: '這一步之後 畫師 改過「立繪」，請先復原那一步',
      conflict_id: agentStep.id,
    });
  }
  await f.success('revert', { id, history_id: agentStep.id });
  patchItem(h, actor, item.id, { x: 48 });
  expect((await f.call('reapply', { id, history_id: agentStep.id })).statusCode).toBe(409);
  expect(getItem(h.db, id, item.id).x).toBe(48);
});

test('v5 history derives item ids from legacy object and array operations and still undoes', async ({ f }) => {
  const { id } = await f.success('createWork', {}, {}),
    h = f.works.get(id);
  const a = await f.success('createItem', { id }, { kind: 'image' });
  const b = await f.success('createItem', { id }, { kind: 'image' });
  const rows = await f.success('listHistory', { id });
  h.db
    .prepare('UPDATE history SET forward_json=?,inverse_json=? WHERE id=?')
    .run(
      JSON.stringify({ id: a.id, changes: { archived_at: null } }),
      JSON.stringify({ id: a.id, changes: { archived_at: a.created_at } }),
      rows[1].id,
    );
  h.db.exec(`${dropAgentColumns} DELETE FROM schema_version WHERE version=6;`);
  h.close();
  const migrated = await f.success('listHistory', { id });
  expect(migrated.map((r) => [r.item_ids, r.summary])).toEqual([
    [[b.id], ''],
    [[a.id], ''],
  ]);
  await f.success('undo', { id });
  await f.success('undo', { id });
  expect((await f.success('getWork', { id })).items).toEqual([]);
  await f.success('redo', { id });
  expect((await f.success('getWork', { id })).items.map((i) => i.id)).toEqual([a.id]);
});
