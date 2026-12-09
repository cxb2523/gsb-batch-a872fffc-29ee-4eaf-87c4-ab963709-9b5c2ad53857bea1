import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { loadWebBundle } from './web-bundle';
import { rest, sandboxOrigin, type RequestOf, type ResponseOf, type Version } from '@sakkan/shared';
import { createServer } from '../../server/src/http/app';
import { newKeys } from '../../server/src/http/security';
import * as origins from '../../server/src/http/origins';
import { createSandbox } from '../../server/src/sandbox/server';
import { environment } from '../../server/src/works/environment';
import { illustration } from '../src/api/fixtures';

const sharp = createRequire(new URL('../../server/package.json', import.meta.url))(
  'sharp',
) as typeof import('../../server/node_modules/sharp');
const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
const evidence = process.env.SAKKAN_COMPARE_EVIDENCE;
let files: Map<string, string | Uint8Array>, browser: Browser, page: Page;
let server: Awaited<ReturnType<typeof createServer>>, sandbox: ReturnType<typeof createSandbox>, dir: string;
let origin: string, sandboxPort: string, workUrl: string, errors: string[], assets: Set<string>;
let art: Buffer[], study: ResponseOf<'upload'>, coast: ResponseOf<'upload'>, v2: Version;
const sandboxUrl = sandboxOrigin('127.0.0.1');
const live = () => page.locator('.media-live-page iframe');
const frame = () => page.frameLocator('.media-live-page iframe');
const slider = () => frame().getByRole('slider', { name: '對比分割線' });
const button = (name: string) => frame().getByRole('button', { name, exact: true });
const entry = () => page.getByRole('button', { name: '對比版本' });
const bodySide = (v: Version) => ({ item_id: v.item_id, version_id: v.id });

