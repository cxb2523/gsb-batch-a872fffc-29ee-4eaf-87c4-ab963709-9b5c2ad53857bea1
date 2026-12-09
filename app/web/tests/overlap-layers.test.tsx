import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, beforeEach, afterAll, afterEach, expect, it } from 'vitest';
import { chromium, type Browser, type Page, type Locator } from 'playwright-core';
import { psdMime, rest } from '@sakkan/shared';
import { createServer } from '../../server/src/http/app';
import { newKeys } from '../../server/src/http/security';
import { environment } from '../../server/src/works/environment';
import { loadWebBundle, readCanvasPixel } from './web-bundle';

const sharp = createRequire(new URL('../../server/package.json', import.meta.url))(
  'sharp',
) as typeof import('../../server/node_modules/sharp');
const evidence = process.env.SAKKAN_OVERLAP_EVIDENCE;
let files: Map<string, string | Uint8Array>,
  browser: Browser,
  page: Page,
  server: Awaited<ReturnType<typeof createServer>>,
  dir: string,
  origin: string,
  work: string,
  errors: string[];
// Flat colour swatches in the overlapping corner make both alpha and blend results measurable.
// Away from the sampling region, a little artwork makes the screenshots easier to read.
const art = (w: number, h: number, inside: string) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inside}</svg>`))
    .png()
    .toBuffer();
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const base = '夜色底圖.png',
  upper = '金色月光.png';
let sky: Buffer, moon: Buffer;
beforeAll(async () => {
  files = await loadWebBundle();
  browser = await chromium.launch({
    ...(process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  sky = await art(
    180,
    150,
    '<rect width="180" height="150" fill="#6090c0"/><path fill="#284767" d="M0 135 49 64 107 125 146 92 180 131V150H0Z"/><path fill="#182f45" d="M0 146 44 105 90 134 132 120 180 148V150H0Z"/>',
  );
  moon = await art(
    120,
    100,
    '<circle cx="20" cy="72" r="18" fill="#e0a060"/><g fill="#ffe8ac"><circle cx="68" cy="29" r="4"/><circle cx="48" cy="37" r="2"/><circle cx="86" cy="56" r="2.5"/></g>',
  );
  if (evidence) await mkdir(evidence, { recursive: true });
}, 120_000);
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'overlap-layers-'));
  server = await createServer(environment(dir), { adapters: false, port: 0, keys: newKeys() });
  origin = await server.app.listen({ host: '127.0.0.1', port: 0 });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(30_000);
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400 && new URL(r.url()).pathname.includes('/api/'))
      errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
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
  const result = await page.request.post(origin + '/api/works', { data: { title: '重疊畫布' } });
  work = `${origin}/api/works/${rest.createWork.response.parse(await result.json()).id}`;
  await page.request.patch(origin + '/api/settings', { data: { snap: { grid: false, guides: false } } });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('.surface canvas').first().waitFor();
}, 35_000);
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
}, 30_000);
const panel = () => page.getByRole('region', { name: '重疊圖層面板' }),
  row = (name: string) => panel().getByRole('treeitem', { name, exact: true }),
  btn = (name: string) => panel().getByRole('button', { name, exact: true }),
  eye = (name: string) => btn(name + '可見度');
async function drop(name: string, png: Buffer, x: number, y: number) {
  const { width = 0, height = 0 } = await sharp(png).metadata();
  const done = page.waitForResponse((r) => r.url().endsWith('/upload') && r.request().method() === 'POST');
  await page.evaluate(
    ({ name, png, x, y }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], name, { type: 'image/png' }));
      document
        .querySelector('.surface')!
        .dispatchEvent(
          new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
        );
    },
    { name, png: png.toString('base64'), x: x + width / 2, y: y + height / 2 },
  );
  const response = await done;
  expect(response.status(), await response.text()).toBe(200);
  const item = rest.upload.response.parse(await response.json()).item;
  work = `${origin}/api/works/${item.work_id}`;
  return item;
}
async function waitArtwork(ids: string[], at?: { id: string; x: number; y: number }) {
  // A successful HTTP mutation predates SSE snapshot installation and the next Konva
  // hit-canvas draw. A coordinate click at that point would select blank space (or the old merge).
  await page.waitForFunction(
    ({ ids, at }) => {
      const stage = (window as Window & { Konva?: typeof import('konva').default }).Konva?.stages[0];
      if (
        !stage ||
        !ids.every((id) =>
          stage
            .findOne('#' + id)
            ?.findOne('Image')
            ?.getAttr('image'),
        )
      )
        return false;
      return !at || stage.getIntersection(at)?.findAncestor('.tile', true)?.id() === at.id;
    },
    { ids, at },
  );
}
const poll = <T,>(fn: () => T, timeout = 10_000) => expect.poll(fn, { timeout });
async function prepare(x = 140, y = 240) {
  const b = await drop(base, sky, x, y),
    u = await drop(upper, moon, x + 130, y - 60);
  await waitArtwork([b.id, u.id], { id: b.id, x: x + 55, y: y + 66 });
  await page.mouse.click(x + 55, y + 66);
  await panel().waitFor();
  await poll(() => panel().getByRole('treeitem').count()).toBe(2);
  return { b, u };
}
const items = async () => rest.getWork.response.parse(await (await page.request.get(work)).json()).items;
async function pixel(x: number, y: number) {
  return readCanvasPixel(page, '.surface .konvajs-content canvas', x, y);
}
const near = (x: number, y: number, rgba: number[]) =>
  expect.poll(
    async () => {
      const p = await pixel(x, y);
      return Math.max(...p.map((v, i) => Math.abs(v - rgba[i])));
    },
    { timeout: 10_000 },
  );
async function center(el: Locator) {
  const b = await el.boundingBox();
  if (!b) throw Error('Missing element');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function shot(name: string) {
  if (evidence) {
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.screenshot({ path: join(evidence, name + '.png') });
  }
}
async function menu(layer: string, action: string) {
  await row(layer).click({ button: 'right' });
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
async function output(name: string) {
  const mode = name.includes('PSD') ? 'psd' : 'flatten';
  const [r] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/psd/stack') && r.request().postDataJSON()?.mode === mode),
    btn(name).click(),
  ]);
  expect(r.status(), await r.text()).toBe(200);
  return rest.stackCanvasImages.response.parse(await r.json());
}
async function fit(el: Locator) {
  const b = (await el.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(1281);
  expect(b.y + b.height).toBeLessThanOrEqual(801);
  return b;
}

const toolbar = () => page.getByRole('toolbar', { name: '同時選好幾個' });
const canvas = () => page.locator('.surface .konvajs-content');
async function dragWithModifier(from: { x: number; y: number }, dx: number, dy: number) {
  await page.keyboard.down(mod);
  try {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
    await page.mouse.up();
  } finally {
    await page.keyboard.up(mod);
  }
}

it('toggles side-by-side artwork on click, keeps an unsnapped drag, and distinguishes clicks and drags on a group name', async () => {
  const b = await drop(base, sky, 150, 242),
    u = await drop(upper, moon, 530, 242);
  const at = { x: 200, y: 300 },
    other = { x: 550, y: 314 };
  await waitArtwork([b.id, u.id], { ...at, id: b.id });
  await canvas().click({ position: at, modifiers: [mod] });
  // Five pixels still count as a click; this second image only joins the selection on release.
  await dragWithModifier(other, 5, 5);
  await toolbar().getByRole('button', { name: '對比' }).waitFor();
  expect(await toolbar().getByRole('button', { name: '分組' }).isVisible()).toBe(true);
  expect(await panel().count()).toBe(0);
  await canvas().click({ position: other, modifiers: [mod] });
  await toolbar().waitFor({ state: 'detached' });

  await page.keyboard.press(`${mod}+Quote`);
  await page.getByText('點格吸附：開', { exact: true }).waitFor();
  await page.keyboard.down(mod);
  try {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (const dx of [6, 29]) {
      await page.mouse.move(at.x + dx, at.y);
      // Read the live Konva position before pointerup. Both points are near the 22px grid but off it.
      await page.waitForFunction(
        ({ id, x }) => {
          const stage = (window as Window & { Konva: typeof import('konva').default }).Konva.stages[0];
          return stage.findOne('#' + id)?.x() === x;
        },
        { id: b.id, x: b.x + dx },
      );
    }
    await page.mouse.up();
  } finally {
    await page.keyboard.up(mod);
  }
  await poll(async () => (await items()).find((t) => t.id === b.id)?.x).toBe(b.x + 29);
  await canvas().click({ position: other, modifiers: [mod] });
  // Dragging didn't toggle the driver off: the other image restores the two-image toolbar.
  await toolbar().getByRole('button', { name: '分組' }).click();
  await page.getByRole('textbox', { name: '群組名稱' }).press('Enter');
  const group = (await items()).find((t) => t.kind === 'group')!;
  const header = page.locator(`[data-group-id="${group.id}"] .group-label`);
  await header.click({ modifiers: [mod] });
  await poll(() => header.getAttribute('aria-pressed')).toBe('false');
  await header.click({ modifiers: [mod] });
  await poll(() => header.getAttribute('aria-pressed')).toBe('true');
  await dragWithModifier(await center(header), 35, 23);
  await expect
    .poll(async () => (await items()).find((t) => t.id === group.id))
    .toMatchObject({
      x: group.x + 35,
      y: group.y + 23,
    });
  expect(await header.getAttribute('aria-pressed')).toBe('true');
}, 60_000);

it('keeps canvas multi-selection in the overlap panel, creates a folder directly, and extends layer and folder row selections', async () => {
  const { b, u } = await prepare();
  const extra = '山影.png',
    c = await drop(extra, sky, 158, 340);
  const at = { x: 195, y: 306 },
    other = { x: 290, y: 252 };
  await waitArtwork([b.id, u.id, c.id], { ...other, id: u.id });
  await page.mouse.click(840, 620);
  await canvas().click({ position: at, modifiers: [mod] });
  await canvas().click({ position: other, modifiers: [mod] });
  const selected = (name: string) => row(name).getAttribute('aria-selected');
  await poll(() => selected(base)).toBe('true');
  expect(await selected(upper)).toBe('true');
  expect(await selected(extra)).toBe('false');
  const bar = await fit(toolbar()),
    box = await fit(panel());
  expect(bar.y + bar.height).toBeLessThan(u.y);
  expect(box.x).toBeGreaterThan(u.x + u.w);
  const bg = (name: string) => row(name).evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await row(extra).hover();
    const hover = await bg(extra),
      resting = await bg(base);
    expect(resting).not.toBe(hover);
    expect(await row(base).evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
    await row(base).hover();
    expect(await bg(base)).not.toBe(hover);
    expect(await bg(base)).not.toBe(resting);
  }
  await page.mouse.move(840, 620);
  await shot('multiselect-panel');

  await row(upper).click({ button: 'right' });
  expect(await page.getByRole('menuitem', { name: '合併所選圖層' }).isEnabled()).toBe(true);
  await page.getByRole('menuitem', { name: '建立圖層資料夾' }).click();
  const folder = '群組 1';
  await poll(() => row(upper).getAttribute('aria-level')).toBe('2');
  expect(await row(base).getAttribute('aria-level')).toBe('2');
  expect(await row(extra).getAttribute('aria-level')).toBe('1');
  expect(await selected(folder)).toBe('true');
  const pick = (name: string) => row(name).click({ modifiers: [mod] });
  await pick(extra);
  await pick(base);
  expect(await selected(folder)).toBe('false');
  await pick(folder); // Partial folder: add missing members, retain the other layer.
  expect(await panel().getByRole('treeitem', { selected: true }).count()).toBe(4);
  await pick(folder); // Complete folder: remove just its members.
  expect(await panel().getByRole('treeitem', { selected: true }).count()).toBe(1);
  expect(await selected(extra)).toBe('true');
  await btn('收合群組 1').click();
  await row(extra).click();
  await row(folder).click({ modifiers: ['Shift'] });
  await btn('展開群組 1').click();
  expect(await panel().getByRole('treeitem', { selected: true }).count()).toBe(4);
  await row(folder).click();
  await btn('收合群組 1').click();
  await row(extra).click({ modifiers: ['Shift'] });
  await btn('展開群組 1').click();
  expect(await panel().getByRole('treeitem', { selected: true }).count()).toBe(4);

  // A subsequent canvas-side selection replaces the local row picks.
  await canvas().click({ position: at });
  await poll(() => panel().getByRole('treeitem', { selected: true }).count()).toBe(1);
  expect(await selected(base)).toBe('true');
  await canvas().click({ position: other, modifiers: ['Shift'] });
  await poll(() => selected(folder)).toBe('true');
  expect(await selected(extra)).toBe('false');

  const far = await drop('遠景.png', sky, 820, 300),
    star = await drop('遠星.png', moon, 950, 240),
    farPoint = { x: 865, y: 336 };
  await waitArtwork([far.id, star.id], { ...farPoint, id: far.id });
  await canvas().click({ position: farPoint, modifiers: [mod] });
  await panel().waitFor({ state: 'detached' });
  await toolbar().getByText('已選 3 個').waitFor();
  await canvas().click({ position: farPoint, modifiers: [mod] });
  await poll(() => selected(folder)).toBe('true');
}, 60_000);

function overlapArea(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}
it('anchors the PSD-style panel to the whole cluster without covering .editor, measures blend and cutout pixels, sweeps, solos, scrubs and drags apart live', async () => {
  const { u } = await prepare();
  const box = await fit(panel()),
    editor = (await page.locator('.editor').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(404);
  expect(box.y).toBeGreaterThanOrEqual(60);
  expect(overlapArea(box, editor)).toBe(0);
  expect(await panel().locator('header svg').count()).toBe(3);
  expect(await panel().getByRole('combobox').locator('option').count()).toBe(16);
  await near(290, 252, [224, 160, 96, 255]).toBeLessThanOrEqual(5);
  await near(313, 260, [96, 144, 192, 255]).toBeLessThanOrEqual(5);
  await shot('01-imperfect-corner');
  // A pinned row captures Delete even if the canvas selection is a different item.
  await btn('釘選面板').click();
  await row(upper).focus();
  await page.keyboard.press('Delete');
  expect((await items()).length).toBe(2);
  await page.mouse.click(830, 650);
  expect(await panel().count()).toBe(1);
  await btn('釘選面板').click();
  await panel().waitFor({ state: 'detached' });
  await page.mouse.click(287, 252);
  await panel().waitFor();
  await row(upper).click();
  await panel().getByRole('combobox').selectOption('multiply');
  await near(290, 252, [84, 90, 72, 255]).toBeLessThanOrEqual(5);
  const a = await center(eye(upper)),
    b = await center(eye(base));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await poll(async () => (await items()).filter((t) => t.hidden).length).toBe(2);
  expect(await panel().getByRole('treeitem').count()).toBe(2);
  await eye(upper).click({ modifiers: ['Alt'] });
  await near(290, 252, [224, 160, 96, 255]).toBeLessThanOrEqual(5);
  expect((await items()).every((t) => t.hidden)).toBe(true);
  await eye(upper).click({ modifiers: ['Alt'] });
  await poll(() => eye(upper).getAttribute('aria-pressed')).toBe('false');
  await eye(base).click();
  await eye(upper).click();
  await near(290, 252, [84, 90, 72, 255]).toBeLessThanOrEqual(5);
  const pill = panel().getByRole('button', { name: /^不透明度 / });
  const p = await center(pill);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 60, p.y, { steps: 8 });
  await near(290, 252, [88, 106, 108, 255]).toBeLessThanOrEqual(5);
  expect((await items()).find((t) => t.id === u.id)?.data_json.opacity).toBeUndefined();
  await page.mouse.up();
  await poll(async () => (await items()).find((t) => t.id === u.id)?.data_json.opacity).toBe(0.7);
  await pill.click();
  await panel().getByRole('spinbutton').fill('45');
  await panel().getByRole('spinbutton').press('Enter');
  await btn('不透明度 45%').waitFor();
  await shot('02-blend-opacity');
  await btn('重設目前圖層').click();
  await near(290, 252, [224, 160, 96, 255]).toBeLessThanOrEqual(5);
  await page.mouse.move(340, 210);
  await page.mouse.down();
  await page.mouse.move(690, 210, { steps: 12 });
  await panel().waitFor({ state: 'detached' });
  await page.mouse.up();
  await poll(async () => (await items()).find((t) => t.id === u.id)?.x).toBe(620);
  await shot('03-free-separated');
}, 65_000);

it('reorders rows, merges in place with one keyboard undo, copies base/union bounds, downloads union pixels and opens a real packed PSD', async () => {
  const { b, u } = await prepare();
  const top = () => panel().getByRole('treeitem').first().getAttribute('aria-label');
  await menu(upper, '下移一層');
  await poll(top).toBe(base);
  await row(upper).dragTo(row(base));
  await poll(top).toBe(upper);
  await row(upper).click();
  await row(base).click({ modifiers: ['Shift'] });
  expect(await panel().locator('[aria-selected=true]').count()).toBe(2);
  await row(base).click({ modifiers: [mod] });
  expect(await panel().locator('[aria-selected=true]').count()).toBe(1);
  await row(upper).click({ button: 'right' });
  await shot('04-merge-menu');
  const [merged] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/psd/stack')),
    page.getByRole('menuitem', { name: '向下合併' }).click(),
  ]);
  const mergedId = rest.stackCanvasImages.response.parse(await merged.json()).item.id;
  await waitArtwork([mergedId], { id: mergedId, x: b.x + 50, y: b.y + 80 });
  await panel().waitFor({ state: 'detached' });
  await poll(async () => (await items()).length).toBe(1);
  expect((await items())[0]).toMatchObject({ x: b.x, y: b.y, w: b.w, h: b.h });
  await page.keyboard.press(`${mod}+z`);
  await poll(async () => (await items()).map((t) => t.id).sort()).toEqual([b.id, u.id].sort());
  await waitArtwork([b.id, u.id], { id: b.id, x: b.x + 50, y: b.y + 80 });
  await page.mouse.click(b.x + 50, b.y + 80);
  await panel().waitFor();
  const copy = await output('另存組合到畫布');
  expect(copy.item).toMatchObject({ x: 414, y: 240, w: 180, h: 150 });
  expect(copy.archived_ids).toEqual([]);
  await menu(base, '保留全部範圍');
  const union = await output('另存組合到畫布');
  expect(union.item).toMatchObject({ y: 180, w: 250, h: 210 });
  const downloading = page.waitForEvent('download');
  await btn('匯出原解析度 PNG').click();
  const stream = await (await downloading).createReadStream(),
    chunks = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const png = sharp(Buffer.concat(chunks));
  expect(await png.metadata()).toMatchObject({ width: 250, height: 210, format: 'png' });
  const rgb = await png.extract({ left: 150, top: 72, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
  expect([...rgb]).toEqual([224, 160, 96, 255]);
  const psd = await output('打包為 PSD 圖層檔');
  expect(psd.version.mime).toBe(psdMime);
  const native = page.getByRole('region', { name: 'PSD 圖層面板' });
  await native.getByRole('treeitem', { name: upper }).waitFor();
  expect(await native.locator('select option').count()).toBe(27);
  expect((await items()).length).toBe(5);
  await shot('05-native-psd');
}, 60_000);

it('disables in-place merge across an intervening visible image, but allows it once that image is hidden', async () => {
  const { b } = await prepare();
  const front = '頂層.png';
  await drop(front, sky, 205, 230);
  await row(front).waitFor();
  await row(base).click();
  await row(front).click({ modifiers: [mod] });
  await row(front).click({ button: 'right' });
  const action = page.getByRole('menuitem', { name: '合併所選圖層', exact: true });
  expect(await action.isDisabled()).toBe(true);
  expect((await items()).length).toBe(3);
  await page.keyboard.press('Escape');
  await eye(upper).click();
  await poll(() => eye(upper).getAttribute('aria-pressed')).toBe('false');
  await row(front).click({ button: 'right' });
  expect(await action.isEnabled()).toBe(true);
  await action.click();
  await poll(async () => (await items()).length).toBe(2);
  expect((await items()).some((t) => t.id === b.id)).toBe(false);
}, 35_000);

it('includes a hidden rotated bridge and one-pixel corner contacts; merge-visible leaves the bridge untouched', async () => {
  const b = await drop(base, sky, 150, 230);
  const bridge = await drop('連接層.png', moon, 429, 379);
  // At +90° about its top left the bridge spans x=329..429,y=379..499. It
  // intersects the base at 329..330/379..380 and the third image at its far corner.
  const p = await page.request.patch(`${work}/items/${bridge.id}`, {
    data: { rotation: 90, hidden: true, rev: bridge.rev },
  });
  expect(p.status()).toBe(200);
  // A clipped overlay on the hidden bridge must not bind itself to the visible
  // lower image (or be archived) when merge-visible constructs its request.
  const clip = await drop('剪裁疊層.png', moon, 395, 465);
  const clipPatch = await page.request.patch(`${work}/items/${clip.id}`, {
    data: { rev: clip.rev, data_json: { ...clip.data_json, clipping: true } },
  });
  expect(clipPatch.status()).toBe(200);
  const c = await drop('遠端圖層.png', sky, 428, 498);
  await waitArtwork([b.id, c.id], { id: b.id, x: 192, y: 288 });
  await page.mouse.click(192, 288);
  await poll(() => panel().getByRole('treeitem').count()).toBe(4);
  expect((await fit(panel())).x).toBeCloseTo(622, 0);
  expect(await eye('連接層.png').getAttribute('aria-pressed')).toBe('false');
  await menu(base, '保留全部範圍');
  const sending = page.waitForRequest((r) => r.url().endsWith('/psd/stack'));
  await menu(base, '合併可見圖層');
  expect((await sending).postDataJSON().item_ids).toEqual([b.id, c.id]);
  await poll(async () => (await items()).length).toBe(3);
  const live = await items();
  expect(live.find((t) => t.id === clip.id)?.data_json.clipping).toBe(true);
  expect(live.find((t) => t.id === bridge.id)).toMatchObject({ hidden: true, x: 429, y: 379, rotation: 90 });
  expect(live.find((t) => t.id !== bridge.id && t.id !== clip.id)).toMatchObject({
    x: b.x,
    y: b.y,
    w: c.x + c.w - b.x,
    h: c.y + c.h - b.y,
    z: b.z,
  });
  await page.keyboard.press(`${mod}+z`);
  await poll(async () => (await items()).length).toBe(4);
}, 35_000);

it('creates, switches and persists a radio folder; renames, collapses, dissolves and merges the whole run', async () => {
  const { b, u } = await prepare();
  await row(base).click();
  await row(upper).click({ modifiers: [mod] });
  await menu(upper, '建立單選差分組');
  await row('群組 1').waitFor();
  expect(await row('群組 1').locator('small.radio').textContent()).toBe('單選');
  expect(await row('群組 1').getByText('穿透').count()).toBe(1);
  await poll(() => panel().locator('.psd-indent').count()).toBe(2);
  await poll(() => eye(base).getAttribute('aria-pressed')).toBe('false');
  await eye(base).click();
  await poll(() => eye(upper).getAttribute('aria-pressed')).toBe('false');
  await btn('收合群組 1').click();
  expect(await panel().getByRole('treeitem').count()).toBe(1);
  await btn('展開群組 1').click();
  await row('群組 1').locator('.psd-name').dblclick();
  const name = panel().getByRole('textbox', { name: '資料夾名稱' });
  await name.fill('表情差分');
  await name.press('Enter');
  await row('表情差分').waitFor();
  const layer = async (id: string) => (await items()).find((t) => t.id === id)!;
  await expect
    .poll(async () => (await layer(u.id)).data_json.layer_group, { timeout: 10_000 })
    .toMatchObject({
      name: '表情差分',
    });
  await eye('表情差分').click();
  await expect.poll(() => eye('表情差分').getAttribute('aria-pressed'), { timeout: 10_000 }).toBe('false');
  await expect
    .poll(async () => (await layer(u.id)).data_json.layer_group, { timeout: 10_000 })
    .toMatchObject({ hidden: true });
  await near(290, 252, [0, 0, 0, 0]).toBeLessThanOrEqual(1);
  expect((await layer(b.id)).hidden).toBe(false);
  expect((await layer(u.id)).hidden).toBe(true);
  await eye('表情差分').click();
  await near(290, 252, [96, 144, 192, 255]).toBeLessThanOrEqual(3);
  await row('表情差分').click();
  const blend = panel().getByRole('combobox');
  expect(await blend.locator('option').count()).toBe(17);
  await btn('不透明度 100%').click();
  const spin = panel().getByRole('spinbutton');
  await spin.fill('50');
  await spin.press('Enter');
  await near(290, 252, [96, 144, 192, 128]).toBeLessThanOrEqual(3);
  await blend.selectOption('multiply');
  await near(290, 252, [96, 144, 192, 128]).toBeLessThanOrEqual(3);
  await blend.selectOption('pass through');
  await shot('07-radio-folder');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  await waitArtwork([b.id], { id: b.id, x: 190, y: 280 });
  await page.mouse.click(190, 280);
  await row('表情差分').waitFor();
  await menu('表情差分', '解散資料夾');
  await poll(() => panel().getByRole('treeitem').count()).toBe(2);
  await row(base).click();
  await row(upper).click({ modifiers: [mod] });
  await menu(base, '建立圖層資料夾');
  await row('群組 1').waitFor();
  await menu('群組 1', '設為互斥單選資料夾');
  await poll(() => row('群組 1').locator('.radio').count()).toBe(1);
  await menu('群組 1', '取消單選資料夾');
  await poll(() => row('群組 1').locator('.radio').count()).toBe(0);
  await menu('群組 1', '合併群組');
  await poll(async () => (await items()).length).toBe(1);
  await page.keyboard.press(`${mod}+z`);
  await poll(async () => (await items()).map((t) => t.id).sort()).toEqual([b.id, u.id].sort());
}, 60_000);

it('clips multiply to actual fractional alpha; hit-tests, drags and rotates the clipped image independently', async () => {
  const mask = await art(
      180,
      150,
      '<path fill="#6090c0" d="M0 0h70v150H0z"/><path fill="#6090c0" opacity=".5" d="M70 0h50v150H70z"/>',
    ),
    fill = await art(150, 80, '<path fill="#e0a060" d="M0 0h150v80H0z"/>');
  const b = await drop(base, mask, 160, 200),
    u = await drop(upper, fill, 190, 220);
  await waitArtwork([b.id, u.id], { id: u.id, x: 290, y: 260 });
  await page.mouse.click(290, 260);
  await row(upper).click();
  await panel().getByRole('combobox').selectOption('multiply');
  await menu(upper, '建立剪裁遮色片');
  expect(await row(upper).locator('.psd-clip-arrow').textContent()).toBe('↳');
  expect(await row(base).locator('.psd-clip-base').count()).toBe(1);
  await near(210, 250, [84, 90, 72, 255]).toBeLessThanOrEqual(2);
  await near(250, 250, [84, 90, 72, 128]).toBeLessThanOrEqual(3);
  await near(295, 250, [0, 0, 0, 0]).toBeLessThanOrEqual(1);
  await shot('08-soft-alpha-clipping');
  // The agent receives these PNG bytes, not the visible stage (which includes selection UI).
  await page.route('**/api/agents/installed', (r) => r.fulfill({ json: ['pi'] }));
  await page.route('**/models', (r) => r.fulfill({ json: { models: [] } }));
  await page.route('**/commands*', (r) => r.fulfill({ json: { commands: [] } }));
  await page.mouse.click(250, 250, { button: 'right' });
  const composer = page.locator('.composer');
  await composer.locator('textarea').fill('核對剪裁半透明像素');
  const sending = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/messages'));
  await composer.locator('textarea').press('Enter');
  const [selection] = (await sending).postDataJSON().selections;
  const png = sharp(Buffer.from(selection.screenshot.split(',')[1], 'base64'));
  const dim = await png.metadata(),
    box = selection.world_rect_json;
  const rgba = await png
    .extract({
      left: Math.floor(((250 - box.x) * dim.width!) / box.w),
      top: Math.floor(((250 - box.y) * dim.height!) / box.h),
      width: 1,
      height: 1,
    })
    .ensureAlpha()
    .raw()
    .toBuffer();
  expect(Math.max(...[84, 90, 72, 128].map((v, i) => Math.abs(v - rgba[i])))).toBeLessThanOrEqual(3);
  await composer.waitFor({ state: 'detached' });
  await page.mouse.click(295, 250);
  await poll(() => row(upper).getAttribute('aria-selected')).toBe('true');
  await page.mouse.move(295, 250);
  await page.mouse.down();
  await page.mouse.move(327, 250, { steps: 8 });
  await near(211, 250, [96, 144, 192, 255]).toBeLessThanOrEqual(3);
  await near(250, 250, [84, 90, 72, 128]).toBeLessThanOrEqual(3);
  const settled = (id: string) =>
    page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/items/${id}`));
  const frames = () =>
    page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await Promise.all([settled(u.id), page.mouse.up()]);
  await frames();
  await poll(async () => (await items()).find((t) => t.id === u.id)?.x).toBe(222);
  const anchor = async (name: string) =>
    page.evaluate((name) => {
      const stage = (window as Window & { Konva: typeof import('konva').default }).Konva.stages[0];
      return stage.findOne('.' + name)!.absolutePosition();
    }, name);
  const corner = await anchor('bottom-right');
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 15, corner.y + 8, { steps: 5 });
  await Promise.all([settled(u.id), page.mouse.up()]);
  await frames();
  await poll(async () => (await items()).find((t) => t.id === u.id)!.w).toBeGreaterThan(155);
  const rot = await anchor('rotater');
  await page.mouse.move(rot.x, rot.y);
  await page.mouse.down();
  await page.mouse.move(rot.x + 30, rot.y + 20, { steps: 6 });
  await Promise.all([settled(u.id), page.mouse.up()]);
  await frames();
  await poll(async () => Math.abs((await items()).find((t) => t.id === u.id)!.rotation)).toBeGreaterThan(10);
  await near(295, 250, [0, 0, 0, 0]).toBeLessThanOrEqual(1);
  await Promise.all([settled(b.id), eye(base).click()]);
  await poll(() => eye(base).getAttribute('aria-pressed')).toBe('false');
  await frames();
  await near(250, 250, [0, 0, 0, 0]).toBeLessThanOrEqual(1);
  await Promise.all([settled(b.id), eye(base).click()]);
  await poll(() => eye(base).getAttribute('aria-pressed')).toBe('true');
  await menu(upper, '釋放剪裁遮色片');
  await poll(() => row(upper).locator('.psd-clip-arrow').count()).toBe(0);
}, 60_000);

