import { DatabaseSync } from 'node:sqlite';
import {
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ulid } from 'ulid';
import { expect, onTestFinished, test, vi } from 'vitest';
import { HOST, HTML_PORT, pageUrl } from '@sakkan/shared';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import * as storage from '../src/works/storage-migration.js';
import * as paths from '../src/works/paths.js';
import * as schema from '../src/db/schema.js';
import { createAgent, createSession, getSession, nativeSessionOptions, sessionWriter } from '../src/db/agents.js';
import { threadSummaries } from '../src/db/discussion.js';
import { createSandbox } from '../src/sandbox/server.js';
import { placePage } from './page-fixture.js';

function setup() {
  const dir = mkdtempSync(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'catalog-08-'));
  const root = join(dir, 'works');
  mkdirSync(root);
  const catalog = new Catalog({ agentDir: dir, root, platform: dir, thumbs: dir });
  onTestFinished(() => {
    try {
      catalog.close();
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const create = () => catalog.get(catalog.create().id);
  return { root, dir, catalog, create };
}
function copy(h: WorkHandle, name = '000-copy') {
  h.close();
  const dir = join(h.root, name);
  cpSync(h.dir, dir, { recursive: true, errorOnExist: true, force: false });
  return join(dir, 'work.db');
}
function withDb<T>(path: string, fn: (db: DatabaseSync) => T, readOnly = true) {
  const db = new DatabaseSync(path, { readOnly });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
function sessions(h: WorkHandle) {
  const agent = createAgent(h, { kind: 'claude-code', name: '畫師' });
  return () => createSession(h, agent.id).id;
}

test('061: only confirmed native IDs fork, including a legacy session with no saved position', () => {
  const { catalog, create } = setup();
  const h = create();
  const session = sessions(h),
    provisional = session(),
    confirmed = session(),
    legacy = session();
  for (const [id, position] of [
    [provisional, null],
    [confirmed, 'stop'],
    [legacy, null],
  ]) {
    h.db
      .prepare("UPDATE sessions SET native_session_id=?,native_position=?,writer_mode='attached' WHERE id=?")
      .run(`native-${id}`, position, id);
  }
  const terminal = h.db.prepare('INSERT INTO terminal_state(session_id,provisional) VALUES(?,?)');
  terminal.run(provisional, 1);
  terminal.run(confirmed, 0);
  copy(h);
  const copied = catalog.get(catalog.list().find((w) => w.folder === '000-copy')!.id);
  for (const [id, native, forkPending, nativePosition] of [
    [provisional, null, false, null],
    [confirmed, `native-${confirmed}`, true, 'stop'],
    [legacy, `native-${legacy}`, true, null],
  ] as const) {
    expect(getSession(copied, id)).toMatchObject({ native_session_id: native, writer_mode: 'idle' });
    expect(nativeSessionOptions(copied, id)).toEqual({ forkPending, nativePosition });
  }
  expect(copied.db.prepare('SELECT 1 FROM terminal_state').all()).toEqual([]);
  expect(getSession(h, provisional).native_session_id).toBe(`native-${provisional}`);
  expect(h.db.prepare('SELECT provisional FROM terminal_state WHERE session_id=?').get(provisional)).toEqual({
    provisional: 1,
  });
});

test('062: the copy skips queued and claimed messages without discarding their text or replaying a claim', () => {
  const { catalog, create } = setup();
  const h = create(),
    session = sessions(h)(),
    thread = ulid(),
    time = h.work.created_at;
  h.db
    .prepare('INSERT INTO threads(id,session_id,anchor_x,anchor_y,unread,created_at,updated_at) VALUES(?,?,0,0,0,?,?)')
    .run(thread, session, time, time);
  for (const status of ['resolved', 'queued', 'claimed'])
    h.db
      .prepare("INSERT INTO messages(id,thread_id,role,text,status,claimed_at,created_at) VALUES(?,?,'user',?,?,?,?)")
      .run(ulid(), thread, `原文 ${status}`, status, status === 'claimed' ? time : null, time);
  const messages = (x: WorkHandle) => x.db.prepare('SELECT id,text,status FROM messages ORDER BY rowid').all();
  const before = messages(h);
  copy(h);
  const copied = catalog.get(catalog.list().find((w) => w.folder === '000-copy')!.id);
  expect(messages(copied)).toEqual(
    before.map((row) => ({ ...row, status: row.status === 'resolved' ? 'resolved' : 'skipped' })),
  );
  expect(threadSummaries(copied, thread)[0]).toMatchObject({ state: 'skipped', working_since: null });
  expect(messages(h)).toEqual(before);
});

test('082: a hard-linked database is neither migrated nor rekeyed, and independent copies work after repair', () => {
  const { root, catalog, create } = setup();
  const shared = create(),
    good = create();
  shared.close();
  const copyDir = join(root, '000-hardlink');
  mkdirSync(copyDir);
  const alias = join(copyDir, 'work.db');
  linkSync(shared.path, alias);
  const before = readFileSync(shared.path);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(catalog.list().map((w) => w.id)).toEqual([good.id]);
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/000-hardlink.*硬連結.*獨立複製/));
  expect(() => shared.db).toThrow(/獨立複製/);
  expect(readFileSync(alias)).toEqual(before);
  unlinkSync(alias);
  copyFileSync(shared.path, alias);
  const repaired = catalog.list();
  expect(repaired.find((w) => w.folder === shared.folder)?.id).toBe(shared.id);
  expect(repaired.find((w) => w.folder === '000-hardlink')?.id).toEqual(expect.any(String));
  expect(repaired.find((w) => w.folder === '000-hardlink')?.id).not.toBe(shared.id);
});

test('082: the physical identity check also rejects a directory alias when the file has only one link', () => {
  const { root, catalog, create } = setup();
  const h = create(),
    good = create(),
    name = '000-alias';
  h.close();
  const source = h.dir,
    before = readFileSync(h.path);
  mkdirSync(join(root, name));
  // Model two directories resolving to the same inode (e.g. a POSIX bind mount), without requiring mount privileges.
  const resolve = paths.directPath;
  vi.spyOn(paths, 'directPath').mockImplementation((parent, part) =>
    parent === root && part === name ? source : resolve(parent, part),
  );
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(catalog.list().map((w) => w.id)).toEqual([good.id]);
  for (const folder of [h.folder, name]) expect(warn).toHaveBeenCalledWith(expect.stringContaining(folder));
  expect(readFileSync(h.path)).toEqual(before);
});

test('083: a closed handle never recreates a moved database or writes to another work at its old path', () => {
  const { catalog, create, dir } = setup();
  const stale = create(),
    other = create();
  stale.close();
  other.close();
  renameSync(stale.path, join(dir, 'saved.db'));
  const write = () => stale.db.prepare("UPDATE works SET title='stale write'").run();
  expect(write).toThrow();
  expect(existsSync(stale.path)).toBe(false);
  copyFileSync(other.path, stale.path);
  const before = readFileSync(stale.path);
  expect(write).toThrow();
  expect(() => catalog.get(stale.id).dir).toThrow();
  expect(readFileSync(stale.path)).toEqual(before);
  // Even if the physical file stays in place, the logical ID must still match.
  withDb(other.path, (db) => db.prepare('UPDATE works SET id=?').run(ulid()), false);
  expect(() => other.db).toThrow();
});

test('084: corrupt, empty and missing-row databases leave healthy works visible at startup and remain unchanged', () => {
  const { root, catalog, create } = setup();
  const h = create(),
    missing = create();
  missing.db.exec('DELETE FROM works');
  missing.close();
  const bad = [missing.path];
  for (const [folder, bytes] of [
    ['empty', ''],
    ['corrupt', 'not a database'],
  ]) {
    const dir = join(root, folder);
    mkdirSync(dir);
    const path = join(dir, 'work.db');
    writeFileSync(path, bytes);
    bad.push(path);
  }
  const bytes = bad.map((p) => readFileSync(p));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const cold = new Catalog(catalog.env);
  try {
    expect([...cold.workHandles()].map((x) => x.id)).toEqual([h.id]);
    expect(cold.list().map((w) => w.id)).toEqual([h.id]);
    for (const name of [missing.folder, 'empty', 'corrupt'])
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(name));
    expect(bad.map((p) => readFileSync(p))).toEqual(bytes);
  } finally {
    cold.close();
  }
});

