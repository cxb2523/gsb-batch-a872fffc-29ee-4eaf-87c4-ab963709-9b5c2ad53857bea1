import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page, type Browser } from 'playwright-core';
import { beforeAll, afterAll, beforeEach, afterEach, expect, it } from 'vitest';
import { bounds, rest } from '@sakkan/shared';
import { createServer } from '../../server/src/http/app';
import { newKeys } from '../../server/src/http/security';
import { environment } from '../../server/src/works/environment';
import { loadWebBundle, readCanvasPixel } from './web-bundle';

const sharp = createRequire(new URL('../../server/package.json', import.meta.url))(
  'sharp',
) as typeof import('../../server/node_modules/sharp');
const evidence = process.env.SAKKAN_CAPTURE_EVIDENCE === '1' ? 'E:/MAA/1111/.tmp/v5-artist-evidence' : null;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let browser: Browser,
  page: Page,
  server: Awaited<ReturnType<typeof createServer>>,
  dir: string,
  origin: string,
  work: string,
  art: Buffer,
  overlay: Buffer;
let files: Map<string, string | Uint8Array>, errors: string[];
type Win = Window & { Konva: typeof import('konva').default };
const btn = (name: string) => page.getByRole('button', { name, exact: true });
const scene = async () => rest.getWork.response.parse(await (await page.request.get(work)).json());
async function tile(id: string) {
  return (await scene()).items.find((t) => t.id === id)!;
}
async function shot(name: string) {
  if (!evidence) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(evidence, name + '.png') });
}
async function upload(name: string, png: Buffer, x: number, y: number, mimeType = 'image/png') {
  const res = await page.request.post(work + '/upload', {
    multipart: { kind: 'file', bytes: { name, mimeType, buffer: png }, x: String(x), y: String(y) },
  });
  expect(res.status(), await res.text()).toBe(200);
  return rest.upload.response.parse(await res.json());
}
async function ready(id: string) {
  await page.waitForFunction((id) => {
    const s = (window as Win).Konva?.stages[0];
    return !!s
      ?.findOne('#' + id)
      ?.findOne('Image')
      ?.getAttr('image');
  }, id);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
async function clickTile(id: string, x: number, y: number) {
  await page.waitForFunction(
    (p) =>
      (window as Win).Konva?.stages[0]?.getIntersection({ x: p.x, y: p.y })?.findAncestor('.tile', true)?.id() === p.id,
    { id, x, y },
  );
  await page.mouse.click(x, y);
}
async function selected(id: string) {
  await page.waitForFunction((id) => {
    const s = (window as Win).Konva?.stages[0];
    const tr = s?.findOne('Transformer') as import('konva').default.Transformer | undefined;
    return tr?.nodes()[0]?.findAncestor('.tile', true)?.id() === id;
  }, id);
}
async function drag(x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}
async function pixel(x: number, y: number) {
  return readCanvasPixel(page, '.konvajs-content canvas', x, y);
}
const alpha = async (x: number, y: number) => (await pixel(x, y))[3];

beforeAll(async () => {
  files = await loadWebBundle();
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
  // A flat sky region provides a color reference; the asymmetrical silhouette and moon make reflection visible.
  art = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240"><rect width="360" height="240" fill="#387389"/><circle cx="256" cy="62" r="31" fill="#ffe6bd"/><path fill="#407273" d="M0 150 82 72 145 144 204 103 285 175 360 117V240H0Z"/><path fill="#254451" d="M0 145 58 128 132 177 232 112 317 165 360 151V240H0Z"/><path fill="#153544" d="M0 192Q91 152 166 189T360 181V240H0Z"/><path fill="#a7bdb3" d="M255 175Q160 194 224 205T184 240H135Q217 213 191 204T255 175Z"/></svg>`,
    ),
  )
    .png()
    .toBuffer();
  overlay = await sharp({ create: { width: 200, height: 160, channels: 4, background: '#e6ab67' } })
    .png()
    .toBuffer();
  if (evidence) await mkdir(evidence, { recursive: true });
}, 120_000);
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'sakkan-artist-'));
  server = await createServer(environment(dir), { adapters: false, port: 0, keys: newKeys() });
  origin = await server.app.listen({ host: '127.0.0.1', port: 0 });
  page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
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
  const wr = await page.request.post(origin + '/api/works', { data: { title: '山色習作' } });
  work = `${origin}/api/works/${rest.createWork.response.parse(await wr.json()).id}`;
  await page.request.patch(origin + '/api/settings', { data: { snap: { grid: false, guides: false } } });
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

