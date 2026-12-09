import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as reservePort } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page } from 'playwright-core';
import { api, events, uploadFile, workEvents } from '../src/api/client';
import { checkConnection, disconnected } from '../src/api/connection';
import { DisconnectedError } from '../src/api/apiError';

const id = '01J123456789ABCDEFGHJKMNPQ';
const networkError = new TypeError('Failed to fetch');
const fetch = vi.fn<typeof globalThis.fetch>();
class Stream extends EventTarget {
  static all: Stream[] = [];
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    Stream.all.push(this);
  }
}
describe('connection monitoring', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', Stream);
    vi.stubGlobal('fetch', fetch.mockReset());
  });
  afterEach(async () => {
    fetch.mockResolvedValue(Response.json({ ok: true }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(disconnected.getState()).toBe(false);
    Stream.all = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('confirms a broken stream once, polls every two seconds and resets only the current work', async () => {
    fetch.mockRejectedValue(networkError);
    const stopGlobal = workEvents(vi.fn(), vi.fn());
    const old = vi.fn(),
      current = vi.fn();
    const stopOld = events(id, 9, old);
    try {
      Stream.all.forEach((s) => s.onerror!());
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/health', expect.objectContaining({ cache: 'no-store' }));
      expect(disconnected.getState()).toBe(true);
      expect(Stream.all.every((s) => s.close.mock.calls.length === 1)).toBe(true);
      stopOld();
      const stopCurrent = events(id, 15, current);
      try {
        await vi.advanceTimersByTimeAsync(2000);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(Stream.all).toHaveLength(2);
        fetch.mockResolvedValue(Response.json({ ok: true }));
        await vi.advanceTimersByTimeAsync(2000);
        expect(disconnected.getState()).toBe(false);
        expect(Stream.all.slice(2).map((s) => s.url)).toEqual(['/api/events', `/api/works/${id}/events?after=15`]);
        expect(old).not.toHaveBeenCalled();
        expect(current).toHaveBeenCalledExactlyOnceWith({ type: 'snapshot.reset', seq: 15, payload: {} });
        await vi.advanceTimersByTimeAsync(4000);
        expect(fetch).toHaveBeenCalledTimes(3);
      } finally {
        stopCurrent();
      }
    } finally {
      stopOld();
      stopGlobal();
    }
  });

  it('checks ordinary and multipart requests even without a broken SSE stream and never replays them', async () => {
    fetch.mockRejectedValue(networkError);
    const results = await Promise.allSettled([
      api('undo', { params: { id } }),
      uploadFile(id, new File([], 'a'), false),
    ]);
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof DisconnectedError)).toBe(true);
    expect(disconnected.getState()).toBe(true);
    await expect(api('listWorks', {})).rejects.toBeInstanceOf(DisconnectedError);
    const urls = fetch.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url === '/api/health')).toHaveLength(1);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  });

  it('preserves HTTP and validation errors; a single network failure with a reachable server stays local', async () => {
    fetch.mockResolvedValueOnce(Response.json({ reason: '作品已鎖定' }, { status: 403 }));
    await expect(api('listWorks', {})).rejects.toThrow('作品已鎖定');
    fetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(api('listWorks', {})).rejects.toThrow('503');
    fetch.mockResolvedValueOnce(Response.json({ invalid: true }));
    await expect(api('listWorks', {})).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
    fetch.mockRejectedValueOnce(networkError).mockResolvedValueOnce(Response.json({ ok: true }));
    await expect(api('listWorks', {})).rejects.toBe(networkError);
    expect(disconnected.getState()).toBe(false);
    expect(fetch.mock.lastCall?.[0]).toBe('/api/health');
  });

  it('distinguishes an unavailable backend behind a proxy from a reachable server reporting a session error', async () => {
    fetch.mockResolvedValueOnce(Response.json({}, { status: 502 }));
    expect(await checkConnection()).toBe(true);
    fetch.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(disconnected.getState()).toBe(false);
  });

  it('times out an unresponsive probe without waiting for another SSE or user action', async () => {
    fetch.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new Error('timeout')));
        }),
    );
    const confirming = checkConnection();
    await vi.advanceTimersByTimeAsync(1500);
    expect(await confirming).toBe(true);
    expect(disconnected.getState()).toBe(true);
  });

  it('closes still-open streams if an ordinary request detects the outage first', async () => {
    const stop = events(id, 3, vi.fn());
    try {
      fetch.mockRejectedValue(networkError);
      await expect(api('listWorks', {})).rejects.toBeInstanceOf(DisconnectedError);
      expect(Stream.all[0].close).toHaveBeenCalledOnce();
      expect(disconnected.getState()).toBe(true);
    } finally {
      stop();
    }
  });
});

