import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { test } from './fixture.js';

test('missing settings return defaults, including agent_cursor and psd_max_mb', async ({ f }) => {
  const expected = {
    new_mark: 'click',
    user_name: 'User',
    avatars: {},
    ui_scale: 100,
    bubble_scale: 100,
    agent_cursor: true,
    psd_max_mb: 512,
  };
  expect((await f.call('getSettings')).json()).toEqual(expected);
  writeFileSync(join(f.env.platform, 'settings.json'), '{}');
  expect((await f.call('getSettings')).json()).toEqual(expected);
});

test('ignores legacy placement fields in stored settings.json and drops them on the next write', async ({ f }) => {
  const file = join(f.env.platform, 'settings.json');
  writeFileSync(
    file,
    JSON.stringify({
      new_mark: 'seen',
      placement: { side: 'left', gap: 24, offset: { x: 24, y: 0 } },
    }),
  );
  expect(await f.success('getSettings')).toEqual({
    new_mark: 'seen',
    user_name: 'User',
    avatars: {},
    ui_scale: 100,
    bubble_scale: 100,
    agent_cursor: true,
    psd_max_mb: 512,
  });
  await f.success('patchSettings', {}, { ui_scale: 300, agent_cursor: false });
  const persisted = JSON.parse(readFileSync(file, 'utf8'));
  expect(persisted).toMatchObject({ ui_scale: 300, new_mark: 'seen', agent_cursor: false, psd_max_mb: 512 });
  expect(persisted).not.toHaveProperty('placement');
});

test('display settings merge per field and persist across works', async ({ f }) => {
  await f.success('patchSettings', {}, { ui_scale: 300, agent_cursor: false });
  await f.success('patchSettings', {}, { bubble_scale: 55, psd_max_mb: 1024 });
  await f.success('createWork', {}, {});
  expect(await f.success('getSettings')).toEqual({
    new_mark: 'click',
    user_name: 'User',
    avatars: {},
    ui_scale: 300,
    bubble_scale: 55,
    agent_cursor: false,
    psd_max_mb: 1024,
  });
});

test('integer endpoints are inclusive; invalid display patches return a Chinese reason without changing settings', async ({
  f,
}) => {
  for (const [ui_scale, bubble_scale, agent_cursor, psd_max_mb] of [
    [50, 400, false, 128],
    [400, 50, true, 2048],
  ] as const) {
    expect(await f.success('patchSettings', {}, { ui_scale, bubble_scale, agent_cursor, psd_max_mb })).toMatchObject({
      ui_scale,
      bubble_scale,
      agent_cursor,
      psd_max_mb,
    });
  }
  const before = await f.success('getSettings');
  for (const [body, reason] of [
    [{ ui_scale: 49 }, '50～400'],
    [{ ui_scale: 401 }, '50～400'],
    [{ ui_scale: 55.5 }, '整數'],
    [{ bubble_scale: 49 }, '50～400'],
    [{ bubble_scale: 401 }, '50～400'],
    [{ bubble_scale: 99.5 }, '整數'],
    [{ psd_max_mb: 127 }, '128～2048'],
    [{ psd_max_mb: 2049 }, '128～2048'],
    [{ psd_max_mb: 512.5 }, '整數'],
    [{ placement: { side: 'left' } }, '無效'],
  ] as const) {
    const response = await f.call('patchSettings', {}, body as never);
    expect(response.statusCode).toBe(400);
    expect(response.json().reason).toContain(reason);
  }
  expect(await f.success('getSettings')).toEqual(before);
});
