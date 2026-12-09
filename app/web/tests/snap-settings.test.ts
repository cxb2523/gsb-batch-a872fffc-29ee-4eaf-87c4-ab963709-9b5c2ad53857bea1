import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { toggleSnap } from '../src/api/snapSettings';
import { loadSnapSettings, useSnapSettings } from '../src/api/snapState';
import { useSpace } from '../src/api/workspace';
import { actions, snapPaused } from '../src/input/actions';
import { bindingHint, matchKey } from '../src/input/match';
import { resolveBindings } from '../src/input/store';

const json = (value: unknown) => new Response(JSON.stringify(value));
afterEach(() => {
  vi.unstubAllGlobals();
  loadSnapSettings();
  useSpace.setState({ notice: null });
  vi.useRealTimers();
});

it('reads both switches and sends only the changed field, even with two changes pending', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: false, grid: true } }));
  vi.stubGlobal('fetch', fetch);
  expect(useSnapSettings.getState()).toEqual({ guides: true, grid: false });
  await api('getSettings', {});
  expect(useSnapSettings.getState()).toEqual({ guides: false, grid: true });
  fetch.mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: true, grid: true } }));
  fetch.mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: true, grid: false } }));
  await Promise.all([toggleSnap('guides'), toggleSnap('grid')]);
  expect(fetch.mock.calls.slice(1).map(([, options]) => JSON.parse(options.body))).toEqual([
    { snap: { guides: true } },
    { snap: { grid: false } },
  ]);
  expect(useSnapSettings.getState()).toEqual({ guides: true, grid: false });
});

it.each([
  ['other', "Ctrl+'"],
  ['mac', "⌘'"],
] as const)('matches the default grid toggle key on %s and shows the open/closed toast', async (platform, hint) => {
  vi.useFakeTimers();
  const bindings = resolveBindings(undefined, platform);
  expect(actions.toggleGridSnap.group).toBe('畫面');
  expect(bindingHint('toggleGridSnap', bindings, platform)).toBe(hint);
  expect(
    matchKey(
      { code: 'Quote', ctrlKey: platform === 'other', metaKey: platform === 'mac', altKey: false, shiftKey: false },
      { bindings, platform },
    ),
  ).toBe('toggleGridSnap');
  const fetch = vi.fn().mockResolvedValueOnce(json({ new_mark: 'click' }));
  vi.stubGlobal('fetch', fetch);
  await api('getSettings', {});
  fetch
    .mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: true, grid: true } }))
    .mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: true, grid: false } }));
  await toggleSnap('grid', true);
  expect(useSpace.getState().notice?.text).toBe('點格吸附：開');
  await toggleSnap('grid', true);
  expect(useSpace.getState().notice?.text).toBe('點格吸附：關');
});

it('uses the fixed drag modifier: Ctrl on Windows, Cmd on macOS, even when combined with Shift', () => {
  expect(actions.pauseSnap.fixed).toBe(true);
  for (const [platform, key, other] of [
    ['other', 'ctrlKey', 'metaKey'],
    ['mac', 'metaKey', 'ctrlKey'],
  ] as const) {
    const press = { ctrlKey: key === 'ctrlKey', metaKey: key === 'metaKey', shiftKey: true },
      wrong = { ctrlKey: other === 'ctrlKey', metaKey: other === 'metaKey' };
    expect(snapPaused(press, platform)).toBe(true);
    expect(snapPaused(wrong, platform)).toBe(false);
    expect(snapPaused({}, platform)).toBe(false);
  }
});