async function confirmOutage(page: Page, path: string, stop: () => Promise<void>, directory: string) {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { disconnectNotices: seen });
    new MutationObserver(() => {
      const notice = document.querySelector('.toast')?.textContent;
      if (notice) seen.push(notice);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const started = Date.now();
  await stop();
  const banner = page.getByRole('alert');
  await banner.waitFor({ timeout: 3000 });
  const elapsed = Date.now() - started;
  expect(elapsed).toBeLessThan(3000);
  expect(await banner.innerText()).toMatch(/Sakkan 已經關掉了，重新點 Start-Sakkan.cmd 開啟\s*連回來這條會自己消失/);
  expect(await banner.boundingBox()).toMatchObject({ x: 0, y: 0, width: 1200 });
  expect(await banner.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(201, 55, 60)');
  await page.mouse.click(440, 420);
  const viewportFailure = page.waitForEvent(
    'requestfailed',
    (r) => r.method() === 'PATCH' && new URL(r.url()).pathname === path,
  );
  await page.mouse.move(440, 420);
  await page.mouse.down();
  await page.mouse.move(510, 465, { steps: 6 });
  await page.mouse.up();
  await viewportFailure;
  expect(await page.locator('.toast').count()).toBe(0);
  await page.screenshot({ path: join(directory, 'disconnected.png') });
  return elapsed;
}

async function configureTestServer(program: string) {
  const reservation = reservePort();
  await new Promise<void>((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = reservation.address();
  await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())));
  if (!address || typeof address === 'string') throw Error('Expected a random TCP port');
  const port = address.port;
  vi.doMock('@sakkan/shared', async (original) => ({
    ...(await original<typeof import('@sakkan/shared')>()),
    API_PORT: port,
  }));
  vi.doMock('../../server/src/works/paths', async (original) => ({
    ...(await original<typeof import('../../server/src/works/paths')>()),
    programRoot: program,
  }));
  return port;
}

// Opt-in acceptance test. The app, login, both event streams and transport are real; only the production
// port and static-file directory are relocated so no installed Sakkan or workspace is touched.
const evidence = process.env.SAKKAN_DISCONNECT_EVIDENCE;
it.skipIf(!evidence)(
  'recovers the same browser tab after stopping and restarting Sakkan',
  async () => {
    const { chromium } = await import('playwright-core');
    const { build } = await import('vite');
    const { DatabaseSync } = await import('node:sqlite');
    const { worksName } = await import('../../server/src/works/storage-migration');
    const dir = await mkdtemp(join(evidence!, 'run-'));
    const program = join(dir, 'program');
    const env = join(dir, 'environment');
    console.log('Temporary acceptance directory:', dir);
    let context: BrowserContext | undefined;
    let stop: (() => Promise<void>) | undefined;
    const silent = vi.spyOn(console, 'log').mockImplementation(() => {}); // Do not print one-time login URLs.
    try {
      const port = await configureTestServer(program);
      await build({
        root: fileURLToPath(new URL('..', import.meta.url)),
        configFile: false,
        logLevel: 'error',
        esbuild: { jsx: 'automatic' },
        build: { target: 'es2022', outDir: join(program, 'app', 'web', 'dist') },
      });
      const { startup } = await import('../../server/src/startup');
      const start = async (openBrowser: (url: string) => Promise<void>) => {
        const result = await startup(['--env', env, '--open'], { apiPort: port, htmlPort: 0, openBrowser });
        if (!result.close) throw Error('Could not start isolated Sakkan');
        stop = result.close;
      };
      context = await chromium.launchPersistentContext(join(dir, 'profile'), {
        ...(process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' }),
        headless: true,
        viewport: { width: 1200, height: 760 },
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      let workStreams = 0,
        globalStreams = 0,
        reads = 0;
      const failures: string[] = [];
      page.on('response', (r) => {
        const path = new URL(r.url()).pathname;
        if (r.ok() && path === '/api/events') globalStreams++;
        if (r.ok() && /^\/api\/works\/[^/]+\/events$/.test(path)) workStreams++;
        if (r.ok() && r.request().method() === 'GET' && /^\/api\/works\/[^/]+$/.test(path)) reads++;
      });
      page.on('requestfailed', (r) => {
        failures.push(`${r.method()} ${new URL(r.url()).pathname}`);
      });
      await start(async (url) => {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
      });
      const title = page.locator('.work-title');
      await title.waitFor();
      await vi.waitFor(() => expect([workStreams, globalStreams]).toEqual([1, 1]));
      const origin = `http://127.0.0.1:${port}`;
      const [work] = await (await context.request.get(`${origin}/api/works`)).json();
      const path = `/api/works/${work.id}`;
      const seed = await context.request.patch(origin + path, { data: { title: '斷線測試作品' } });
      expect(seed.ok()).toBe(true);
      await page.getByText('斷線測試作品', { exact: true }).waitFor();
      const before = reads;
      const elapsed = await confirmOutage(page, path, stop!, evidence!);
      stop = undefined;
      // Change only this test work while Sakkan is closed, without publishing a replayable event.
      const db = new DatabaseSync(join(env, worksName, work.folder, 'work.db'));
      try {
        db.prepare('UPDATE works SET title=?, rev=rev+1 WHERE id=?').run('重開後的作品內容', work.id);
      } finally {
        db.close();
      }
      await start(async () => {});
      await page.getByRole('status').filter({ hasText: '已重新連上 Sakkan' }).waitFor();
      await page.getByText('重開後的作品內容', { exact: true }).waitFor();
      expect(await page.getByRole('alert').count()).toBe(0);
      expect(reads).toBe(before + 1);
      await vi.waitFor(() => expect([workStreams, globalStreams]).toEqual([2, 2]));
      await page.screenshot({ path: join(evidence!, 'reconnected.png') });
      const notices = await page.evaluate(() => (window as Window & { disconnectNotices: string[] }).disconnectNotices);
      expect(notices.join(' ')).not.toMatch(/failed to fetch|無法連上 Sakkan/i);
      console.info(
        `Real Sakkan, random port ${port}: banner ${elapsed} ms; failed canvas PATCH confirmed; work snapshot re-read once; both SSE streams reopened; capsules: ${[...new Set(notices)].join(' ')}; failed health requests: ${failures.filter((s) => s === 'GET /api/health').length}`,
      );
    } finally {
      await context?.close();
      await stop?.();
      vi.doUnmock('@sakkan/shared');
      vi.doUnmock('../../server/src/works/paths');
      silent.mockRestore();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
  120_000,
);