it('inspects without changing artwork, and maps reflected clicks, drags, handles, marquee and pointer zoom', async () => {
  const { item: b } = await upload('月下山徑.png', art, 175, 220);
  await ready(b.id);
  await btn('黑白明度檢查').click();
  await btn('水平鏡像翻轉').click();
  const bar = page.getByRole('status', { name: '構圖檢查狀態' });
  await bar.waitFor();
  expect(
    await page
      .locator('.dot-grid.active')
      .locator('..')
      .evaluate((el) => getComputedStyle(el).transform),
  ).toBe('matrix(-1, 0, 0, 1, 0, 0)');
  expect(
    await page.evaluate(
      (id) =>
        (window as Win).Konva.stages[0]
          .findOne('#' + id)!
          .findOne('.caption')!
          .scaleX(),
      b.id,
    ),
  ).toBe(-1);
  expect(await page.locator('.artist-artwork').evaluate((el) => getComputedStyle(el).filter)).toBe('grayscale(1)');
  const w = 1280,
    px = w - (b.x + b.w / 2),
    py = b.y + b.h / 2;
  await page.mouse.click(px, py);
  await selected(b.id);
  await drag(px, py, -65, 32);
  await expect.poll(() => tile(b.id)).toMatchObject({ x: b.x + 65, y: b.y + 32 });
  const handle = await page.evaluate(() => {
    const a = (window as Win).Konva.stages[0].findOne('.bottom-right')!.getAbsolutePosition();
    return { x: innerWidth - a.x, y: a.y };
  });
  await drag(handle.x, handle.y, -26, 17);
  await expect.poll(async () => (await tile(b.id)).w).toBeGreaterThan(b.w + 10);
  const moved = await tile(b.id);
  await page.mouse.click(600, 610);
  await page.keyboard.down('Shift');
  try {
    await drag(w - moved.x - moved.w - 18, moved.y - 18, moved.w + 36, moved.h + 36);
  } finally {
    await page.keyboard.up('Shift');
  }
  await selected(b.id);
  await page.mouse.move(px, py);
  await page.mouse.wheel(0, -80);
  await expect.poll(async () => page.locator('.zoom').textContent()).not.toBe('100%');
  await shot('1-inspect-gray-flip');
  await bar.getByRole('button', { name: '恢復' }).click();
  await bar.waitFor({ state: 'detached' });
  expect(await btn('水平鏡像翻轉').getAttribute('aria-pressed')).toBe('false');
  expect(await btn('黑白明度檢查').getAttribute('aria-pressed')).toBe('false');
}, 60_000);

it('soft-erases a layer live, persists after reload, restores, undoes one stroke and toggles the mask', async () => {
  const { item: b } = await upload('夜山底圖.png', art, 160, 260),
    { item: u } = await upload('暖光疊色.png', overlay, 470, 235);
  await ready(b.id);
  await ready(u.id);
  const cx = u.x + u.w * 0.62,
    cy = u.y + u.h * 0.5;
  await clickTile(u.id, cx, cy);
  const row = page.getByRole('treeitem', { name: '暖光疊色.png' });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '編輯軟邊遮罩' }).click();
  const bar = page.getByRole('toolbar', { name: '軟邊遮罩工具列' });
  await bar.waitFor();
  await expect.poll(() => alpha(cx, cy)).toBe(255);
  await page.mouse.move(cx - 44, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy, { steps: 14 });
  await expect.poll(() => alpha(cx, cy)).toBeLessThan(12);
  await page.mouse.up();
  const strokes = async () => ((await tile(u.id)).data_json.soft_mask as { strokes: unknown[] })?.strokes.length;
  await expect.poll(strokes).toBe(1);
  await shot('2-soft-mask');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready(b.id);
  await page.waitForFunction(() => !!(window as Win).Konva?.stages[0].findOne('.stack-picture'));
  await expect.poll(() => alpha(cx, cy)).toBeLessThan(12);
  await clickTile(u.id, cx + 50, cy + 35);
  await row.getByRole('button', { name: '遮罩縮圖' }).click();
  await bar.getByRole('button', { name: '還原' }).click();
  await drag(cx - 25, cy, 50, 0);
  await expect.poll(strokes).toBe(2);
  await expect.poll(() => alpha(cx, cy)).toBeGreaterThan(245);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(strokes).toBe(1);
  await expect.poll(() => alpha(cx, cy)).toBeLessThan(12);
  await page.keyboard.press('Escape');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '停用遮罩' }).click();
  await expect.poll(() => alpha(cx, cy)).toBe(255);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '啟用遮罩' }).click();
  await expect.poll(() => alpha(cx, cy)).toBeLessThan(12);
}, 60_000);

