import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page, type Locator } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { psdMime, rest, type PsdManifest } from '@sakkan/shared';
import { createServer } from '../../server/src/http/app';
import { newKeys } from '../../server/src/http/security';
import { environment } from '../../server/src/works/environment';
import { loadWebBundle, readCanvasPixel } from './web-bundle';

// Use the exact writer and image decoder already installed by the server workspace.
const serverRequire = createRequire(new URL('../../server/package.json', import.meta.url));
const { writePsdBuffer } = serverRequire('ag-psd') as typeof import('../../server/node_modules/ag-psd');
const sharp = serverRequire('sharp') as typeof import('../../server/node_modules/sharp');
type Layer = import('../../server/node_modules/ag-psd').Layer;
const multiMod = process.platform === 'darwin' ? 'Meta' : 'Control';
const evidence = process.env.SAKKAN_PSD_EVIDENCE;
let server: Awaited<ReturnType<typeof createServer>>, origin: string, dir: string, browser: Browser, page: Page;
let files: Map<string, string | Uint8Array>, errors: string[], source: Buffer, large: Buffer;
let sky: number[];
const star = [255, 242, 180, 255],
  amberSun = [255, 211, 149, 255];
const difference = (got: number[], reference: number[]) => Math.max(...reference.map((v, i) => Math.abs(v - got[i])));
// The selected PSD is raw RGBA; unedited tiles and new raster copies can use lossy WebP thumbnails.
const colorAt = (x: number, y: number, ref: number[]) =>
  expect.poll(async () => difference(await pixel(x, y), ref), { timeout: 10_000 });
const W = 256,
  H = 300;