it('saves, restores, renames, tiles and deletes comps and opens packed radio folders with clipping and remapped comps', async () => {
  const { b, u } = await prepare();
  await row(base).click();
  await row(upper).click({ modifiers: [mod] });
  await menu(upper, '建立單選差分組');
  await row('群組 1').waitFor();
  await eye(base).click();
  await poll(() => eye(upper).getAttribute('aria-pressed')).toBe('false');
  await menu(upper, '建立剪裁遮色片');
  await row(upper).locator('.psd-clip-arrow').waitFor();
  await btn('新增自訂組合').click();
  await btn('組合 1').waitFor();
  await btn('組合 1').dblclick();
  const rename = panel().getByRole('textbox', { name: '組合名稱' });
  await rename.fill('月光');
  await rename.press('Enter');
  await btn('月光').waitFor();
  await btn('原始狀態').click();
  await poll(() => row(upper).locator('.psd-clip-arrow').count()).toBe(0);
  await btn('月光').click();
  await row(upper).locator('.psd-clip-arrow').waitFor();
  await poll(() => eye(upper).getAttribute('aria-pressed')).toBe('false');
  await eye('群組 1').click();
  await near(290, 252, [0, 0, 0, 0]).toBeLessThanOrEqual(1);
  await btn('新增自訂組合').click();
  await btn('組合 1').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '刪除組合', exact: true }).click();
  await poll(() => btn('組合 1').count()).toBe(0);
  await btn('月光').click();
  await near(290, 252, [96, 144, 192, 255]).toBeLessThanOrEqual(4);
  const beforeTiling = (await items()).map(({ id, rev }) => ({ id, rev }));
  const request = page.waitForRequest((r) => r.url().endsWith('/psd/stack'));
  await menu(base, '批次平鋪所有組合到畫布');
  expect((await request).postDataJSON().overrides).toMatchObject({
    [b.id]: { hidden: false },
    [u.id]: { clipping: true },
  });
  await expect.poll(async () => (await items()).length, { timeout: 10_000 }).toBe(3);
  await expect.poll(() => btn('打包為 PSD 圖層檔').isDisabled(), { timeout: 10_000 }).toBe(false);
  const afterTiling = await items();
  for (const src of beforeTiling) expect(afterTiling.find((t) => t.id === src.id)).toMatchObject(src);
  await shot('09-overlap-comps');
  const packed = await output('打包為 PSD 圖層檔');
  const native = page.getByRole('region', { name: 'PSD 圖層面板' }),
    folder = native.getByRole('treeitem', { name: '群組 1', exact: true });
  await folder.waitFor();
  expect(await folder.locator('.radio').textContent()).toBe('單選');
  expect(await folder.getByText('穿透').count()).toBe(1);
  expect(await native.getByRole('treeitem', { name: upper }).locator('.psd-clip').textContent()).toBe('↳');
  await native.getByRole('button', { name: '月光', exact: true }).click();
  const { manifest } = rest.getPsdManifest.response.parse(
    await (await page.request.get(`${work}/items/${packed.item.id}/psd`)).json(),
  );
  const [pb, pu] = manifest.layers[0].children!;
  const comp = manifest.layerComps.find((c) => c.name === '月光')!;
  expect(comp.layerOverrides).toMatchObject({
    [pb.id]: { visible: true },
    [pu.id]: { visible: false, clipping: true },
  });
  expect(comp.layerOverrides[b.id]).toBeUndefined();
  expect(comp.layerOverrides[u.id]).toBeUndefined();
  await shot('10-packed-comps-radio-clip');
}, 65_000);

