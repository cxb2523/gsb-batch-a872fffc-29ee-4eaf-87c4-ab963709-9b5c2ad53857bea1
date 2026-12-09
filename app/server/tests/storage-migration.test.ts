import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, vi } from 'vitest';
import { environment } from '../src/works/environment.js';
import { test } from './fixture.js';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

function makeLegacyWork(root: string, folder = 'archive') {
  const work = join(root, folder);
  mkdirSync(join(work, '.parallel'), { recursive: true });
  writeFileSync(join(work, 'work.db'), '');
  writeFileSync(join(work, '.parallel', 'handoff.json'), '{}');
  return work;
}

test('migrates a legacy-only root, platform data and work handoff files together', ({ f }) => {
  const dir = join(dirname(f.env.root), 'old');
  const legacy = join(dir, 'ParallelWorks');
  mkdirSync(join(legacy, '.parallel', 'cache'), { recursive: true });
  for (const name of ['token', 'browser-secret']) writeFileSync(join(legacy, '.parallel', name), '');
  makeLegacyWork(legacy);
  const env = environment(dir);
  expect(env.root).toBe(join(dir, 'SakkanWorks'));
  expect(env.thumbs).toBe(join(env.platform, 'cache', 'thumbs'));
  for (const name of ['token', 'browser-secret']) expect(existsSync(join(env.platform, name))).toBe(true);
  expect(existsSync(join(env.root, 'archive', '.sakkan', 'handoff.json'))).toBe(true);
  expect(existsSync(join(env.root, 'archive', '.parallel'))).toBe(false);
  expect(existsSync(legacy)).toBe(false);
  expect(environment(dir)).toEqual(env);
});

test('starts with the new root and migrates any remaining old settings', ({ f }) => {
  const dir = join(dirname(f.env.root), 'new');
  const root = join(dir, 'SakkanWorks');
  mkdirSync(join(root, '.parallel'), { recursive: true });
  makeLegacyWork(root);
  const env = environment(dir);
  expect(env.root).toBe(root);
  expect(existsSync(env.platform)).toBe(true);
  expect(existsSync(join(root, '.parallel'))).toBe(false);
  expect(existsSync(join(root, 'archive', '.sakkan', 'handoff.json'))).toBe(true);
});

test('refuses both root names with no changes to either directory', ({ f }) => {
  const old = join(f.dir, 'ParallelWorks');
  mkdirSync(join(old, '.parallel'), { recursive: true });
  expect(() => environment(f.dir)).toThrow('ParallelWorks 和 SakkanWorks 同時存在，請先手動處理');
  expect(existsSync(join(old, '.parallel'))).toBe(true);
  expect(existsSync(f.env.platform)).toBe(true);
});

test('creates a fresh Sakkan root when neither name exists', ({ f }) => {
  const dir = join(dirname(f.env.root), 'empty');
  mkdirSync(dir);
  const env = environment(dir);
  expect(env.root).toBe(join(dir, 'SakkanWorks'));
  expect(existsSync(env.thumbs)).toBe(true);
});

for (const kind of ['platform', 'work']) {
  test(`checks both settings names in a ${kind} before moving the root`, ({ f }) => {
    const dir = join(dirname(f.env.root), 'conflict');
    const root = join(dir, 'ParallelWorks');
    const work = makeLegacyWork(root);
    mkdirSync(join(root, '.parallel'));
    const parent = kind === 'platform' ? root : work;
    mkdirSync(join(parent, '.sakkan'));
    expect(() => environment(dir)).toThrow(`.parallel 和 .sakkan 同時存在，請先手動處理（${parent}）`);
    expect(existsSync(join(root, '.parallel'))).toBe(true);
    expect(existsSync(join(work, '.parallel', 'handoff.json'))).toBe(true);
    expect(existsSync(join(dir, 'SakkanWorks'))).toBe(false);
  });
}

test('rolls back the root, platform settings and prior work when a work directory rename fails', ({ f }) => {
  const dir = join(dirname(f.env.root), 'locked');
  const root = join(dir, 'ParallelWorks');
  const work = makeLegacyWork(root);
  const lockedWork = makeLegacyWork(root, 'locked');
  mkdirSync(join(root, '.parallel'));
  const movedRoot = join(dir, 'SakkanWorks');
  const locked = join(root, 'locked', '.parallel');
  const rename = vi.mocked(renameSync);
  const actual = rename.getMockImplementation()!;
  rename.mockImplementation((from, to) => {
    if (from === locked) throw Object.assign(new Error('directory is locked'), { code: 'EPERM' });
    actual(from, to);
  });
  try {
    expect(() => environment(dir)).toThrow(`無法將資料夾 ${locked} 改名`);
    expect(existsSync(join(root, '.parallel'))).toBe(true);
    expect(existsSync(join(root, '.sakkan'))).toBe(false);
    expect(existsSync(join(work, '.parallel', 'handoff.json'))).toBe(true);
    expect(existsSync(join(work, '.sakkan'))).toBe(false);
    expect(existsSync(join(lockedWork, '.parallel', 'handoff.json'))).toBe(true);
    expect(existsSync(movedRoot)).toBe(false);
  } finally {
    rename.mockImplementation(actual);
  }
  expect(existsSync(environment(dir).platform)).toBe(true);
});

test('migrates handoff files on the first scan after a legacy work is added', async ({ f }) => {
  const { folder } = await f.success('createWork', {}, {});
  const work = join(f.env.root, folder);
  await f.app.close();
  mkdirSync(join(work, '.parallel'));
  writeFileSync(join(work, '.parallel', 'handoff.json'), '{}');
  const { createServer } = await import('../src/http/app.js');
  const { app, recoverOrphanPermissions } = await createServer(f.env, { adapters: false });
  try {
    expect(existsSync(join(work, '.parallel'))).toBe(true);
    recoverOrphanPermissions();
    expect(existsSync(join(work, '.sakkan', 'handoff.json'))).toBe(true);
    expect(existsSync(join(work, '.parallel'))).toBe(false);
  } finally {
    await app.close();
  }
});