test('084: startup also skips a database moved between the read-only scan and opening a handle', () => {
  const { catalog, create, dir } = setup(),
    lost = create(),
    healthy = create();
  lost.close();
  const cold = new Catalog(catalog.env);
  const list = cold.list.bind(cold);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(cold, 'list').mockImplementationOnce(() => {
    const scanned = list();
    renameSync(lost.path, join(dir, 'moved.db'));
    return scanned;
  });
  try {
    expect([...cold.workHandles()].map((h) => h.id)).toEqual([healthy.id]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(lost.folder));
    expect(existsSync(lost.path)).toBe(false);
  } finally {
    cold.close();
  }
});

test('085: a second connection winning after scan but before BEGIN keeps its ID, revision and activity', () => {
  const { catalog, create } = setup();
  const h = create(),
    session = sessions(h)();
  sessionWriter(h, session, 'attached', 'original-native');
  const path = copy(h),
    winner = ulid();
  const transaction = schema.transaction;
  const open = vi.spyOn(schema, 'transaction').mockImplementation((db, run) => {
    // Deterministic interleaving: commit on a different SQLite connection just before the rekey transaction.
    withDb(path, (other) => other.prepare('UPDATE works SET id=?,rev=17').run(winner), false);
    return transaction(db, run);
  });
  const entries = catalog.list();
  expect(open).toHaveBeenCalledTimes(1);
  open.mockRestore();
  expect(entries.find((w) => w.folder === '000-copy')).toMatchObject({ id: winner, rev: 17, busy: true });
  expect(entries.find((w) => w.folder === h.folder)?.id).toBe(h.id);
  const copied = catalog.get(winner);
  expect(getSession(copied, session)).toMatchObject({ writer_mode: 'attached' });
  expect(copied.db.prepare("SELECT seq FROM events WHERE type='snapshot.reset'").all()).toEqual([]);
});