async function art(svg: string) {
  const data = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${svg}</svg>`,
    ),
  )
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { width: W, height: H, data: new Uint8ClampedArray(data) };
}
async function makeSource() {
  const bg = await art(
    `<defs><linearGradient id="a" x2="0%" y2="100%"><stop stop-color="#19314d"/><stop offset="1" stop-color="#c79991"/></linearGradient></defs><rect width="256" height="300" fill="url(#a)"/><path fill="#737389" d="M0 175 39 142 86 169 149 105 174 132 189 127 256 186V300H0Z"/><path fill="#464964" d="M0 218 55 180 83 186 130 142 166 168 192 151 256 208V300H0Z"/><path fill="#343c52" d="M0 232Q35 197 84 221T170 211Q215 179 256 199V300H0Z"/><path fill="#242e42" d="M0 251Q43 224 108 243T208 238Q245 221 256 229V300H0Z"/>`,
  );
  sky = [...bg.data.slice((W * 40 + 38) * 4, (W * 40 + 38) * 4 + 4)];
  const sun = async (color: string) => art(`<circle cx="178" cy="77" r="25" fill="${color}"/>`);
  const amber = await sun('#ffd395'),
    blue = await sun('#afecff');
  const stars = await art(
    '<g fill="#fff2b4"><circle cx="38" cy="40" r="5"/><circle cx="67" cy="68" r="2"/><circle cx="117" cy="36" r="2.5"/><circle cx="212" cy="34" r="1.5"/></g>',
  );
  const cloud = await art(
    '<g fill="#cbb5b9"><path d="M27 90Q46 84 52 89Q64 76 74 87Q86 88 94 92H23Z"/><path d="M150 100Q165 94 174 96Q185 81 200 93Q215 92 230 101H150Z"/></g>',
  );
  const glow = await art('<circle cx="176" cy="74" r="21" fill="#8e7b58" opacity=".3"/>');
  const mask = await art(
    '<defs><linearGradient id="m"><stop stop-color="black"/><stop offset="1" stop-color="white"/></linearGradient></defs><rect width="256" height="300" fill="url(#m)"/>',
  );
  const layers: Layer[] = [
    { name: '山稜底色', imageData: bg },
    { name: '曲線調整', hidden: true, adjustment: { type: 'brightness/contrast', brightness: 4 } },
    {
      name: '天體色票',
      blendMode: 'pass through',
      children: [
        { name: '冰藍', hidden: true, imageData: blue },
        { name: '琥珀', imageData: amber },
      ],
    },
    {
      name: '暖邊光',
      clipping: true,
      blendMode: 'linear dodge',
      opacity: 0.7,
      fillOpacity: 0.6,
      imageData: glow,
      mask: { left: 0, top: 0, defaultColor: 0, imageData: mask },
    },
    { name: '薄雲', imageData: cloud },
    { name: '星光', imageData: stars, comps: { settings: [{ compList: [17], enabled: false }] } },
  ];
  const raw = { width: W, height: H, channels: 4 as const };
  const merged = await sharp(Buffer.from(bg.data), { raw })
    .composite([amber, cloud, stars].map((p) => ({ input: Buffer.from(p.data), raw })))
    .raw()
    .toBuffer();
  return writePsdBuffer(
    {
      width: W,
      height: H,
      children: layers,
      imageData: { ...bg, data: new Uint8ClampedArray(merged) },
      imageResources: {
        versionInfo: { hasRealMergedData: true, writerName: 'Sakkan test', readerName: 'Sakkan test', fileVersion: 1 },
        layerComps: { list: [{ id: 17, name: '無星薄暮', capturedInfo: 1 }] },
      },
    },
    { compress: true, noBackground: true },
  );
}
beforeAll(async () => {
  files = await loadWebBundle();
  browser = await chromium.launch({
    ...(process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  source = await makeSource();
  const pixel = { width: 1, height: 1, data: new Uint8ClampedArray([60, 95, 130, 255]) };
  large = writePsdBuffer(
    {
      width: 180,
      height: 120,
      children: [
        {
          name: '全部色票',
          children: [
            {
              name: '分頁',
              children: Array.from({ length: 212 }, (_, i) => ({
                name: `色票 ${i}`,
                hidden: i !== 0,
                imageData: pixel,
              })),
            },
          ],
        },
      ],
      imageResources: {
        versionInfo: { hasRealMergedData: false, fileVersion: 1, readerName: 'Sakkan', writerName: 'Sakkan' },
      },
    },
    { psb: true, compress: true, noBackground: true },
  );
  if (evidence) await mkdir(evidence, { recursive: true });
}, 120_000);
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'psd-panel-'));
  server = await createServer(environment(dir), { adapters: false, port: 0, keys: newKeys() });
  origin = await server.app.listen({ host: '127.0.0.1', port: 0 });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  errors = [];
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.status() >= 400 && path.includes('/psd')) errors.push(`${r.status()} ${path}`);
  });
  // Production JS/CSS/font assets in memory; all REST calls, login and SSE reach a fresh real server.
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname,
      file = files.get(path === '/' ? '/index.html' : path);
    if (file === undefined) return route.continue();
    return route.fulfill({
      contentType:
        path === '/'
          ? 'text/html'
          : path.endsWith('.js')
            ? 'text/javascript'
            : path.endsWith('.css')
              ? 'text/css'
              : 'application/octet-stream',
      body: typeof file === 'string' ? file : Buffer.from(file),
    });
  });
  // Playwright's route interception only handles the first URL of a redirect chain. Log in
  // before navigating so '/' always loads this build, even when dist/ contains an older build.
  const login = await page.request.get(origin + server.loginPath, { maxRedirects: 0 });
  expect(login.status()).toBe(302);
  await page.goto(origin);
  await page.locator('.surface canvas').first().waitFor();
}, 30_000);
afterEach(async () => {
  try {
    await page?.close();
    await server?.app.close();
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
});
async function drop(psb = false, x = 120, y = 122, bytes = psb ? large : source) {
  const height = bytes.readUInt32BE(14),
    width = bytes.readUInt32BE(18);
  const done = page.waitForResponse((r) => r.url().endsWith('/upload') && r.request().method() === 'POST', {
    timeout: psb ? 45_000 : 25_000,
  });
  await page.evaluate(
    ({ b64, name, x, y }) => {
      const dt = new DataTransfer();
      dt.items.add(
        new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: 'application/octet-stream' }),
      );
      document
        .querySelector('.surface')!
        .dispatchEvent(
          new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }),
        );
    },
    { b64: bytes.toString('base64'), name: psb ? '色票.PSB' : '暮光研究.PSD', x: x + width / 2, y: y + height / 2 },
  );
  const res = await done;
  expect(res.status(), await res.text()).toBe(200);
  const d = rest.upload.response.parse(await res.json());
  expect(d.version.mime).toBe(psdMime);
  expect(d.item.x).toBe(x);
  expect(d.item.y).toBe(y);
  await expect
    .poll(
      async () => {
        const work = await page.request.get(`${origin}/api/works/${d.item.work_id}`);
        return rest.getWork.response.parse(await work.json()).items.find((i) => i.id === d.item.id)?.current_version
          ?.mime;
      },
      { timeout: psb ? 20_000 : 10_000 },
    )
    .toBe(psdMime);
  return {
    base: `${origin}/api/works/${d.item.work_id}/items/${d.item.id}/psd`,
    work: `${origin}/api/works/${d.item.work_id}`,
    x: d.item.x,
    y: d.item.y,
    item: d.item,
  };
}
const panel = () => page.getByRole('region', { name: 'PSD 圖層面板' }),
  row = (s: string) => panel().getByRole('treeitem', { name: s, exact: true }),
  btn = (s: string) => panel().getByRole('button', { name: s, exact: true });
const eye = (s: string) => btn(`${s}可見度`),
  pressed = (s: string) => eye(s).getAttribute('aria-pressed');
async function selectAt(x = 120, y = 122) {
  await page.waitForFunction(
    (p) =>
      !!(window as Window & { Konva?: typeof import('konva').default }).Konva?.stages[0]
        ?.getIntersection(p)
        ?.findAncestor('.tile', true),
    { x: x + 35, y: y + 45 },
  );
  await page.mouse.click(x + 35, y + 45);
  await panel().getByRole('treeitem').first().waitFor();
}
async function shot(name: string) {
  if (evidence) {
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.screenshot({ path: join(evidence, `${name}.png`) });
  }
}
async function center(el: Locator) {
  const b = await el.boundingBox();
  if (!b) throw Error('Control has no bounds');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function menu(layer: string, action: string) {
  await row(layer).click({ button: 'right' });
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
async function pixel(x: number, y: number) {
  return readCanvasPixel(page, '.surface .konvajs-content canvas', x, y);
}
async function doc(base: string) {
  return rest.getPsdManifest.response.parse(await (await page.request.get(base)).json());
}
async function reset() {
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/psd/reset') && r.status() === 200),
    btn('還原原始圖層').click(),
  ]);
  await expect.poll(() => panel().getAttribute('aria-busy'), { timeout: 10_000 }).toBe('false');
  await expect.poll(() => btn('還原原始圖層').isDisabled(), { timeout: 10_000 }).toBe(true);
}
async function visibleInViewport(el: Locator) {
  const b = await el.boundingBox(),
    s = page.viewportSize()!;
  expect(b).toBeTruthy();
  expect(b!.x).toBeGreaterThanOrEqual(-1);
  expect(b!.y).toBeGreaterThanOrEqual(-1);
  expect(b!.x + b!.width).toBeLessThanOrEqual(s.width + 1);
  expect(b!.y + b!.height).toBeLessThanOrEqual(s.height + 1);
}

it('selects the dropped PSD, pins across deselection, sweeps and solos without losing switches; toggles exclusive folders and compares actual canvas pixels', async () => {
  const { base, x, y } = await drop();
  expect(await panel().count()).toBe(0);
  await colorAt(x + 38, y + 40, star).toBeLessThanOrEqual(4);
  await selectAt();
  // An external PATCH must reach both the panel and the canvas without reselecting.
  const initial = await doc(base),
    stars = initial.manifest.layers.find((l) => l.name === '星光')!;
  const other = await page.request.patch(base + '/state', {
    data: {
      overrides: { [stars.id]: { visible: false } },
      useOriginalComposite: false,
      expected_version_id: initial.version_id,
      expected_updated_at: initial.updated_at,
    },
  });
  expect(other.status(), await other.text()).toBe(200);
  await expect.poll(() => pressed('星光'), { timeout: 10_000 }).toBe('false');
  await colorAt(x + 38, y + 40, sky).toBeLessThanOrEqual(2);
  await btn('原始狀態').click();
  await shot('01-selected');
  await btn('釘選面板').click();
  await page.mouse.click(1010, 660);
  expect(await panel().count()).toBe(1);
  await btn('釘選面板').click();
  await panel().waitFor({ state: 'detached' });
  await selectAt();
  await page.mouse.click(1000, 665);
  await panel().waitFor({ state: 'detached' });
  await shot('02-unselected');
  await selectAt();
  const start = await center(eye('星光')),
    end = await center(eye('薄雲'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 7 });
  await page.mouse.up();
  expect(await pressed('星光')).toBe('false');
  expect(await pressed('薄雲')).toBe('false');
  await colorAt(x + 38, y + 40, sky).toBeLessThanOrEqual(2);
  const switches = () =>
    panel()
      .locator('.psd-eye')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-pressed')));
  const before = await switches();
  await eye('星光').click({ modifiers: ['Alt'] });
  // Solo hides the other root branches. An inactive folder preserves its children's own switches.
  expect(await pressed('天體色票')).toBe('false');
  expect(await row('琥珀').evaluate((el) => el.classList.contains('off'))).toBe(true);
  expect(await pressed('星光')).toBe('true');
  await colorAt(x + 38, y + 40, star).toBeLessThanOrEqual(1);
  await eye('星光').click({ modifiers: ['Alt'] });
  expect(await switches()).toEqual(before);
  await menu('天體色票', '設為互斥單選資料夾');
  await eye('冰藍').click();
  expect(await pressed('琥珀')).toBe('false');
  expect(await pressed('冰藍')).toBe('true');
  await expect
    .poll(
      async () => {
        const c = await pixel(x + 178, y + 77);
        return c[2] > c[0] && c[3] === 255;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await expect
    .poll(async () => Object.values((await doc(base)).state.radioGroups), { timeout: 10_000 })
    .toEqual([true]);
  await btn('對照原檔合併圖').click();
  await colorAt(x + 178, y + 77, amberSun).toBeLessThanOrEqual(4);
  await btn('對照原檔合併圖').click();
  await colorAt(x + 38, y + 40, sky).toBeLessThanOrEqual(1);
  await btn('預覽暖邊光遮罩').click();
  await colorAt(x + 38, y + 40, sky).toBeGreaterThan(15);
  expect(await btn('預覽暖邊光遮罩').getAttribute('aria-pressed')).toBe('true');
  await shot('03-mask-preview');
  await btn('預覽暖邊光遮罩').click();
}, 90_000);

it('edits real comps, opacity and Special 8 Fill; merges siblings/selection/groups/visible, restores the original tree and materializes real PNGs', async () => {
  const { base, work, x, y } = await drop();
  await selectAt();
  const original = (await doc(base)).manifest;
  await btn('無星薄暮').click();
  expect(await pressed('星光')).toBe('false');
  await btn('原始狀態').click();
  expect(await pressed('星光')).toBe('true');
  await row('暖邊光').click();
  expect(await panel().getByRole('combobox').locator('option').count()).toBe(27);
  await panel()
    .getByRole('button', { name: /^填充 / })
    .click();
  let field = panel().getByRole('spinbutton', { name: '填充' });
  await field.fill('30');
  await field.press('Enter');
  await btn('填充 30%').waitFor();
  await panel().getByRole('combobox').selectOption('multiply');
  expect(
    await panel()
      .getByRole('button', { name: /^填充 / })
      .count(),
  ).toBe(0);
  const opacity = panel().getByRole('button', { name: /^不透明度 / });
  await opacity.click();
  field = panel().getByRole('spinbutton', { name: '不透明度' });
  await field.fill('50');
  await field.press('Enter');
  const p = await center(opacity);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 40, p.y, { steps: 8 });
  await page.mouse.up();
  await btn('不透明度 70%').waitFor();
  await page.keyboard.down('Shift');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 40, p.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await btn('不透明度 74%').waitFor();
  await btn('新增自訂組合').click();
  await btn('組合 1').dblclick();
  const rename = panel().getByRole('textbox', { name: '組合名稱' });
  await rename.fill('微光');
  await rename.press('Enter');
  await btn('微光').waitFor();
  await btn('原始狀態').click();
  await btn('微光').click();
  expect(await panel().getByRole('combobox').inputValue()).toBe('multiply');
  await btn('不透明度 74%').waitFor();
  await shot('04-custom-comp');
  await btn('新增自訂組合').click();
  await btn('組合 2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '刪除自訂組合' }).click();
  expect(await btn('組合 2').count()).toBe(0);
  await btn('原始狀態').click();
  await btn('無星薄暮').click();
  await colorAt(x + 38, y + 40, sky).toBeLessThanOrEqual(1);
  const current = await pixel(x + 38, y + 40);
  const items = async () => rest.getWork.response.parse(await (await page.request.get(work)).json()).items;
  await btn('另存組合到畫布').click();
  await expect.poll(async () => (await items()).length, { timeout: 10_000 }).toBe(2);
  const saved = (await items()).find((t) => t.current_version?.mime === 'image/png')!;
  await colorAt(saved.x + 38, saved.y + 40, current).toBeLessThanOrEqual(4);
  await btn('批次平鋪所有組合到畫布').click();
  await expect.poll(async () => (await items()).length, { timeout: 10_000 }).toBe(4);
  const download = page.waitForEvent('download'),
    exporting = page.waitForRequest((r) => r.url().endsWith('/psd/export-png'));
  const { version_id, updated_at } = await doc(base);
  await btn('匯出原解析度 PNG').click();
  expect((await exporting).postDataJSON()).toMatchObject({
    expected_version_id: version_id,
    expected_updated_at: updated_at,
  });
  const stream = await (await download).createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const image = sharp(Buffer.concat(chunks));
  expect(await image.metadata()).toMatchObject({ format: 'png', width: W, height: H });
  expect([...(await image.extract({ left: 38, top: 40, width: 1, height: 1 }).ensureAlpha().raw().toBuffer())]).toEqual(
    current,
  );
  await page.mouse.click(70, 690);
  await panel().waitFor({ state: 'detached' });
  await shot('05-materialized');
  await selectAt();
  page.on('dialog', (d) => d.accept());
  await reset();
  async function verifyMerge(action: string, target: string) {
    await row(target).click({ button: 'right' });
    if (action === '向下合併') await shot('06-merge-menu');
    await page.getByRole('menuitem', { name: action, exact: true }).click();
    const merged = (m: PsdManifest) => m.layers.some((n) => n.id.startsWith('merged_'));
    await expect.poll(async () => merged((await doc(base)).manifest), { timeout: 10_000 }).toBe(true);
    await expect
      .poll(
        () =>
          panel()
            .getByRole('treeitem', { name: /已合併|^合併可見圖層$/ })
            .count(),
        { timeout: 10_000 },
      )
      .toBe(1);
    // A merged document uses the live compositor. Wait for its frame, rather than the
    // tree update (which precedes proxy fetch/decode), before requesting reset.
    await page.waitForFunction(() => {
      const stage = (window as Window & { Konva?: typeof import('konva').default }).Konva?.stages[0];
      return stage
        ?.find('Image')
        .some(
          (node) =>
            node.getAttr('image') instanceof HTMLCanvasElement &&
            node.findAncestors('.tile').length &&
            node.parent?.find('Text').some((text) => String(text.getAttr('text')).startsWith('PSD ·')),
        );
    });
    await reset();
    expect((await doc(base)).manifest).toEqual(original);
  }
  await eye('星光').click({ modifiers: ['Alt'] });
  const merging = page.waitForRequest((r) => r.url().endsWith('/psd/merge'));
  await verifyMerge('向下合併', '星光');
  expect((await merging).postDataJSON()).toMatchObject({
    state: { overrides: {} },
    expected_version_id: expect.any(String),
    expected_updated_at: expect.any(String),
  });
  expect((await merging).postDataJSON().state.overrides).toEqual({});
  await verifyMerge('向上合併', '薄雲');
  await row('星光').click();
  await row('暖邊光').click({ modifiers: ['Shift'] });
  expect(await panel().locator('[role="treeitem"][aria-selected="true"]').count()).toBe(3);
  await row('暖邊光').click({ modifiers: [multiMod] });
  expect(await panel().locator('[role="treeitem"][aria-selected="true"]').count()).toBe(2);
  await verifyMerge('合併所選圖層', '薄雲');
  // A partial merge cannot split the folder from its clipping chain. Release the
  // dependent layer first so this command exercises a lossless group merge.
  await menu('暖邊光', '釋放剪裁遮色片');
  await row('暖邊光').locator('.psd-clip').waitFor({ state: 'detached' });
  await verifyMerge('合併群組', '天體色票');
  await verifyMerge('合併可見圖層', '星光');
}, 150_000);

it('refreshes the document on a stale export stamp without starting a download', async () => {
  const { base } = await drop();
  await selectAt();
  await row('星光').waitFor();
  const before = await doc(base),
    endpoint = base + '/export-png';
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.route(
    endpoint,
    (route) =>
      route.continue({
        postData: JSON.stringify({ ...route.request().postDataJSON(), expected_updated_at: 'stale-stamp' }),
      }),
    { times: 1 },
  );
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url() === endpoint),
    page.waitForResponse((r) => r.url() === base && r.request().method() === 'GET'),
    btn('匯出原解析度 PNG').click(),
  ]);
  expect(res.status()).toBe(409);
  await expect.poll(() => btn('匯出原解析度 PNG').isEnabled(), { timeout: 10_000 }).toBe(true);
  expect(downloads).toBe(0);
  expect((await doc(base)).version_id).toBe(before.version_id);
  expect(errors.splice(0)).toEqual([`409 ${new URL(endpoint).pathname}`]);
}, 45_000);

it('organizes flat siblings into an exclusive folder, toggles clips and renames inline, then restores the original PSD', async () => {
  const { base, x, y } = await drop(),
    original = await doc(base);
  await selectAt();
  await row('薄雲').click();
  await row('星光').click({ modifiers: [multiMod] });
  await menu('薄雲', '建立單選差分組');
  await row('新群組').getByText('單選', { exact: true }).waitFor();
  expect(await pressed('薄雲')).toBe('false');
  expect(await pressed('星光')).toBe('true');
  await btn('收合新群組').click();
  expect(await row('星光').count()).toBe(0);
  await btn('展開新群組').click();
  await eye('薄雲').click();
  expect(await pressed('薄雲')).toBe('true');
  expect(await pressed('星光')).toBe('false');
  await colorAt(x + 38, y + 40, sky).toBeLessThanOrEqual(2);
  // Commit the current eye switches even when the debounced PATCH has not yet fired.
  await menu('新群組', '重新命名');
  const name = panel().getByRole('textbox', { name: '圖層名稱' });
  await name.fill('天空差分');
  await name.press('Enter');
  await row('天空差分').waitFor();
  await row('星光').locator('.psd-name').dblclick();
  await name.fill('星點');
  await name.press('Tab');
  await row('星點').waitFor();
  await row('星點').locator('.psd-name').dblclick();
  await name.fill('不保存');
  await name.press('Escape');
  expect(await row('星點').count()).toBe(1);
  await menu('星點', '建立剪裁遮色片');
  await row('星點').getByText('↳', { exact: true }).waitFor();
  await shot('09-radio-clipping');
  await menu('星點', '釋放剪裁遮色片');
  await row('星點').locator('.psd-clip').waitFor({ state: 'detached' });
  await menu('天空差分', '解散資料夾');
  await row('天空差分').waitFor({ state: 'detached' });
  expect(await row('星點').getAttribute('aria-level')).toBe('1');
  expect(await pressed('星點')).toBe('false');
  await menu('星點', '建立圖層資料夾');
  await row('新群組').waitFor();
  expect(await row('新群組').locator('.radio').count()).toBe(0);
  page.on('dialog', (d) => d.accept());
  await reset();
  expect(await doc(base)).toEqual({ ...original, updated_at: expect.any(String) });
  await row('星光').waitFor();
  await colorAt(x + 38, y + 40, star).toBeLessThanOrEqual(4);
}, 90_000);

it('renders a clipping-only edit after reload even without embedded merged data or state overrides', async () => {
  const fill = (color: string, width = W) => art(`<rect width="${width}" height="${H}" fill="${color}"/>`);
  const bytes = writePsdBuffer(
    {
      width: W,
      height: H,
      children: [
        { name: '底色', imageData: await fill('#409080') },
        { name: '剪裁基底', imageData: await fill('#224488', 60) },
        { name: '紅色', imageData: await fill('#c84840') },
      ],
      imageResources: {
        versionInfo: { hasRealMergedData: false, fileVersion: 1, readerName: 'test', writerName: 'test' },
      },
    },
    { noBackground: true },
  );
  const { base, x, y } = await drop(false, 120, 122, bytes),
    original = await doc(base);
  expect(original.manifest.hasCompositePreview).toBe(false);
  const sample = (color: number[]) => colorAt(x + 125, y + 95, color);
  await selectAt();
  await sample([200, 72, 64, 255]).toBeLessThanOrEqual(4);
  await row('底色').click({ button: 'right' });
  expect(await page.getByRole('menuitem', { name: '建立剪裁遮色片' }).isDisabled()).toBe(true);
  await page.keyboard.press('Escape');
  await menu('紅色', '建立剪裁遮色片');
  await sample([64, 144, 128, 255]).toBeLessThanOrEqual(1);
  const clipped = await doc(base);
  expect(clipped.state).toEqual(original.state);
  expect(clipped.manifest_modified).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sample([64, 144, 128, 255]).toBeLessThanOrEqual(1);
  await selectAt();
  expect(await btn('還原原始圖層').isEnabled()).toBe(true);
  page.on('dialog', (d) => d.accept());
  await reset();
  expect(await doc(base)).toEqual({ ...original, updated_at: expect.any(String) });
  await sample([200, 72, 64, 255]).toBeLessThanOrEqual(4);
}, 90_000);

it.each([50, 150])(
  'keeps the panel, bottom actions and context menu inside the viewport at %i%% UI scale',
  async (scale) => {
    await page.request.patch(origin + '/api/settings', { data: { ui_scale: scale } });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.surface canvas').first().waitFor();
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')), {
        timeout: 10_000,
      })
      .toBe(String(scale / 100));
    const { x, y } = await drop(false, 960, 470);
    await selectAt(x, y);
    await visibleInViewport(panel());
    await visibleInViewport(btn('匯出原解析度 PNG'));
    const r = (await panel().boundingBox())!;
    expect(r.x + r.width).toBeLessThanOrEqual(x);
    expect(r.width).toBeCloseTo((288 * scale) / 100, 0);
    expect(r.y).toBeGreaterThanOrEqual(60 * (scale / 100) - 1);
    await shot(`07-scale-${scale}`);
    await row('天體色票').click({ button: 'right' });
    await visibleInViewport(page.getByRole('menu'));
    await page.getByRole('menu').press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
  },
  45_000,
);

it('drops an octet-stream PSB, windows over 200 layers, and folds nested folders recursively', async () => {
  await drop(true);
  await selectAt();
  const tree = panel().getByRole('tree'),
    rows = tree.getByRole('treeitem');
  expect(await rows.count()).toBeLessThan(24);
  await btn('收合全部色票').click({ modifiers: ['Alt'] });
  expect(await rows.count()).toBe(1);
  await btn('展開全部色票').click();
  expect(await rows.count()).toBe(2);
  await btn('收合全部色票').click();
  await btn('展開全部色票').click({ modifiers: ['Alt'] });
  await row('色票 211').waitFor();
  await tree.evaluate((n) => {
    n.scrollTop = n.scrollHeight;
  });
  await row('色票 0').waitFor();
  expect(await rows.count()).toBeLessThan(24);
  await eye('色票 0').click();
  expect(await pressed('色票 0')).toBe('false');
  await shot('08-214-layers');
}, 90_000);

it('keeps PsdLayerPanel below the top-right HUD at 200% canvas zoom', async () => {
  await drop(false, 420, 120);
  await selectAt(420, 120);
  // Zoom canvas in to ~200% around the PSD center via Ctrl+wheel
  await page.mouse.move(550, 270);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
  }
  await expect
    .poll(async () => Number((await page.locator('.view-controls .zoom').textContent())?.replace('%', '') ?? 0))
    .toBeGreaterThanOrEqual(180);
  await visibleInViewport(panel());
  const box = (await panel().boundingBox())!;
  const hud = (await page.locator('.view-controls').boundingBox())!;
  const editor = (await page.locator('.editor').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(60);
  expect(box.y).toBeGreaterThanOrEqual(hud.y + hud.height);
  const editorOverlap =
    Math.max(0, Math.min(box.x + box.width, editor.x + editor.width) - Math.max(box.x, editor.x)) *
    Math.max(0, Math.min(box.y + box.height, editor.y + editor.height) - Math.max(box.y, editor.y));
  expect(editorOverlap).toBe(0);
}, 45_000);
