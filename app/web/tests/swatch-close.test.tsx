import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadWebBundle } from './web-bundle';
import { rest } from '@sakkan/shared';
import { createServer } from '../../server/src/http/app';
import { newKeys } from '../../server/src/http/security';
import { environment } from '../../server/src/works/environment';
import {
  closeSwatchTray,
  finishTool,
  keepColor,
  resetArtist,
  startTool,
  toggleTool,
  useArtistTools,
} from '../src/canvas/artist/useArtistTools';

const sharp = createRequire(new URL('../../server/package.json', import.meta.url))(
  'sharp',
) as typeof import('../../server/node_modules/sharp');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

describe('swatch tray state and styling', () => {
  beforeEach(() => {
    resetArtist();
  });

  it('closes the tray without clearing history and reopens with preserved colors on eye toggle', () => {
    expect(useArtistTools.getState()).toEqual({ tool: null, colors: [], trayOpen: false });

    startTool({ kind: 'eye' });
    keepColor('#387389');
    keepColor('#FFE6BD');
    expect(useArtistTools.getState()).toEqual({
      tool: { kind: 'eye' },
      colors: ['#FFE6BD', '#387389'],
      trayOpen: true,
    });

    closeSwatchTray();
    expect(useArtistTools.getState()).toEqual({ tool: null, colors: ['#FFE6BD', '#387389'], trayOpen: false });

    toggleTool({ kind: 'eye' });
    expect(useArtistTools.getState()).toEqual({
      tool: { kind: 'eye' },
      colors: ['#FFE6BD', '#387389'],
      trayOpen: true,
    });
  });

  it('hides the tray on finishTool for eyedropper without clearing colors, and resets on work change', () => {
    startTool({ kind: 'eye' });
    keepColor('#112233');
    finishTool();
    expect(useArtistTools.getState()).toEqual({ tool: null, colors: ['#112233'], trayOpen: false });

    resetArtist();
    expect(useArtistTools.getState()).toEqual({ tool: null, colors: [], trayOpen: false });
  });

  it('scopes accent color to the leading header icon so the close icon stays subtle', () => {
    const css = readFileSync(new URL('../src/canvas/artist/artist.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.artist-tray header > svg\s*\{[^}]*color:\s*var\(--accent\)/);
    expect(css).toMatch(/\.artist-tray header button[\s\S]*?padding:\s*3px/);
  });
});

describe('swatch tray browser interactions', () => {
  type Win = Window & { Konva: typeof import('konva').default };
  let browser: Browser,
    page: Page,
    server: Awaited<ReturnType<typeof createServer>>,
    dir: string,
    origin: string,
    work: string,
    art: Buffer,
    files: Map<string, string | Uint8Array>,
    errors: string[];

  beforeAll(async () => {
    files = await loadWebBundle();
    browser = await chromium.launch(
      process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
    );
    art = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220"><rect width="160" height="220" fill="#387389"/><rect x="160" width="160" height="220" fill="#ffe6bd"/></svg>`,
      ),
    )
      .png()
      .toBuffer();
  }, 120_000);

  beforeEach(async () => {
    dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'sakkan-swatch-'));
    server = await createServer(environment(dir), { adapters: false, port: 0, keys: newKeys() });
    origin = await server.app.listen({ host: '127.0.0.1', port: 0 });
    page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(30_000);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname,
        content = files.get(path === '/' ? '/index.html' : path);
      return content === undefined
        ? route.continue()
        : route.fulfill({
            body: typeof content === 'string' ? content : Buffer.from(content),
            contentType:
              path === '/'
                ? 'text/html'
                : path.endsWith('.js')
                  ? 'text/javascript'
                  : path.endsWith('.css')
                    ? 'text/css'
                    : 'application/octet-stream',
          });
    });
    expect((await page.request.get(origin + server.loginPath, { maxRedirects: 0 })).status()).toBe(302);
    const wr = await page.request.post(origin + '/api/works', { data: { title: '色票收合測試' } });
    work = `${origin}/api/works/${rest.createWork.response.parse(await wr.json()).id}`;
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('.surface canvas').first().waitFor();
  }, 45_000);

  afterEach(async () => {
    try {
      await page?.close();
      await server?.app.close();
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
    expect(errors).toEqual([]);
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
  });

  it('closes via X button, Esc, and pasting a palette card while preserving history when reopened with I', async () => {
    const res = await page.request.post(work + '/upload', {
      multipart: { kind: 'file', bytes: { name: '色塊.png', mimeType: 'image/png', buffer: art }, x: '220', y: '180' },
    });
    expect(res.status(), await res.text()).toBe(200);
    const { item } = rest.upload.response.parse(await res.json());
    await page.waitForFunction((id) => {
      const s = (window as Win).Konva?.stages[0];
      return !!s
        ?.findOne('#' + id)
        ?.findOne('Image')
        ?.getAttr('image');
    }, item.id);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const tray = page.getByRole('complementary', { name: '吸色色票暫存' });
    const eyeArea = page.locator('.eye-area');

    // Open eyedropper with I and pick two distinct colors.
    await page.keyboard.press('KeyI');
    await tray.waitFor();
    await page.mouse.click(260, 240);
    await page.mouse.click(440, 240);
    await expect.poll(() => tray.locator('.swatch-row').count()).toBe(2);
    const picked = await tray.locator('.swatch-row').allTextContents();

    // 1. Clicking the X close button hides the tray and exits eyedropper without clearing history.
    await tray.getByRole('button', { name: '關閉色票暫存' }).click();
    await tray.waitFor({ state: 'detached' });
    await eyeArea.waitFor({ state: 'detached' });

    // Re-opening with I restores the tray with preserved history.
    await page.keyboard.press('KeyI');
    await tray.waitFor();
    expect(await tray.locator('.swatch-row').allTextContents()).toEqual(picked);

    // 2. Pressing Esc hides the tray without clearing history.
    await page.keyboard.press('Escape');
    await tray.waitFor({ state: 'detached' });
    await eyeArea.waitFor({ state: 'detached' });

    await page.keyboard.press('KeyI');
    await tray.waitFor();
    expect(await tray.locator('.swatch-row').allTextContents()).toEqual(picked);

    // 3. Pasting a palette card auto-hides the tray after upload succeeds without clearing history.
    const [upload] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/upload')),
      tray.getByRole('button', { name: '貼成畫布色票卡' }).click(),
    ]);
    expect(upload.status()).toBe(200);
    await tray.waitFor({ state: 'detached' });
    await eyeArea.waitFor({ state: 'detached' });

    await page.keyboard.press('KeyI');
    await tray.waitFor();
    expect(await tray.locator('.swatch-row').allTextContents()).toEqual(picked);

    // 4. Esc also hides the tray when it remains open after closing another tool (e.g. Spotlight search).
    await page.keyboard.press(`${mod}+k`);
    const search = page.getByRole('dialog', { name: '搜尋畫布' });
    await search.waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    await tray.waitFor();
    await eyeArea.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await tray.waitFor({ state: 'detached' });

    await page.keyboard.press('KeyI');
    await tray.waitFor();
    expect(await tray.locator('.swatch-row').allTextContents()).toEqual(picked);
  }, 60_000);
});