it('groups non-adjacent rows, carries comps to the new base, and drops layers into, within and out of folders', async () => {
  const { b, u } = await prepare();
  const top = '第三層.png';
  const c = await drop(top, moon, 155, 245);
  await waitArtwork([c.id]);
  await row(base).click();
  await btn('新增自訂組合').click();
  await btn('組合 1').waitFor();
  await row(top).click({ modifiers: [mod] });
  await menu(top, '建立圖層資料夾');
  await poll(() => panel().locator('.psd-indent').count()).toBe(2);
  const byZ = async () => (await items()).sort((a, b) => (a.z < b.z ? -1 : 1));
  await poll(async () => (await byZ()).map((t) => t.id)).toEqual([u.id, b.id, c.id]);
  await poll(async () => (await byZ())[0].data_json.layer_comps).toMatchObject([{ name: '組合 1' }]);
  await row(upper).dragTo(row('群組 1'));
  await poll(() => panel().locator('.psd-indent').count()).toBe(3);
  await row(upper).dragTo(row(top));
  await poll(async () => (await byZ()).map((t) => t.id)).toEqual([b.id, u.id, c.id]);
  await row(upper).dragTo(row('群組 1'));
  await poll(() => row(upper).getAttribute('aria-level')).toBe('1');
  expect((await byZ()).at(-1)?.data_json.layer_group).toBeUndefined();
  await btn('組合 1').waitFor();
}, 60_000);

