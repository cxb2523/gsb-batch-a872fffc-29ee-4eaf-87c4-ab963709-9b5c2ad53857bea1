import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import sharp from 'sharp';
import { DEFAULT_BACKGROUND, imageBackground, rest } from '@sakkan/shared';
import { replay } from '../src/db/events.js';
import { dropAgentColumns } from './agent-fixture.js';
import { test } from './fixture.js';

test('background migration: list old works read-only, migrate on open, replay old work events', async ({ f }) => {
  const w = await f.success('createWork', {}, {});
  const h = f.works.get(w.id);
  await f.success('patchWork', { id: w.id }, { title: '舊作品' });
  h.db.exec(`${dropAgentColumns} ALTER TABLE works DROP COLUMN background_json;
    UPDATE events SET payload_json=json_remove(payload_json,'$.background_json');
    DROP TABLE message_keys;
    ALTER TABLE selections DROP COLUMN item_title;
    DROP INDEX messages_by_thread;
    DROP INDEX selections_by_message;
    DROP INDEX items_by_parent;
    DELETE FROM schema_version WHERE version>=3;`);
  h.close();
  expect((await f.success('listWorks'))[0].background_json).toEqual(DEFAULT_BACKGROUND);
  expect((await f.success('getWork', { id: w.id })).work.background_json).toEqual(DEFAULT_BACKGROUND);
  expect(replay(h, 0)[0]).toMatchObject({ type: 'work.updated', payload: { background_json: { kind: 'garden' } } });
});

test('existing background without pattern or grid reads as dots at 0.5 without modifying the stored JSON', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const db = f.works.get(id).db;
  db.prepare('UPDATE works SET background_json=?').run('{"kind":"none"}');
  expect((await f.success('getWork', { id })).work.background_json).toEqual({
    kind: 'none',
    grid: 0.5,
    pattern: 'dots',
  });
  expect(db.prepare('SELECT background_json FROM works').get()?.background_json).toBe('{"kind":"none"}');
});

test('uploads binary, patches all backgrounds without history, copies independent image and plain settings', async ({
  f,
}) => {
  const { id } = await f.success('createWork', {}, {});
  const h = f.works.get(id);
  const bytes = await sharp({ create: { width: 19, height: 12, channels: 3, background: '#333' } })
    .jpeg()
    .toBuffer();
  const sha = createHash('sha256').update(bytes).digest('hex');
  const p = { id };
  const put = (payload: Buffer) =>
    f.inject({ method: 'PUT', url: `/api/works/${id}/background`, headers: { 'content-type': 'image/jpeg' }, payload });
  expect((await put(Buffer.from('not an image'))).statusCode).toBe(400);
  const texture = { pattern: 'cross', grid: 0.63 } as const;
  await f.success('patchWork', p, { background_json: { kind: 'none', ...texture } });
  const response = await put(bytes);
  expect(response.statusCode, response.body).toBe(200);
  expect(rest.putBackground.response.parse(response.json()).background_json).toEqual(imageBackground(sha, texture));
  const name = readdirSync(join(h.dir, 'images'))[0];
  expect(name).toMatch(/^background_\d{6}\.jpg$/);
  const image = { ...imageBackground(sha), brightness: 0.67, blur: 12, grid: 0.8, pattern: 'paper' };
  for (const setting of [
    { kind: 'none', grid: 0, pattern: 'major' },
    { kind: 'garden', grid: 1, pattern: 'iso' },
    image,
  ]) {
    expect((await f.success('patchWork', p, { background_json: setting })).background_json).toEqual(setting);
    const copy = await f.success('createWork', {}, { copy_settings_from: id });
    expect(copy.background_json).toEqual(setting);
    const folder = join(f.works.get(copy.id).dir, 'images');
    if (setting.kind === 'image') {
      expect(readFileSync(join(folder, name))).toEqual(bytes);
      const blob = await f.call('getBlob', { id: copy.id, sha });
      expect(blob.rawPayload).toEqual(bytes);
    } else expect(readdirSync(folder)).toEqual([]);
  }
  for (const bad of [
    { brightness: 0.19 },
    { brightness: 1.01 },
    { pattern: 'invalid' },
    { blur: -1 },
    { blur: 25 },
    { grid: -0.01 },
    { grid: 1.01 },
  ])
    expect((await f.call('patchWork', p, { background_json: { ...image, ...bad } })).statusCode).toBe(400);
  expect((await f.call('patchWork', p, { background_json: { ...image, sha: '0'.repeat(64) } })).statusCode).toBe(404);
  expect(replay(h, 0).map((e) => e.type)).toEqual(Array(5).fill('work.updated'));
  expect(h.db.prepare('SELECT COUNT(*) n FROM history').get()?.n).toBe(0);
});