test.each([false, true])(
  '086: a listed-only copy defers to the recorded home, except when really open (%s)',
  (opened) => {
    const { root, catalog, create } = setup();
    const h = create();
    h.close();
    const name = 'listed-copy',
      dir = join(root, name);
    renameSync(h.dir, dir);
    expect(catalog.list().map((w) => [w.folder, w.id])).toEqual([[name, h.id]]);
    if (opened) expect(catalog.get(h.id).work.id).toBe(h.id);
    cpSync(dir, h.dir, { recursive: true });
    const listed = catalog.list();
    expect(listed).toHaveLength(2);
    expect(listed.find((w) => w.id === h.id)?.folder).toBe(opened ? name : h.folder);
  },
);

test('087: a broken delayed summary drops only its handle; healthy notifications and later rediscovery work', () => {
  vi.useFakeTimers();
  try {
    const { catalog, create, dir } = setup(),
      bad = create(),
      good = create();
    const listen = vi.fn(),
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    catalog.subscribeSummaries(listen);
    for (const h of [bad, good]) sessionWriter(h, sessions(h)(), 'managed');
    bad.close();
    const saved = join(dir, 'saved.db');
    renameSync(bad.path, saved);
    vi.advanceTimersByTime(201);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(bad.folder));
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledWith(expect.objectContaining({ id: good.id, busy: true }));
    expect(existsSync(bad.path)).toBe(false);
    renameSync(saved, bad.path);
    expect(catalog.get(bad.id)).not.toBe(bad);
    expect(catalog.get(good.id)).toBe(good);
  } finally {
    vi.useRealTimers();
  }
});

test('100: an unknown sandbox GET returns 404 without changing the catalog; known pages use a read-only connection', async () => {
  const { catalog, create } = setup();
  const h = create(),
    { version } = await placePage(h, '<head></head><p>source</p>');
  const path = copy(h);
  const sandbox = createSandbox(catalog);
  const page = (id: string) =>
    sandbox.inject({ url: pageUrl('', id, version.id), headers: { host: `${HOST}:${HTML_PORT}` } });
  try {
    const before = readFileSync(path),
      list = vi.spyOn(catalog, 'list');
    expect((await page(ulid())).statusCode).toBe(404);
    const known = await page(h.id);
    expect(known.statusCode).toBe(200);
    expect(known.body).toContain('source');
    expect(list).not.toHaveBeenCalled();
    expect(h.isOpen).toBe(false);
    expect(() => catalog.readKnown(h.id, (current) => current.db.exec("UPDATE works SET title='read only'"))).toThrow(
      /readonly/i,
    );
    expect(readFileSync(path)).toEqual(before);
    expect(withDb(path, (db) => db.prepare('SELECT id FROM works').get()?.id)).toBe(h.id);
  } finally {
    await sandbox.close();
  }
});

test('213: identifies an unportable folder by name, gives rename instructions, and indexes it after repair', () => {
  const { catalog, root, create } = setup();
  const h = create(),
    bad = 'backup:today',
    repaired = 'backup-today';
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  if (process.platform === 'win32') {
    // NTFS cannot create the POSIX name: inject only the enumerated name; use the real scanner and real database.
    copy(h, repaired);
    vi.spyOn(storage, 'scanWorkFolders').mockReturnValueOnce([bad, h.folder]);
  } else copy(h, bad);
  expect(catalog.list().map((w) => w.id)).toEqual([h.id]);
  expect(warn).toHaveBeenCalledWith(expect.stringMatching(/backup:today.*跨平台.*重新命名/));
  if (process.platform !== 'win32') renameSync(join(root, bad), join(root, repaired));
  const after = catalog.list();
  expect(after).toHaveLength(2);
  expect(after.find((w) => w.folder === repaired)?.id).not.toBe(h.id);
});
