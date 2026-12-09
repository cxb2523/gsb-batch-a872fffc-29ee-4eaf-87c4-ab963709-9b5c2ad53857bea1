import { afterEach, expect, test, vi } from 'vitest';
import { launchLocalChrome } from '../src/platform/chrome.js';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright-core', () => ({ chromium: { launch } }));

afterEach(() => {
  vi.unstubAllEnvs();
  launch.mockReset();
});

test('tries installed Chrome, Edge, then only the configured executable', async () => {
  vi.stubEnv('SAKKAN_CHROME', 'C:/browser/chrome.exe');
  const browser = { close: vi.fn() };
  launch
    .mockRejectedValueOnce(new Error('no Chrome'))
    .mockRejectedValueOnce(new Error('no Edge'))
    .mockResolvedValueOnce(browser);
  await expect(launchLocalChrome()).resolves.toBe(browser);
  expect(launch.mock.calls.map(([options]) => options)).toEqual([
    { channel: 'chrome', chromiumSandbox: true, timeout: 10_000 },
    { channel: 'msedge', chromiumSandbox: true, timeout: 10_000 },
    { executablePath: 'C:/browser/chrome.exe', chromiumSandbox: true, timeout: 10_000 },
  ]);
});

test('does not search arbitrary browsers or download Chromium when no candidate is installed', async () => {
  vi.stubEnv('SAKKAN_CHROME', '');
  launch.mockRejectedValue(new Error('not installed'));
  await expect(launchLocalChrome()).resolves.toBeUndefined();
  expect(launch.mock.calls.map(([options]) => options)).toEqual([
    { channel: 'chrome', chromiumSandbox: true, timeout: 10_000 },
    { channel: 'msedge', chromiumSandbox: true, timeout: 10_000 },
  ]);
});