it.each([50, 150])(
  'flips and clamps the panel and portaled menu at %i%% UI scale',
  async (scale) => {
    await page.request.patch(origin + '/api/settings', { data: { ui_scale: scale } });
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('.surface canvas').first().waitFor();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')), {
        timeout: 10_000,
      })
      .toBe(String(scale / 100));
    const { b, u } = await prepare(994, 555);
    const cluster = {
      x: Math.min(b.x, u.x),
      y: Math.min(b.y, u.y),
      width: Math.max(b.x + b.w, u.x + u.w) - Math.min(b.x, u.x),
      height: Math.max(b.y + b.h, u.y + u.h) - Math.min(b.y, u.y),
    };
    await expect
      .poll(async () => {
        const box = await panel().boundingBox(),
          editor = await page.locator('.editor').boundingBox();
        if (!box || !editor) return null;
        return {
          clusterOverlap: overlapArea(box, cluster),
          editorOverlap: overlapArea(box, editor),
        };
      })
      .toEqual({ clusterOverlap: 0, editorOverlap: 0 });
    const box = await fit(panel()),
      editor = (await page.locator('.editor').boundingBox())!;
    expect(box.width).toBeCloseTo((288 * scale) / 100, 0);
    expect(overlapArea(box, cluster)).toBe(0);
    expect(overlapArea(box, editor)).toBe(0);
    expect(box.y).toBeGreaterThanOrEqual(60 * (scale / 100) - 1);
    await fit(btn('匯出原解析度 PNG'));
    await shot(`06-scale-${scale}`);
    await row(upper).click({ button: 'right' });
    await fit(page.getByRole('menu'));
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
  },
  35_000,
);

