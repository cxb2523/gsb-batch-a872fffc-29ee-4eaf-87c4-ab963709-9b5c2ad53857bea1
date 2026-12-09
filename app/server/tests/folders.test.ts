import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cp, rename } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ulid } from 'ulid';
import { type ResponseOf } from '@sakkan/shared';
import { startup } from '../src/startup.js';
import { defaultConfigPath, readSelection } from '../src/works/environment.js';
import { destinationNotEmpty, FolderChange } from '../src/works/folder-change.js';
import { programRoot } from '../src/works/paths.js';
import { folderPicker } from '../src/platform/pick-folder.js';
import type { AgentAdapter } from '../src/agents/adapter.js';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename), cp: vi.fn(fs.cp) };
});
let dir: string, config: string, agent: string, works: string;
let close: (() => Promise<void>) | undefined;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'folders-')));
  config = join(dir, 'custom.json');
  agent = join(dir, 'agent');
  works = join(dir, 'works');
  mkdirSync(agent);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
  try {
    await close?.();
  } finally {
    close = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
});
const fields = () => ({ agent_dir: agent, works_dir: works });
const parse = <T>(r: Response) => r.json() as Promise<T>;
type Options = NonNullable<Parameters<typeof startup>[1]>;
async function boot(options: Options = {}, args = ['--config', config]) {
  let login = '';
  const result = await startup([...args, '--open'], {
    apiPort: 0,
    htmlPort: 0,
    adapters: false,
    select: async () => agent,
    ...options,
    openBrowser: async (url) => {
      login = url;
    },
  });
  close = result.close;
  expect(result.code).toBe(0);
  const base = new URL(login).origin;
  const r = await fetch(login, { redirect: 'manual' });
  const cookie = r.headers.getSetCookie()[0].split(';')[0];
  const req = (path: string, method = 'GET', body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { cookie, origin: base, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async <T>(path: string, method = 'GET', body?: unknown) => {
    const r = await req(path, method, body);
    const data = await parse<T>(r);
    expect(r.status).toBe(200);
    return data;
  };
  return { base, login, req, ok };
}
test('env takes precedence over config; config takes precedence over default; ignored legacy variables and missing fields do not choose folders', () => {
  expect(defaultConfigPath).toBe(join(programRoot, 'config.json'));
  expect(() => readSelection([])).toThrow(/測試/);
  expect(() => readSelection(['--config', defaultConfigPath])).toThrow(/測試/);
  vi.stubEnv('SAKKAN_ENV', agent);
  vi.stubEnv('INIT_CWD', agent);
  expect(readSelection(['--config', config]).source).toBe('setup');
  writeFileSync(config, JSON.stringify({ worksDir: works }));
  expect(readSelection(['--config', config])).toMatchObject({ source: 'setup', agentDir: '', worksDir: works });
  writeFileSync(config, JSON.stringify({ agentDir: agent, worksDir: works }));
  expect(readSelection(['--config', config])).toMatchObject({ source: 'config', agentDir: agent, worksDir: works });
  vi.stubEnv('VITEST', undefined);
  const fallback = join(dir, 'default.json');
  writeFileSync(fallback, JSON.stringify({ agentDir: dir, worksDir: join(dir, 'from-default') }));
  expect(readSelection([], fallback)).toMatchObject({ source: 'config', worksDir: join(dir, 'from-default') });
  expect(readSelection(['--config', config], fallback).worksDir).toBe(works);
  writeFileSync(config, 'broken');
  expect(readSelection(['--env', dir, '--config', config])).toMatchObject({
    source: 'env',
    agentDir: dir,
    worksDir: join(dir, 'SakkanWorks'),
  });
  expect(() => readSelection(['--env', join(dir, 'absent')])).toThrow('找不到這個資料夾');
});
test('setup only serves its allowed routes, second --open opens home, setup retains the original cookie and port', async () => {
  const { base, req, ok } = await boot();
  expect((await fetch(base + '/api/folders')).status).toBe(401);
  for (const [path, method] of [
    ['/api/health', 'GET'],
    ['/api/works', 'GET'],
    ['/mcp/unknown', 'POST'],
    ['/api/folders', 'POST'],
    ['/api/login-ticket', 'POST'],
  ]) {
    const r = await req(path, method);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ reason: '尚未設定資料夾' });
  }
  expect(await ok('/api/folders')).toEqual({ agent_dir: '', works_dir: '', can_pick: true, source: 'setup' });
  expect(await ok('/api/folders/check', 'POST', { which: 'works', path: works })).toEqual({
    ok: true,
    has_works: false,
    nonempty: false,
  });
  expect(await ok('/api/folders/check', 'POST', { which: 'agent', path: 'relative' })).toEqual({
    ok: false,
    reason: '請輸入完整路徑',
  });
  expect(await ok('/api/folders/pick', 'POST', { which: 'agent' })).toEqual({ path: agent });
  const opened = vi.fn(async (_url: string) => {});
  const another = await startup(['--config', config, '--open'], {
    apiPort: Number(new URL(base).port),
    htmlPort: 0,
    openBrowser: opened,
  });
  expect(another).toEqual({ code: 0 });
  expect(opened).toHaveBeenCalledWith(base + '/');
  expect(console.log).toHaveBeenCalledWith('Sakkan 正在等待設定資料夾，請到已開啟的網頁完成設定');
  expect(await ok('/api/setup', 'POST', fields())).toEqual({ ok: true });
  expect(await ok('/api/health')).toEqual({ ok: true });
  expect(await ok('/api/folders')).toMatchObject({ ...fields(), source: 'config' });
  expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ agentDir: agent, worksDir: works });
});
function inspect<T>(folder: string, read: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(join(works, folder, 'work.db'));
  try {
    return read(db);
  } finally {
    db.close();
  }
}
function recordingAdapter() {
  const forks: boolean[] = [];
  const cwds: string[] = [],
    models: string[] = [];
  const fake: AgentAdapter = {
    kind: 'pi',
    idleMs: 0,
    open: async (ctx) => {
      cwds.push(ctx.cwd);
      forks.push(!!ctx.forkPending);
      ctx.onSessionId(ulid());
      return {
        nativeSessionId: null,
        run: async () => ({ ok: true, text: 'ok' }),
        interrupt: async () => {},
        applyModel: async () => {},
        close: async () => {},
      };
    },
    listModels: async ({ cwd }) => {
      models.push(cwd);
      return { models: [] };
    },
    terminalOccupied: async () => false,
    terminalCommand: (ref) => `cd ${ref.cwd}`,
  };
  return { fake, cwds, models, forks };
}
test('env → config: moves the whole root (including archived works), pins migrated sessions, runs old/fork/new sessions and lists models in the right directories', async () => {
  const { fake, cwds, models, forks } = recordingAdapter();
  const { ok, req } = await boot({ adapters: { pi: fake, 'claude-code': fake, codex: fake, agy: fake } }, [
    '--env',
    dir,
    '--config',
    config,
  ]);
  const nextWorks = works;
  works = join(dir, 'SakkanWorks');
  async function make(archived = false) {
    const w = await ok<ResponseOf<'createWork'>>('/api/works', 'POST', {}),
      path = `/api/works/${w.id}`;
    const a = await ok<ResponseOf<'createAgent'>>(path + '/agents', 'POST', { kind: 'pi', name: 'fake' }),
      sessions = `/agents/${a.id}/sessions`;
    const s = await ok<ResponseOf<'createSession'>>(path + sessions, 'POST');
    inspect(w.folder, (db) => {
      expect(db.prepare('SELECT agent_dir FROM sessions').get()?.agent_dir).toBe(dir);
      db.prepare('UPDATE sessions SET agent_dir=NULL').run();
    });
    if (archived) await ok(path + '/archive', 'POST');
    return { w, path, a, s, sessions };
  }
  const active = await make(),
    archived = await make(true);
  writeFileSync(join(works, 'keep.txt'), 'keep');
  mkdirSync(nextWorks);
  writeFileSync(join(nextWorks, 'existing.txt'), 'unrelated');
  const change = { agent_dir: agent, works_dir: nextWorks, move_works: true };
  let reject = await req('/api/folders', 'POST', change);
  expect(reject.status).toBe(409);
  expect(await reject.json()).toEqual({ reason: destinationNotEmpty });
  rmSync(join(nextWorks, 'existing.txt'));
  mkdirSync(join(nextWorks, 'work'));
  writeFileSync(join(nextWorks, 'work', 'work.db'), 'fixture');
  reject = await req('/api/folders', 'POST', change);
  expect(reject.status).toBe(409);
  rmSync(join(nextWorks, 'work'), { recursive: true });
  expect(await ok('/api/folders', 'POST', change)).toEqual({ restarting: true });
  await vi.waitFor(
    async () =>
      expect(await ok('/api/folders')).toMatchObject({ source: 'config', agent_dir: agent, works_dir: nextWorks }),
    { timeout: 10000 },
  );
  expect(existsSync(works)).toBe(false);
  works = nextWorks;
  expect(readFileSync(join(works, 'keep.txt'), 'utf8')).toBe('keep');
  for (const x of [active, archived])
    inspect(x.w.folder, (db) => expect(db.prepare('SELECT agent_dir FROM sessions').get()?.agent_dir).toBe(dir));
  const s = await ok<ResponseOf<'createSession'>>(active.path + active.sessions, 'POST');
  inspect(active.w.folder, (db) =>
    expect(db.prepare('SELECT agent_dir FROM sessions WHERE id=?').get(s.id)?.agent_dir).toBe(agent),
  );
  const send = async (path: string, id: string, cwd: string) => {
    const n = cwds.length;
    await ok(path + '/messages', 'POST', {
      session_id: id,
      client_key: ulid(),
      text: 'test',
      selections: [],
      anchor_x: 0,
      anchor_y: 0,
    });
    await vi.waitFor(() => expect(cwds.slice(n)).toEqual([cwd]));
  };
  await send(active.path, active.s.id, dir);
  await send(active.path, s.id, agent);
  await ok(active.path + `/agents/${active.a.id}/models`);
  expect(models).toContain(agent);
  expect(await ok(active.path + `/sessions/${active.s.id}/handoff`, 'POST')).toEqual({ command: `cd ${dir}` });
  inspect(active.w.folder, (db) => db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get());
  cpSync(join(works, active.w.folder), join(works, 'copy'), { recursive: true });
  const copy = (await ok<ResponseOf<'listWorks'>>('/api/works')).find((w) => w.folder === 'copy')!;
  await send(`/api/works/${copy.id}`, active.s.id, dir);
  expect(forks.at(-1)).toBe(true);
  const next = join(dir, 'second');
  expect(await ok('/api/folders', 'POST', { ...fields(), works_dir: next, move_works: false })).toEqual({
    restarting: true,
  });
  await vi.waitFor(async () => expect(await ok('/api/folders')).toMatchObject({ works_dir: next }), { timeout: 10000 });
  for (const name of ['token', 'browser-secret', 'launcher-secret'])
    expect(readFileSync(join(works, '.sakkan', name)).equals(readFileSync(join(next, '.sakkan', name)))).toBe(true);
  expect(await ok('/api/works')).toEqual([]);
}, 30000);
test('failed configuration write after a move restores the original root and reports the reason once on the same port', async () => {
  writeFileSync(config, JSON.stringify({ agentDir: agent, worksDir: works }));
  const { ok } = await boot();
  const next = join(dir, 'next');
  writeFileSync(join(works, 'original'), 'ok');
  renameSync(config, config + '.saved');
  mkdirSync(config);
  try {
    await ok('/api/folders', 'POST', { ...fields(), works_dir: next, move_works: true });
    await vi.waitFor(
      async () => {
        const info = await ok<ResponseOf<'getFolders'>>('/api/folders');
        expect(info.restart_error).toContain('無法變更資料夾');
        expect(info.works_dir).toBe(works);
      },
      { timeout: 10000 },
    );
    expect((await ok<ResponseOf<'getFolders'>>('/api/folders')).restart_error).toBeUndefined();
    expect(existsSync(next)).toBe(false);
    expect(readFileSync(join(works, 'original'), 'utf8')).toBe('ok');
  } finally {
    rmSync(config, { recursive: true });
    renameSync(config + '.saved', config);
  }
}, 30000);
test.for([false, true])('EXDEV copies and verifies before deletion; damaged copy=%s', async (damaged) => {
  mkdirSync(works);
  writeFileSync(join(works, 'art'), 'original');
  const next = join(dir, 'moved');
  const from = { source: 'config' as const, configPath: config, agentDir: agent, worksDir: works };
  vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('different volumes'), { code: 'EXDEV' }));
  if (damaged) {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(cp).mockImplementationOnce(async (...args) => {
      await actual.cp(...args);
      writeFileSync(join(String(args[1]), 'art'), 'modified');
    });
  }
  const tx = new FolderChange();
  const move = tx.move(from, { ...from, worksDir: next });
  if (damaged) {
    await expect(move).rejects.toThrow('核對失敗');
    await tx.rollback();
    expect(readFileSync(join(works, 'art'), 'utf8')).toBe('original');
    expect(existsSync(next)).toBe(false);
  } else {
    await move;
    await tx.finish();
    expect(readFileSync(join(next, 'art'), 'utf8')).toBe('original');
    expect(existsSync(works)).toBe(false);
  }
});
test('platform folder pickers use injected execution, including cancellation and Linux fallback order', async () => {
  const run = vi.fn(async () => null);
  for (const os of ['win32', 'darwin', 'linux'] as const) expect(await folderPicker(os, () => true, run)!()).toBe(null);
  expect(run.mock.calls.map((args) => (args as unknown[])[0])).toEqual(['powershell.exe', 'osascript', 'zenity']);
  await folderPicker('linux', (name) => name === 'kdialog', run)!();
  expect(run).toHaveBeenLastCalledWith('kdialog', expect.any(Array));
  expect(folderPicker('linux', () => false, run)).toBe(null);
});
test.skipIf(!process.env.SAKKAN_FOLDER_SHOTS)(
  'headless Chrome: one-time login → setup card → live canvas',
  async () => {
    let login = '';
    const result = await startup(['--config', config, '--open'], {
      apiPort: 0,
      htmlPort: 0,
      adapters: false,
      select: async () => agent,
      openBrowser: async (url) => {
        login = url;
      },
    });
    close = result.close;
    const browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      executablePath: process.env.SAKKAN_CHROME,
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      await page.goto(login);
      await page.getByRole('heading', { name: '設定資料夾' }).waitFor();
      expect(await page.getByRole('button', { name: '開始使用' }).isDisabled()).toBe(true);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(process.env.SAKKAN_FOLDER_SHOTS!, 'setup.png') });
      await page.getByLabel('agent 的環境資料夾').fill(agent);
      await page.getByLabel('作品資料夾', { exact: true }).fill(works);
      await page.getByRole('button', { name: '開始使用' }).click();
      await page.locator('canvas').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.locator('.setup-card').count()).toBe(0);
      await page.screenshot({ path: join(process.env.SAKKAN_FOLDER_SHOTS!, 'canvas.png') });
    } finally {
      await browser.close();
    }
  },
  45000,
);
