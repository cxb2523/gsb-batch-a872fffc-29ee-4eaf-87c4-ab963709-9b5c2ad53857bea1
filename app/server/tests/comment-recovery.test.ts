import { expect, vi } from 'vitest';
import { ulid } from 'ulid';
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, host } from './fixture.js';
import { createServer } from '../src/http/app.js';
import { conversation, png, screenshot } from './discussion-fixture.js';
import { latest } from '../src/db/events.js';
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync), writeFileSync: vi.fn(fs.writeFileSync) };
});
test('a retry after a lost response returns the same committed message and readable screenshot', async ({ f }) => {
  const { id, body } = await conversation(f);
  const request = {
    ...body,
    client_key: ulid(),
    selections: [
      { kind: 'area', images: [], world_rect_json: { x: 0, y: 0, w: 1, h: 1 }, screenshot: await screenshot() },
    ],
  };
  const h = f.works.get(id);
  const first = await f.success('createMessage', { id }, request);
  h.close();
  expect(await f.success('createMessage', { id }, request)).toEqual(first);
  const shot = h.db.prepare('SELECT rel_path FROM files WHERE sha=?').get(first.selections[0].screenshot_blob);
  expect(
    readFileSync(join(h.dir, String(shot?.rel_path)))
      .subarray(0, 8)
      .toString('hex'),
  ).toBe('89504e470d0a1a0a');
  expect((await f.success('getThread', { id, thread_id: first.thread.id })).messages).toHaveLength(1);
});
test('browser credential cannot authorize an agent reply', async ({ f }) => {
  const { id, body } = await conversation(f);
  const { thread } = await f.success('createMessage', { id }, body);
  const res = await f.inject({
    method: 'POST',
    url: `/api/agent/works/${id}/threads/${thread.id}/replies`,
    headers: { authorization: `Bearer ${f.cookie}` },
    payload: { text: '測試' },
  });
  expect(res.statusCode).toBe(401);
});
test('browser login survives server restart', async ({ f }) => {
  await f.app.close();
  const restarted = await createServer(f.env, { adapters: false });
  try {
    expect(
      (await restarted.app.inject({ url: '/api/health', headers: { host, cookie: `sakkan=${f.cookie}` } })).statusCode,
    ).toBe(200);
  } finally {
    await restarted.app.close();
  }
});
test('065: publishing a follow-up fails without changing a hidden bubble, its anchor or events', async ({ f }) => {
  const { id, body } = await conversation(f);
  const item = await f.success('createItem', { id }, { kind: 'image' });
  const { thread, message } = await f.success('createMessage', { id }, { ...body, anchor_item_id: item.id });
  expect(thread.anchor_item_id).toBe(item.id);
  const params = { id, thread_id: thread.id };
  const hidden = await f.success('patchThread', params, { hidden: true });
  const h = f.works.get(id);
  const seq = latest(h);
  const events = vi.fn();
  const off = h.observe(events);
  const selections = [
    { kind: 'area' as const, images: [], world_rect_json: { x: 0, y: 0, w: 1, h: 1 }, screenshot: await screenshot() },
  ];
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw Error('cannot rename');
  });
  const result = await f.call('createMessage', { id }, { ...body, client_key: ulid(), anchor_x: 80, selections });
  off();
  expect(events).not.toHaveBeenCalled();
  expect(latest(h)).toBe(seq);
  expect(result.statusCode).toBe(500);
  expect(await f.success('getThread', params)).toEqual({
    thread: hidden,
    handoff: null,
    messages: [{ message, selections: [] }],
    archived_items: [],
    permissions: [],
  });
});
for (const fault of ['partial write', 'commit', 'rename'])
  test(`no orphan screenshot on ${fault} failure`, async ({ f }) => {
    const { id, body } = await conversation(f),
      h = f.works.get(id),
      db = h.db;
    const dir = join(h.dir, 'selections');
    const input = {
      ...body,
      selections: [
        { kind: 'area', images: [], world_rect_json: { x: 0, y: 0, w: 1, h: 1 }, screenshot: await screenshot() },
      ],
    };
    let finalNamesAtCommit: string[] | undefined;
    if (fault === 'partial write') {
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
      vi.mocked(writeFileSync).mockImplementationOnce((path) => {
        fs.writeFileSync(path, Buffer.from([1]));
        throw Error('disk full');
      });
    } else if (fault === 'rename') {
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw Error('cannot rename');
      });
    } else {
      const exec = db.exec.bind(db);
      vi.spyOn(db, 'exec').mockImplementation((sql) => {
        if (sql === 'COMMIT') {
          finalNamesAtCommit = readdirSync(dir);
          throw Error('commit failed');
        }
        exec(sql);
      });
    }
    try {
      expect((await f.call('createMessage', { id }, input)).statusCode).toBe(500);
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
      if (fault === 'commit') expect(finalNamesAtCommit).toEqual([expect.stringMatching(/^selection_.*\.png$/)]);
      expect(db.prepare('SELECT COUNT(*) n FROM messages').get()?.n).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

test('059: a partial batch publication removes only its own files and leaves a shared screenshot usable', async ({
  f,
}) => {
  const { id, body } = await conversation(f);
  const h = f.works.get(id),
    dir = join(h.dir, 'selections');
  const area = { kind: 'area' as const, images: [], world_rect_json: { x: 0, y: 0, w: 10, h: 10 } };
  const shared = { ...area, screenshot: await screenshot() };
  const first = await f.success('createMessage', { id }, { ...body, selections: [shared] });
  const before = readdirSync(dir);
  const bytes = readFileSync(join(dir, before[0]));
  const fresh = await Promise.all(
    ['red', 'blue'].map(async (color) => ({
      ...area,
      screenshot: `data:image/png;base64,${(await png(10, 10, color)).toString('base64')}`,
    })),
  );
  const request = { ...body, client_key: ulid(), selections: [shared, ...fresh] };
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(renameSync)
    .mockImplementationOnce(fs.renameSync)
    .mockImplementationOnce(() => {
      throw Error('second publication failed');
    });
  expect((await f.call('createMessage', { id }, request)).statusCode).toBe(500);
  expect(readdirSync(dir)).toEqual(before);
  expect(readFileSync(join(dir, before[0]))).toEqual(bytes);
  expect(h.db.prepare('SELECT sha FROM files').all()).toEqual([{ sha: first.selections[0].screenshot_blob }]);
  const retry = await f.success('createMessage', { id }, request);
  expect(retry.selections[0].screenshot_blob).toBe(first.selections[0].screenshot_blob);
  expect(readdirSync(dir)).toHaveLength(3);
});

test('059: a notification failure after COMMIT cannot delete the screenshot of an idempotent retry', async ({ f }) => {
  const { id, body } = await conversation(f);
  const h = f.works.get(id);
  const request = {
    ...body,
    selections: [
      { kind: 'area', images: [], world_rect_json: { x: 0, y: 0, w: 1, h: 1 }, screenshot: await screenshot() },
    ],
  };
  const off = h.observe(() => {
    throw Error('listener failed');
  });
  try {
    expect((await f.call('createMessage', { id }, request)).statusCode).toBe(500);
  } finally {
    off();
  }
  const result = await f.success('createMessage', { id }, request);
  expect(result.selections).toHaveLength(1);
  const file = h.db.prepare('SELECT rel_path FROM files WHERE sha=?').get(result.selections[0].screenshot_blob);
  expect(readFileSync(join(h.dir, String(file?.rel_path))).length).toBeGreaterThan(0);
  expect(h.db.prepare('SELECT COUNT(*) n FROM messages').get()?.n).toBe(1);
});
