import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { ulid } from 'ulid';
import { expect, vi } from 'vitest';
import { AVATAR_TARGETS, MAX_AVATAR_BYTES, rest } from '@sakkan/shared';
import { host, test, type TestEnv } from './fixture.js';
import { conversation, png } from './discussion-fixture.js';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, rmSync: vi.fn(fs.rmSync) };
});

function imageForm(bytes: Buffer) {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)]), 'original.bin');
  return form;
}
async function upload(f: TestEnv, target: string, form: FormData) {
  const url = `/api/settings/avatars/${target}`;
  const request = new Request(`http://${host}${url}`, { method: 'POST', body: form });
  return f.inject({
    url,
    method: 'POST',
    headers: { 'content-type': request.headers.get('content-type')! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}
const settingsFile = (f: TestEnv) => join(f.env.platform, 'settings.json');

test('new and legacy settings default to User; name changes trim, validate and persist alongside old preferences', async ({
  f,
}) => {
  const profile = { user_name: 'User', avatars: {} };
  expect((await f.call('getSettings')).json()).toMatchObject(profile);
  writeFileSync(settingsFile(f), JSON.stringify({ new_mark: 'seen', placement: 'below' }));
  expect(await f.success('getSettings')).toMatchObject({ ...profile, new_mark: 'seen' });
  const name = '安'.repeat(30);
  const settings = await f.success('patchSettings', {}, { user_name: `  ${name}  ` });
  expect(settings).toMatchObject({ user_name: name, avatars: {}, new_mark: 'seen' });
  for (const [body, reason] of [
    [{ user_name: ' \n ' }, '名稱不能空白'],
    [{ user_name: name + '安' }, '名稱最多 30 個字'],
    [{ user_name: '改名', avatars: { user: 'unmanaged.png' } }, '無效'],
  ] as const) {
    const response = await f.call('patchSettings', {}, body);
    expect(response.statusCode).toBe(400);
    expect(response.json().reason).toContain(reason);
  }
  expect(await f.success('getSettings')).toEqual(settings);
  expect(JSON.parse(readFileSync(settingsFile(f), 'utf8'))).toEqual(settings);
});

test('every target keeps its own avatar across concurrent uploads, a rename, replacement and reset', async ({ f }) => {
  const form = imageForm(await png(80, 50, '#1248aa'));
  const folder = join(f.env.platform, 'avatars');
  await Promise.all([
    ...AVATAR_TARGETS.map(async (target) => {
      const response = await upload(f, target, form);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().avatars[target]).toMatch(new RegExp(`^${target}-[0-9A-HJKMNP-TV-Z]{26}\\.png$`));
    }),
    f.success('patchSettings', {}, { user_name: '阿晴' }),
  ]);
  const settings = await f.success('getSettings');
  expect(settings.user_name).toBe('阿晴');
  expect(Object.keys(settings.avatars).sort()).toEqual([...AVATAR_TARGETS].sort());
  expect(readdirSync(folder).sort()).toEqual(Object.values(settings.avatars).sort());
  const oldFile = settings.avatars.user!;
  const replacement = await upload(f, 'user', imageForm(await png(8, 24, '#aaaaff')));
  expect(replacement.statusCode, replacement.body).toBe(200);
  const file = rest.uploadAvatar.response.parse(replacement.json()).avatars.user!;
  expect(file).not.toBe(oldFile);
  expect(existsSync(join(folder, oldFile))).toBe(false);
  expect((await f.call('avatarFile', { file: oldFile })).statusCode).toBe(404);
  const { user, ...others } = settings.avatars;
  expect(await f.success('deleteAvatar', { target: 'user' })).toEqual({ ...settings, avatars: others });
  expect(existsSync(join(folder, file))).toBe(false);
  expect(readdirSync(folder).sort()).toEqual(Object.values(others).sort());
  expect((await f.call('deleteAvatar', { target: 'user' })).statusCode).toBe(200);
  expect(JSON.parse(readFileSync(settingsFile(f), 'utf8'))).toEqual({ ...settings, avatars: others });
});

test('locked old files cannot turn a committed avatar replacement or removal into a failure', async ({ f }) => {
  const form = imageForm(await png(8, 8, 'red'));
  const first = await upload(f, 'pi', form);
  expect(first.statusCode).toBe(200);
  const folder = join(f.env.platform, 'avatars');
  let locked = join(folder, first.json().avatars.pi),
    code = 'EBUSY';
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(rmSync).mockImplementation((path, opts) => {
    if (path === locked) throw Object.assign(Error('locked'), { code });
    fs.rmSync(path, opts);
  });
  try {
    const replaced = await upload(f, 'pi', form);
    expect(replaced.statusCode, replaced.body).toBe(200);
    expect(await f.success('getSettings')).toEqual(replaced.json());
    const file = replaced.json().avatars.pi;
    expect(join(folder, file)).not.toBe(locked);
    expect(existsSync(locked)).toBe(true);
    expect((await f.call('avatarFile', { file })).statusCode).toBe(200);
    locked = join(folder, file);
    code = 'EPERM';
    const reset = await f.success('deleteAvatar', { target: 'pi' });
    expect(reset.avatars.pi).toBeUndefined();
    expect(await f.success('getSettings')).toEqual(reset);
    expect(existsSync(locked)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  } finally {
    vi.mocked(rmSync).mockImplementation(fs.rmSync);
    warn.mockRestore();
  }
});

test('avatar download requires the browser cookie and serves an EXIF-oriented, centre-cropped immutable PNG', async ({
  f,
}) => {
  // A sideways 8×4 image: green edges must be cropped, middle red/blue stripes must become horizontal.
  const pixels = Buffer.alloc(8 * 4 * 3);
  for (let i = 0; i < 32; i++) {
    const x = i % 8;
    pixels[3 * i + (x < 2 || x >= 6 ? 1 : x < 4 ? 0 : 2)] = 255;
  }
  const input = await sharp(pixels, { raw: { width: 8, height: 4, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .png()
    .toBuffer();
  const uploaded = await upload(f, 'user', imageForm(input));
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const file = uploaded.json().avatars.user;
  const url = `/api/settings/avatars/${file}`;
  expect((await f.app.inject({ url, headers: { host } })).statusCode).toBe(401);
  const downloaded = await f.call('avatarFile', { file });
  expect(downloaded.statusCode).toBe(200);
  expect(downloaded.headers).toMatchObject({
    'content-type': 'image/png',
    'cache-control': 'private, max-age=31536000, immutable',
  });
  expect(downloaded.rawPayload).toEqual(readFileSync(join(f.env.platform, 'avatars', file)));
  const image = sharp(downloaded.rawPayload);
  expect(await image.metadata()).toMatchObject({ format: 'png', width: 256, height: 256 });
  const raw = await image.removeAlpha().raw().toBuffer();
  const color = (x: number, y: number) => [...raw.subarray((y * 256 + x) * 3, (y * 256 + x) * 3 + 3)];
  expect(color(40, 50)[0]).toBeGreaterThan(245);
  expect(color(40, 205)[2]).toBeGreaterThan(245);
});

test('invalid or oversized multipart uploads return 400 without replacing the current image; unsafe filenames are rejected', async ({
  f,
}) => {
  const bytes = await png(16, 16, 'green');
  // Inclusive boundary: trailing PNG data brings a valid image to exactly 8 MiB.
  const exact = Buffer.alloc(MAX_AVATAR_BYTES);
  bytes.copy(exact);
  const good = await upload(f, 'pi', imageForm(exact));
  expect(good.statusCode, good.body).toBe(200);
  const original = good.json();
  const duplicate = imageForm(bytes);
  duplicate.append('file', new Blob(['second']), 'second.bin');
  const extra = imageForm(bytes);
  extra.set('unexpected', 'field');
  const wrong = new FormData();
  wrong.set('bytes', new Blob(['wrong field']), 'wrong.png');
  for (const form of [
    new FormData(),
    duplicate,
    extra,
    wrong,
    imageForm(Buffer.alloc(0)),
    imageForm(Buffer.from('not an image')),
    imageForm(bytes.subarray(0, 40)),
    imageForm(Buffer.concat([exact, Buffer.alloc(1)])),
  ]) {
    const invalid = await upload(f, 'pi', form);
    expect(invalid.statusCode, invalid.body).toBe(400);
  }
  expect((await f.call('uploadAvatar', { target: 'pi' }, { file: 'not multipart' })).statusCode).toBe(400);
  expect((await upload(f, 'unknown', imageForm(bytes))).statusCode).toBe(400);
  expect((await f.call('deleteAvatar', { target: 'unknown' })).statusCode).toBe(400);
  expect((await f.call('avatarFile', { file: 'missing.png' })).statusCode).toBe(404);
  for (const file of ['..%2Foutside.png', '..%5Coutside.png', 'settings.json', 'image.png.tmp'])
    expect((await f.call('avatarFile', { file })).statusCode).toBe(400);
  expect(await f.success('getSettings')).toEqual(original);
  expect(readdirSync(join(f.env.platform, 'avatars'))).toEqual([original.avatars.pi]);
});

test('renaming after messages and edits updates handoff speaker labels and history conflict reasons', async ({ f }) => {
  const { id, session, body } = await conversation(f);
  await f.success('createMessage', { id }, body);
  const text = '請調整配色';
  await f.success('createMessage', { id }, { ...body, client_key: ulid(), text });
  const item = await f.success('createItem', { id }, { kind: 'note' });
  const [step] = await f.success('listHistory', { id });
  await f.success('patchItem', { id, item_id: item.id }, { x: 100, rev: item.rev });
  for (const user_name of ['User', '🐻小安']) {
    if (user_name !== 'User') await f.success('patchSettings', {}, { user_name });
    const { summary } = await f.success('handoffSummary', { id, session_id: session.id }, {});
    expect(summary).toContain(`${user_name}：${text}`);
    const conflict = await f.call('revert', { id, history_id: step.id });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().reason).toContain(`這一步之後 ${user_name} 改過`);
  }
});
