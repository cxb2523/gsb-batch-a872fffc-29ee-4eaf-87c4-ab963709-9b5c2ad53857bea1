import { expect, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { ulid } from 'ulid';
import { rest } from '@sakkan/shared';
import Fastify from 'fastify';
import { secure } from '../src/http/security.js';
import { diskName, programRoot } from '../src/works/paths.js';
import { checkFolder, readSelection } from '../src/works/environment.js';
import { test, host } from './fixture.js';

vi.mock('ulid', async (load) => {
  const actual = await load<typeof import('ulid')>();
  return { ...actual, ulid: vi.fn(actual.ulid) };
});

test('rejects the app subtree while accepting the program folder for agent work', ({ f }) => {
  expect(checkFolder('agent', programRoot)).toEqual({ ok: true });
  expect(checkFolder('works', join(programRoot, 'app', 'new-env')).ok).toBe(false);
  expect(readSelection(['--env', f.dir])).toMatchObject({ agentDir: f.dir, worksDir: f.env.root });
});
test('security checks Host, Origin, single-use login, strict sakkan cookie and authorization', async ({ f }) => {
  expect(f.login.cookies[0]).toMatchObject({ name: 'sakkan', httpOnly: true, sameSite: 'Strict' });
  expect((await f.app.inject({ url: f.loginPath, headers: { host } })).statusCode).toBe(403);
  expect((await f.app.inject({ url: rest.health.path, headers: { host } })).statusCode).toBe(401);
  expect((await f.inject({ url: rest.health.path, headers: { host: 'evil.test:8800' } })).statusCode).toBe(403);
  expect(
    (
      await f.inject({
        url: rest.createWork.path,
        method: 'POST',
        headers: { origin: 'http://localhost:5173' },
        payload: {},
      })
    ).statusCode,
  ).toBe(403);
  expect((await f.inject({ url: `/api/works/${ulid()}/events`, headers: { origin: 'null' } })).statusCode).toBe(403);
  await f.success('health');
});
test('signed-in login redirects used and wrong URLs without spending a fresh ticket', async ({ f }) => {
  for (const url of [f.loginPath, '/login?code=wrong']) {
    const response = await f.inject({ url });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/');
  }
  const app = Fastify();
  try {
    const { loginPath } = await secure(app, f.env.platform, false);
    const response = await app.inject({ url: loginPath, headers: { host, cookie: `sakkan=${f.cookie}` } });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/');
    expect(response.cookies).toHaveLength(0);
    expect((await app.inject({ url: loginPath, headers: { host } })).statusCode).toBe(302);
    expect((await app.inject({ url: loginPath, headers: { host } })).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});
test('Chinese title and busy-agent rename preserve folder; lifecycle, viewport, agent copy without sessions', async ({
  f,
}) => {
  const w = await f.success('createWork', {}, { title: '酒杯:.' }),
    p = { id: w.id },
    h = f.works.get(w.id);
  expect(w.title).toBe('酒杯:.');
  expect(w.folder).toMatch(/^\d{4}-\d{2}-\d{2}_\d{4}_[a-z0-9]{6}$/);
  expect(w.folder.slice(-6)).toBe(w.id.slice(-6).toLowerCase());
  expect((await f.success('createWork', {}, { title: w.title })).id).not.toBe(w.id);
  const agent = ulid(),
    session = ulid();
  h.db
    .prepare('INSERT INTO agents(id,kind,name,model,permission,avatar_blob,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(agent, 'pi', 'A', null, 'edit', null, w.created_at);
  h.db
    .prepare(
      'INSERT INTO sessions(id,agent_id,native_session_id,title,writer_mode,lease_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(session, agent, null, 'S', 'managed', null, w.created_at, w.created_at);
  expect((await f.success('listWorks')).find((x) => x.id === w.id)?.busy).toBe(true);
  const copy = await f.success('createWork', {}, { copy_settings_from: w.id });
  const s = await f.success('getWork', { id: copy.id });
  expect(s.sessions).toEqual([]);
  expect(s.agents[0]).toMatchObject({ kind: 'pi', name: 'A', permission: 'edit', work_id: copy.id });
  expect(s.agents[0].id).not.toBe(agent);
  await f.success('patchWork', p, { viewport_json: { x: 22, y: 11, scale: 2 } });
  expect((await f.success('getWork', p)).seq).toBe(0);
  const renamed = await f.success('patchWork', p, { title: '新作品' });
  expect(renamed).toMatchObject({ title: '新作品', folder: w.folder });
  expect(existsSync(join(f.env.root, w.folder, 'work.db'))).toBe(true);
  expect((await f.success('listWorks')).find((x) => x.id === w.id)).toMatchObject({ title: renamed.title, busy: true });
  await f.success('archiveWork', p);
  expect((await f.success('listWorks', {}, undefined, '?archived=1')).map((x) => x.id)).toEqual([w.id]);
  await f.success('restoreWork', p);
  expect((await f.success('listWorks')).length).toBe(3);
  await f.success('revealWork', p);
  expect(f.revealed).toEqual([{ path: h.dir, select: false }]);
});
test('uses the local creation minute and lowercase id suffix; occupied folders get a collision suffix', async ({
  f,
}) => {
  vi.setSystemTime(new Date(2026, 10, 20, 15, 30));
  try {
    mkdirSync(join(f.env.root, '2026-11-20_1530_k3f9q2'));
    vi.mocked(ulid).mockReturnValueOnce('01ARZ3NDEKTSV4RRFFQ6K3F9Q2');
    const created = await f.success('createWork', {}, {});
    expect(created).toMatchObject({ title: '未命名', folder: '2026-11-20_1530_k3f9q2_2' });
    expect(existsSync(join(f.env.root, created.folder, 'work.db'))).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
test('keeps reserved device names portable and caps the upload stem at 160 ASCII characters', () => {
  const image = (original: string) => diskName({ kind: 'upload', original, ext: 'png' });
  expect(image('con.sketch.png')).toBe('_con_sketch_v1.png');
  expect(image('NUL.png')).toBe('_NUL_v1.png');
  expect(image('contrast.png')).toBe('contrast_v1.png');
  expect(image('a'.repeat(200) + '.png')).toBe('a'.repeat(160) + '_v1.png');
});
test('creates long Unicode work names within filesystem component limits', async ({ f }) => {
  const title = '🌷新作品'.repeat(50);
  const w = await f.success('createWork', {}, { title });
  expect(w.title).toBe(title);
  expect(Buffer.byteLength(w.folder)).toBeLessThanOrEqual(255);
  expect(Buffer.from(w.folder).toString('utf8')).toBe(w.folder);
  expect(existsSync(join(f.env.root, w.folder, 'work.db'))).toBe(true);
});
test('copied folder receives a distinct stable id, requests stay scoped to it', async ({ f }) => {
  const w = await f.success('createWork', {}, {}),
    h = f.works.get(w.id);
  const i = await f.success('createItem', { id: w.id }, { kind: 'note' });
  h.close();
  const backup = join(f.env.root, 'backup');
  mkdirSync(backup);
  mkdirSync(join(backup, 'images'));
  copyFileSync(join(h.dir, 'work.db'), join(backup, 'work.db'));
  const list = await f.success('listWorks');
  const copy = list.find((x) => x.folder === 'backup')!;
  expect(copy.id).not.toBe(w.id);
  expect((await f.success('listWorks')).map((x) => x.id)).toEqual(list.map((x) => x.id));
  await f.success('patchItem', { id: copy.id, item_id: i.id }, { x: 55, rev: i.rev });
  expect((await f.success('getWork', { id: w.id })).items[0].x).toBe(0);
});
test('idle expiry and orderly server shutdown checkpoint all open WAL databases', async ({ f }) => {
  const a = await f.success('createWork', {}, {}),
    b = await f.success('createWork', {}, {});
  for (const w of [a, b]) await f.success('createItem', { id: w.id }, { kind: 'note' });
  const first = f.works.get(a.id),
    second = f.works.get(b.id);
  const files = (dir: string) =>
    readdirSync(dir)
      .filter((n) => n.startsWith('work.db'))
      .sort();
  expect(files(first.dir)).toContain('work.db-wal');
  first.touched -= 300_001;
  first.expire();
  expect(files(first.dir)).toEqual(['work.db']);
  expect(files(second.dir)).toContain('work.db-wal');
  await f.app.close();
  for (const h of [first, second]) {
    expect(files(h.dir)).toEqual(['work.db']);
    const copy = join(f.dir, `${h.id}.db`);
    copyFileSync(join(h.dir, 'work.db'), copy);
    const verify = new DatabaseSync(copy, { readOnly: true });
    try {
      expect(verify.prepare('SELECT COUNT(*) n FROM items').get()?.n).toBe(1);
    } finally {
      verify.close();
    }
  }
});
test('each endpoint rejects a malformed or missing resource', async ({ f }) => {
  const bad = { id: 'not-ulid', item_id: 'x', size: '2', sha: 'x' };
  for (const name of [
    'getWork',
    'patchWork',
    'archiveWork',
    'restoreWork',
    'revealWork',
    'getCover',
    'putCover',
    'putBackground',
    'createItem',
    'patchItem',
    'archiveItem',
    'restoreItem',
    'undo',
    'redo',
    'upload',
    'createVersion',
    'listVersions',
    'downloadItem',
    'revealItem',
    'getThumb',
    'getBlob',
    'events',
  ] as const) {
    expect((await f.call(name, bad)).statusCode, name).toBe(400);
  }
  expect((await f.call('listWorks', {}, undefined, '?archived=0')).statusCode).toBe(400);
  expect((await f.call('createWork', {}, { copy_settings_from: ulid() })).statusCode).toBe(404);
});