beforeAll(async () => {
  files = await loadWebBundle();
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
  art = await Promise.all(
    [1, 2, 5].map(async (i) =>
      sharp(Buffer.from(decodeURIComponent(illustration(i).split(',')[1])))
        .resize(1280, 900)
        .png()
        .toBuffer(),
    ),
  );
  if (evidence) await mkdir(evidence, { recursive: true });
}, 120_000);
async function upload(name: string, i: number, x: number, y = 160) {
  const res = await page.request.post(workUrl + '/upload', {
    multipart: { file: { name, mimeType: 'image/png', buffer: art[i] }, x: String(x), y: String(y) },
  });
  expect(res.status(), await res.text()).toBe(200);
  const r = rest.upload.response.parse(await res.json());
  const resize = await page.request.patch(workUrl + '/items/' + r.item.id, {
    data: { rev: r.item.rev, w: 192, h: 135, data_json: { name: name.replace(/\.png$/, '') } },
  });
  expect(resize.status(), await resize.text()).toBe(200);
  return r;
}
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'compare-web-'));
  server = await createServer(environment(dir), { adapters: false, port: 0, keys: newKeys() });
  origin = await server.app.listen({ host: '127.0.0.1', port: 0 });
  // Keep the production bridge and CSP origin checks intact, relocating only the parent port.
  const allowed = origins.canvasOrigins;
  const relocate = vi
    .spyOn(origins, 'canvasOrigins')
    .mockImplementation((dev, port = Number(new URL(origin).port)) => allowed(dev, port));
  try {
    sandbox = createSandbox(server.works, { port: 0 });
  } finally {
    relocate.mockRestore();
  }
  sandboxPort = await sandbox.listen({ host: '127.0.0.1', port: 0 });
  page = await browser.newPage({
    viewport: { width: 1440, height: 990 },
    reducedMotion: 'reduce',
    deviceScaleFactor: 1.5,
  });
  page.setDefaultTimeout(15_000);
  errors = [];
  assets = new Set();
  page.on('pageerror', (e) => errors.push(e.message));
  // Use the real 8801 URL in the browser, but forward its HTTP requests to OUR isolated Fastify listener.
  // Never connect to either port of a user's running Sakkan. No page, bridge, image or API is mocked.
  await page.route(sandboxUrl + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    assets.add(path);
    const response = await route.fetch({ url: sandboxPort + path });
    if (response.status() !== 200) errors.push(`sandbox ${response.status()} ${path}`);
    await route.fulfill({ response });
  });
  await page.route(origin + '/**', (route) => {
    const path = new URL(route.request().url()).pathname,
      file = files.get(path === '/' ? '/index.html' : path);
    if (file === undefined) return route.continue();
    return route.fulfill({
      body: typeof file === 'string' ? file : Buffer.from(file),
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
  const work = server.works.create('日暮山稜 · 色稿研究');
  workUrl = `${origin}/api/works/${work.id}`;
  const bg = await page.request.patch(workUrl, {
    data: { background_json: { kind: 'none', grid: 0.5, pattern: 'dots' } },
  });
  expect(bg.status()).toBe(200);
  study = await upload('山稜色稿.png', 0, 68);
  coast = await upload('遠海藍調.png', 2, 340, 165);
  const warm = await upload('暖光來源.png', 1, 3200);
  const { id: parent_version_id, item_id, num, poster_sha, created_at, created_by, ...fields } = study.version;
  const version = await page.request.post(workUrl + '/items/' + item_id + '/versions', {
    data: { ...fields, parent_version_id, blob_sha: warm.version.blob_sha },
  });
  expect(version.status(), await version.text()).toBe(200);
  v2 = rest.createVersion.response.parse(await version.json());
  await page.goto(origin);
  await page.locator('.surface canvas').first().waitFor();
}, 30_000);
afterEach(async () => {
  try {
    await page?.close();
    await sandbox?.close();
    await server?.app.close();
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
});
async function shot(name: string) {
  if (!evidence) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(evidence, name + '.png'), scale: 'css' });
}
async function open(trigger: Locator, expected: RequestOf<'createCompareCard'>['body']) {
  const response = page.waitForResponse(
    (r) => r.url() === workUrl + '/compare-card' && r.request().method() === 'POST',
  );
  await trigger.click();
  const r = await response;
  expect(r.request().postDataJSON()).toEqual(expected);
  expect(r.status(), await r.text()).toBe(200);
  const card = rest.createCompareCard.response.parse(await r.json());
  await slider().waitFor();
  await expect
    .poll(() =>
      slider().evaluate(
        (n) =>
          Boolean((window as Window & { __sakkanReady?: boolean }).__sakkanReady) &&
          [...document.images].every((i) => i.complete && i.naturalWidth === 1280) &&
          (n as HTMLCanvasElement).width === Math.round(innerWidth * devicePixelRatio),
      ),
    )
    .toBe(true);
  expect(await live().getAttribute('src')).toBe(`${sandboxUrl}/p/${card.item.work_id}/${card.version.id}/index.html`);
  expect(await live().getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
  expect(await slider().evaluate((n) => (n.clientWidth * n.clientHeight) / (innerWidth * innerHeight))).toBeGreaterThan(
    0.8,
  );
  expect(await page.locator('.compare-backdrop,dialog:modal').count()).toBe(0);
  expect([...assets].map((p) => p.split('/').at(-1))).toEqual(
    expect.arrayContaining(['bridge.js', 'index.html', 'left.png', 'right.png']),
  );
  const scene = rest.getWork.response.parse(await (await page.request.get(workUrl)).json());
  expect(scene.items.filter((t) => t.kind === 'html')).toMatchObject([
    { id: card.item.id, current_version: { poster_sha: card.version.poster_sha, mime: 'text/html' } },
  ]);
  return card;
}
async function canvasPixel(canvas: Locator, x: number, y: number) {
  return canvas.evaluate(
    (node, at) => {
      const c = node as HTMLCanvasElement,
        r = c.getBoundingClientRect();
      return Array.from(
        c
          .getContext('2d')!
          .getImageData(
            Math.floor(((at.x - r.x) * c.width) / r.width),
            Math.floor(((at.y - r.y) * c.height) / r.height),
            1,
            1,
          ).data,
      );
    },
    { x, y },
  );
}
const colorDistance = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const split = (n: number) => expect.poll(() => slider().getAttribute('aria-valuenow')).toBe(String(n));
const zoom = (n: string) => expect.poll(() => frame().locator('output').textContent()).toBe(n);
const labels = () => frame().locator('.side span').allTextContents();

it('creates a version compare on canvas, operates its real sandbox canvas, then keeps the exact captured frame on Escape', async () => {
  await page.mouse.click(140, 215);
  const card = await open(entry(), {
    left: bodySide(study.version),
    right: bodySide(v2),
    anchor_item_id: study.item.id,
  });
  expect(await labels()).toEqual(['山稜色稿 · v1', '山稜色稿 · v2']);
  await zoom('59%');
  await split(50);
  const b = (await slider().boundingBox())!,
    x = (p: number) => b.x + p * b.width,
    y = b.y + b.height * 0.63;
  const move = (p: number) => page.mouse.move(x(p), y, { steps: 5 });
  const patch = { x: x(0.62), y: b.y + Math.round(b.height * 0.24) };
  // This patch changes from the warm sky to the cool sky when the divider moves past 62%.
  const initialPixel = await canvasPixel(slider(), patch.x - b.x, patch.y - b.y);
  await shot('01-versions-live');
  await move(0.5);
  await page.mouse.down();
  await move(0.28);
  await page.mouse.up();
  await split(28);
  await move(0.77);
  await split(28);
  const follow = frame().getByRole('switch', { name: '跟隨滑鼠' });
  expect(await follow.getAttribute('aria-checked')).toBe('false');
  await follow.click();
  await move(0.77);
  await split(77);
  await button('100%').click();
  await zoom('100%');
  await button('放大').click();
  await zoom('125%');
  await button('縮小').click();
  await zoom('100%');
  // Follow pauses while panning. Different canvas pixels prove it was the artwork that moved.
  const crop = () => slider().evaluate((n) => (n as HTMLCanvasElement).toDataURL());
  await move(0.71);
  await split(71);
  const beforePan = await crop();
  await page.mouse.down();
  await move(0.59);
  await page.mouse.up();
  await split(71);
  await expect.poll(crop).not.toBe(beforePan);
  await page.mouse.wheel(0, -10000);
  await zoom('800%');
  await page.mouse.wheel(0, 10000);
  await zoom('25%');
  await button('適配').click();
  await zoom('59%');
  await button('交換').click();
  expect(await labels()).toEqual(['山稜色稿 · v2', '山稜色稿 · v1']);
  await slider().focus();
  await page.keyboard.press('f');
  expect(await follow.getAttribute('aria-checked')).toBe('false');
  await page.keyboard.press('ArrowLeft');
  await split(69);
  await page.keyboard.press('Shift+ArrowLeft');
  await split(59);
  await page.keyboard.press('s');
  expect(await labels()).toEqual(['山稜色稿 · v1', '山稜色稿 · v2']);
  await page.keyboard.press('1');
  await zoom('100%');
  await page.keyboard.press('0');
  await zoom('59%');
  await page.mouse.dblclick(x(0.8), y);
  await zoom('100%');
  await page.mouse.dblclick(x(0.8), y);
  await zoom('59%');
  await follow.click();
  await move(0.72);
  await split(72);
  await shot('02-follow-split');
  // Verify the bridge's actual message contains that exact edited canvas, not the initial 50/50 poster.
  const beforeEsc = await crop();
  const finalPixel = await canvasPixel(slider(), patch.x - b.x, patch.y - b.y);
  expect(colorDistance(initialPixel, finalPixel)).toBeGreaterThan(40);
  const captured = page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const receive = (e: MessageEvent) => {
          if (e.data?.type === 'sakkan:captured') {
            removeEventListener('message', receive);
            resolve(e.data.png);
          }
        };
        addEventListener('message', receive);
      }),
  );
  await slider().focus();
  await page.keyboard.press('Escape');
  await live().waitFor({ state: 'detached' });
  expect((await captured) === beforeEsc).toBe(true);
  // Check the changed artwork in the parent Konva layer too. Sample a flat sky patch, away from
  // the divider's anti-aliased edge; CSS and backing-store pixels round differently at DPR 1.5.
  const surface = page.locator('.konvajs-content canvas').first();
  await expect
    .poll(async () => colorDistance(await canvasPixel(surface, patch.x, patch.y), finalPixel))
    .toBeLessThanOrEqual(2);
  await shot('03-escaped-canvas-frame');
  await page.keyboard.press(undoKey);
  await expect
    .poll(async () =>
      rest.getWork.response
        .parse(await (await page.request.get(workUrl)).json())
        .items.some((t) => t.id === card.item.id),
    )
    .toBe(false);
}, 40_000);
it('pairs a single-version picture with the nearest live canvas image', async () => {
  await page.mouse.click(395, 225);
  await open(entry(), { left: bodySide(coast.version), right: bodySide(v2), anchor_item_id: coast.item.id });
  expect(await labels()).toEqual(['遠海藍調 · v1', '山稜色稿 · v2']);
  await page.evaluate(() => {
    const d = document.createElement('dialog');
    document.body.append(d);
    d.showModal();
  });
  await page.keyboard.press('Escape');
  await page.locator('dialog:modal').waitFor({ state: 'detached' });
  expect(await live().count()).toBe(1);
  await shot('04-nearest-live');
}, 30_000);
it('places a card beside the rightmost of two marquee-selected images; clicking outside closes only its iframe', async () => {
  await page.keyboard.down('Shift');
  await page.mouse.move(42, 122);
  await page.mouse.down();
  await page.mouse.move(560, 325, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const toolbar = page.getByRole('toolbar', { name: '同時選好幾個' });
  await toolbar.getByText('已選 2 個').waitFor();
  await shot('05-selection-toolbar');
  const card = await open(toolbar.getByRole('button', { name: '對比', exact: true }), {
    left: bodySide(v2),
    right: bodySide(coast.version),
    anchor_item_id: coast.item.id,
  });
  expect(card.item.x).toBe(340 + 192 + 24);
  expect(await labels()).toEqual(['山稜色稿 · v2', '遠海藍調 · v1']);
  await shot('06-selection-live');
  await page.mouse.click(400, 720);
  await live().waitFor({ state: 'detached' });
  expect(
    rest.getWork.response
      .parse(await (await page.request.get(workUrl)).json())
      .items.some((t) => t.id === card.item.id),
  ).toBe(true);
}, 30_000);