it('composites a clipping mask layer directly above a pass-through exclusive radio folder', async () => {
  const baseA = await art(180, 150, '<rect width="90" height="150" fill="#204080"/>');
  const baseB = await art(180, 150, '<rect width="120" height="150" fill="#6090c0"/>');
  const fx = await art(180, 150, '<rect width="180" height="150" fill="#e0a060"/>');
  const a = await drop('底圖A.png', baseA, 160, 220);
  const b = await drop('底圖B.png', baseB, 160, 220);
  const c = await drop('光效.png', fx, 160, 220);
  await waitArtwork([a.id, b.id, c.id], { id: c.id, x: 200, y: 260 });
  await page.mouse.click(200, 260);
  await panel().waitFor();
  await row('底圖A.png').click();
  await row('底圖B.png').click({ modifiers: [mod] });
  await menu('底圖B.png', '建立單選差分組');
  await row('群組 1').waitFor();
  await row('光效.png').click();
  await panel().getByRole('combobox').selectOption('multiply');
  await menu('光效.png', '建立剪裁遮色片');
  await row('光效.png').locator('.psd-clip-arrow').waitFor();
  expect(await row('群組 1').locator('.psd-clip-base').count()).toBe(1);
  // Inside visible radio member B (x: 160..280): multiply(#6090c0, #e0a060) = [84, 90, 72, 255]
  await near(220, 280, [84, 90, 72, 255]).toBeLessThanOrEqual(4);
  // Outside visible radio member B (x: 280..340): clipped away -> transparent [0, 0, 0, 0]
  await near(310, 280, [0, 0, 0, 0]).toBeLessThanOrEqual(2);
  // Switching radio folder to A (x: 160..250): multiply(#204080, #e0a060) = [28, 40, 48, 255], and x=265 is now clipped out
  await eye('底圖A.png').click();
  await near(200, 280, [28, 40, 48, 255]).toBeLessThanOrEqual(4);
  await near(265, 280, [0, 0, 0, 0]).toBeLessThanOrEqual(2);
}, 45_000);