it('renders the valid source-space mask on a stretched image despite a malformed neighboring stroke', async () => {
  const bytes = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ffbb88' } })
    .png()
    .toBuffer();
  const { item } = await upload('拉伸遮罩.png', bytes, 280, 200);
  await ready(item.id);
  const good = { mode: 'erase', size: 0.4, softness: 0, points: [0.5, 0.5] };
  const changed = await page.request.patch(`${work}/items/${item.id}`, {
    data: {
      rev: item.rev,
      w: 200,
      h: 100,
      data_json: { ...item.data_json, soft_mask: { strokes: [{ ...good, points: [1.1, 0.2] }, good] } },
    },
  });
  expect(changed.status(), await changed.text()).toBe(200);
  // A circular source radius of 20 becomes 40 horizontal × 20 vertical world pixels.
  await expect.poll(() => alpha(410, 250), { timeout: 10_000 }).toBe(20);
  expect(await alpha(380, 278)).toBe(255);
}, 45_000);

it('keeps consecutive gestures visible while saving; splits an excursion instead of erasing along the edge', async () => {
  const { item } = await upload('遮罩測試.png', art, 220, 210);
  await ready(item.id);
  await clickTile(item.id, 345, 280);
  await btn('軟邊遮罩').click();
  const revisions: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((ok) => {
    release = ok;
  });
  await page.route(`**/items/${item.id}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      revisions.push(route.request().postDataJSON().rev);
      if (revisions.length === 1) await gate;
    }
    await route.continue();
  });
  try {
    await drag(300, 270, 50, 0);
    await expect.poll(() => revisions.length).toBe(1);
    await page.mouse.move(310, 330);
    await page.mouse.down();
    await page.mouse.move(170, 330, { steps: 10 });
    await page.mouse.move(170, 425, { steps: 10 });
    await page.mouse.move(300, 425, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => alpha(324, 270)).toBeLessThan(12);
    await expect.poll(() => alpha(260, 425)).toBeLessThan(12);
    expect(await alpha(221, 378)).toBe(255);
    expect(revisions).toHaveLength(1);
  } finally {
    release();
  }
  await expect
    .poll(
      async () => ((await tile(item.id)).data_json.soft_mask as { strokes: unknown[] } | undefined)?.strokes.length,
      { timeout: 10_000 },
    )
    .toBe(3);
  expect(revisions).toEqual([item.rev, item.rev + 1]);
  await expect.poll(() => alpha(221, 378)).toBe(255);
}, 60_000);

it('blocks cropping animated WebP but accepts an animated GIF first frame', async () => {
  const width = 96,
    height = 80;
  const colors = Buffer.concat([Buffer.alloc(width * height * 3, 0x33), Buffer.alloc(width * height * 3, 0xee)]);
  const frames = () => sharp(colors, { raw: { width, height: height * 2, channels: 3, pageHeight: height } });
  const webp = await upload(
    '動畫.webp',
    await frames()
      .webp({ delay: [100, 100] })
      .toBuffer(),
    240,
    200,
    'image/webp',
  );
  const gif = await upload(
    '動畫.gif',
    await frames()
      .gif({ delay: [100, 100] })
      .toBuffer(),
    600,
    200,
    'image/gif',
  );
  await ready(webp.item.id);
  await clickTile(webp.item.id, 280, 240);
  expect(await btn('裁切').isDisabled()).toBe(true);
  await ready(gif.item.id);
  await clickTile(gif.item.id, 650, 240);
  expect(await btn('裁切').isEnabled()).toBe(true);
}, 45_000);

it('uses the oriented JPEG dimensions for a square crop and lets Enter activate its focused HUD control', async () => {
  const jpeg = await sharp(art).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const { item } = await upload('直幅.jpg', jpeg, 200, 210, 'image/jpeg');
  await ready(item.id);
  await clickTile(item.id, 270, 290);
  await btn('裁切').click();
  const hud = page.getByRole('toolbar', { name: '裁切工具列' }),
    ratio = hud.getByRole('button', { name: '1:1' });
  await ratio.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => hud.locator('output').textContent()).toBe('168 × 168 px');
  await hud.getByRole('button', { name: '取消' }).focus();
  await page.keyboard.press('Enter');
  await hud.waitFor({ state: 'detached' });
  expect((await scene()).items).toHaveLength(1);
  await btn('裁切').click();
  await ratio.click();
  await expect.poll(() => hud.locator('output').textContent()).toBe('168 × 168 px');
  const [cropped] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/crop')),
    btn('剪成新圖卡').click(),
  ]);
  expect(rest.cropItem.response.parse(await cropped.json()).version).toMatchObject({ width: 168, height: 168 });
}, 60_000);

it('cuts a moved square selection into a new PNG with the exact source pixels, then undoes the card', async () => {
  const { item: b } = await upload('溪谷色稿.png', art, 220, 190);
  await ready(b.id);
  await clickTile(b.id, 310, 270);
  await btn('裁切').click();
  const hud = page.getByRole('toolbar', { name: '裁切工具列' });
  await hud.getByRole('button', { name: '1:1' }).click();
  const box = (await page.locator('.crop-box').boundingBox())!;
  await drag(box.x + box.width / 2, box.y + box.height / 2, 26, 12);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/crop')),
    hud.getByRole('button', { name: '剪成新圖卡' }).click(),
  ]);
  expect(res.status(), await res.text()).toBe(200);
  const { rect } = rest.cropItem.request.shape.body.parse(res.request().postDataJSON()),
    { item, version } = rest.cropItem.response.parse(await res.json());
  expect(version.width).toBe(version.height);
  expect(version.width).toBe(Math.round(rect.w * 360));
  expect(item.id).not.toBe(b.id);
  expect(rect.x).toBeGreaterThan(0.27);
  const png = await (await page.request.get(work + '/blobs/' + version.blob_sha)).body(),
    pixels = await sharp(png).ensureAlpha().raw().toBuffer(),
    reference = await sharp(art)
      .extract({
        left: Math.round(rect.x * 360),
        top: Math.round(rect.y * 240),
        width: version.width!,
        height: version.height!,
      })
      .ensureAlpha()
      .raw()
      .toBuffer();
  expect(pixels.equals(reference)).toBe(true);
  await selected(item.id);
  await ready(item.id);
  await shot('3-crop-card');
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await scene()).items.map((i) => i.id)).toEqual([b.id]);
}, 60_000);

it('samples the exact displayed Hex at fractional DPR, copies it and uploads a selectable, undoable palette', async () => {
  const withHole = await sharp(art)
    .ensureAlpha()
    .composite([
      {
        input: await sharp({ create: { width: 24, height: 24, channels: 4, background: '#ffffff' } })
          .png()
          .toBuffer(),
        left: 0,
        top: 0,
        blend: 'dest-out',
      },
    ])
    .png()
    .toBuffer();
  const { item } = await upload('山霧參考.png', withHole, 220, 180);
  await ready(item.id);
  await clickTile(item.id, 345, 285);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await btn('吸色滴管').click();
  await page.mouse.move(223, 183);
  await expect.poll(() => page.locator('.eye-preview span').textContent()).toBe('透明區域');
  await page.mouse.click(223, 183);
  expect(await page.locator('.swatch-row').count()).toBe(0);
  const rgb = await pixel(258, 212),
    hex =
      '#' +
      rgb
        .slice(0, 3)
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
  expect(rgb[3]).toBe(255);
  expect(rgb[2]).toBeGreaterThan(rgb[0] + 35);
  await page.mouse.move(258, 212);
  await expect.poll(() => page.locator('.eye-preview span').textContent()).toBe(hex);
  await page.mouse.click(258, 212);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(hex);
  const tray = page.getByRole('complementary', { name: '吸色色票暫存' });
  await tray.getByText(hex, { exact: false }).first().waitFor();
  await page.mouse.click(220 + 256, 180 + 62);
  const [r] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/upload')),
    tray.getByRole('button', { name: '貼成畫布色票卡' }).click(),
  ]);
  const card = rest.upload.response.parse(await r.json());
  expect(card.version.width).toBe(520);
  expect(card.item.w).toBe(260);
  const b = bounds(item),
    p = bounds(card.item);
  expect(p.x >= b.x + b.w || p.x + p.w <= b.x || p.y >= b.y + b.h || p.y + p.h <= b.y).toBe(true);
  await ready(card.item.id);
  await selected(card.item.id);
  const png = await (await page.request.get(work + '/blobs/' + card.version.blob_sha)).body(),
    strip = await sharp(png).extract({ left: 350, top: 4, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  expect([...strip]).toEqual(rgb.slice(0, 3));
  await shot('4-eyedropper-palette');
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await scene()).items.length).toBe(1);
}, 60_000);

it('pans toward a reflected DOM bubble when jumping from the thread list', async () => {
  // This server has no agent adapters; opening the thread mounts the model and command pickers.
  await page.route('**/agents/*/models', (route) => route.fulfill({ json: { models: [] } }));
  await page.route('**/agents/*/commands*', (route) => route.fulfill({ json: { commands: [] } }));
  const agent = await page.request.post(work + '/agents', { data: { kind: 'pi', name: '跳轉測試' } });
  expect(agent.status(), await agent.text()).toBe(200);
  const session = await page.request.post(`${work}/agents/${(await agent.json()).id}/sessions`);
  expect(session.status(), await session.text()).toBe(200);
  const message = await page.request.post(work + '/messages', {
    data: {
      session_id: (await session.json()).id,
      client_key: '01J00000000000000000000001',
      text: '遠方的氣泡',
      selections: [],
      anchor_x: 1700,
      anchor_y: 320,
    },
  });
  expect(message.status(), await message.text()).toBe(200);
  const bubble = page.locator('[data-thread]').first(),
    center = () =>
      bubble.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return b.x + b.width / 2;
      });
  await btn('水平鏡像翻轉').click();
  await expect.poll(center).toBeLessThan(0);
  await page.mouse.dblclick(430, 410);
  await page.getByRole('menuitem', { name: /遠方的氣泡/ }).click();
  await expect.poll(center, { timeout: 10_000 }).toBeCloseTo(640, 0);
}, 60_000);

it('searches a distant item by title, flies to its center and selects it', async () => {
  const { item: near } = await upload('山徑草稿.png', art, 150, 180),
    { item: far } = await upload('遠方燈塔 · Opal.png', art, 4100, -1950);
  await ready(near.id);
  await page.keyboard.press(`${mod}+k`);
  const d = page.getByRole('dialog', { name: '搜尋畫布' }),
    input = d.getByPlaceholder('搜尋圖片、分組、備註、對話或 PSD 圖層…');
  await input.fill('OPAL');
  await d.getByRole('option', { name: /遠方燈塔/ }).waitFor();
  await shot('5-spotlight-search');
  await input.press('Enter');
  await d.waitFor({ state: 'detached' });
  await selected(far.id);
  await ready(far.id);
  const p = await page.evaluate((id) => {
    const n = (window as Win).Konva.stages[0].findOne('#' + id)!,
      r = n.findOne('Rect')!;
    return r.getAbsoluteTransform().point({ x: r.width() / 2, y: r.height() / 2 });
  }, far.id);
  expect(p.x).toBeCloseTo(640, 0);
  expect(p.y).toBeCloseTo(400, 0);
  await page.getByText('已定位：遠方燈塔 · Opal.png', { exact: true }).waitFor();
}, 60_000);
