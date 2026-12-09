import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadWebBundle } from './web-bundle';
import { rest, type AvatarTarget, type ResponseOf } from '@sakkan/shared';
import { agent, message, session, thread, threadSummary, work, workSummary } from '../../shared/tests/fixtures';
import { uid } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';

const root = fileURLToPath(new URL('..', import.meta.url));
const working = { ...threadSummary, state: 'working' as const, anchor_x: 350, anchor_y: 165 };
const replied = {
  ...threadSummary,
  id: uid(),
  session_id: uid(),
  state: 'replied' as const,
  anchor_x: 160,
  anchor_y: 290,
};
const note: Scene['items'][number] = {
  id: uid(),
  parent_id: null,
  kind: 'note',
  owner: `agent:${agent.id}`,
  x: 85,
  y: 115,
  w: 230,
  h: 60,
  rotation: 0,
  z: 'a0',
  hidden: false,
  locked: false,
  current_version_id: null,
  current_version: null,
  rev: 1,
  new_by: null,
  new_at: null,
  data_json: { text: '保留草稿的冷色調。' },
};
const scene: Scene = {
  work,
  agents: [agent],
  sessions: [
    { ...session, writer_mode: 'managed' },
    { ...session, id: replied.session_id },
  ],
  items: [note],
  threads: [working, replied],
  layers: [],
  permissions: [],
  seq: 1,
};
let server: Server, origin: string, browser: Browser, page: Page;
let settings: ResponseOf<'getSettings'>, images: Map<string, Buffer>, errors: string[], posts: number;

// Real production UI, with isolated REST fixtures and open SSE streams. No user data or installed agent is used.
beforeAll(async () => {
  const files = await loadWebBundle();
  server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    if (path.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': ready\n\n');
      return;
    }
    const file = files.get(path === '/' ? '/index.html' : path);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'Content-Type':
          path === '/'
            ? 'text/html'
            : path.endsWith('.js')
              ? 'text/javascript'
              : path.endsWith('.css')
                ? 'text/css'
                : 'application/octet-stream',
      })
      .end(file);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing test port');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
}, 120_000);

async function fixture(route: Route) {
  const req = route.request(),
    path = new URL(req.url()).pathname;
  const json = (value: unknown) => route.fulfill({ json: value });
  if (path.endsWith('/events')) return route.continue();
  if (path === '/api/folders')
    return json({ source: 'config', agent_dir: 'test-agents', works_dir: 'test-works', can_pick: false });
  if (path === '/api/folders/check') return json({ ok: true });
  if (path === '/api/settings') {
    if (req.method() === 'PATCH') settings = { ...settings, ...req.postDataJSON() };
    return json(settings);
  }
  if (path.startsWith('/api/settings/avatars/')) {
    const key = path.split('/').at(-1)!;
    if (req.method() === 'GET') {
      const image = images.get(key);
      return image ? route.fulfill({ contentType: 'image/png', body: image }) : route.fulfill({ status: 404 });
    }
    const target = rest.deleteAvatar.request.shape.params.parse({ target: key }).target;
    if (req.method() === 'DELETE') delete settings.avatars[target];
    else {
      const form = await new Response(new Uint8Array(req.postDataBuffer()!), {
        headers: { 'Content-Type': req.headers()['content-type'] },
      }).formData();
      const file = form.get('file');
      if (req.method() !== 'POST' || [...form].length !== 1 || !(file instanceof File))
        return route.fulfill({ status: 400, json: { reason: '需要一個 file 欄位' } });
      if (file.name !== 'avatar.png' || file.type !== 'image/png')
        return route.fulfill({ status: 400, json: { reason: '頭像必須是 avatar.png' } });
      const name = `${target}-${uid()}.png`;
      images.set(name, Buffer.from(await file.arrayBuffer()));
      settings.avatars[target] = name;
    }
    return json(settings);
  }
  if (path === '/api/works') return json(new URL(req.url()).search ? [] : [{ ...workSummary, has_cover: false }]);
  if (path === `/api/works/${work.id}`) return json(req.method() === 'PATCH' ? work : scene);
  if (path.endsWith('/models')) return json({ models: [] });
  if (path.endsWith('/commands')) return json({ commands: [] });
  if (path.endsWith('/installed')) return json(['pi']);
  if (/\/(health|presence|cover)$/.test(path)) return json({ ok: true });
  if (path.endsWith('/history'))
    return json([
      {
        id: note.id,
        actor: 'user',
        applied: true,
        created_at: work.created_at,
        item_ids: [note.id],
        summary: '移動了備註',
      },
    ]);
  if (path.endsWith(`/threads/${replied.id}`))
    return json({
      thread: { ...thread, id: replied.id, session_id: replied.session_id },
      permissions: [],
      archived_items: [],
      messages: [{ message: { ...message, thread_id: replied.id }, selections: [] }],
    });
  errors.push(`${req.method()} ${path}`);
  return route.fulfill({ status: 404 });
}
beforeEach(async () => {
  settings = rest.getSettings.response.parse({ new_mark: 'click' });
  images = new Map();
  errors = [];
  posts = 0;
  page = await browser.newPage({ viewport: { width: 1200, height: 760 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.startsWith('/api/settings/avatars/')) posts++;
  });
  await page.route('**/api/**', fixture);
  await page.route('**/backgrounds/garden-7.webp', (r) =>
    r.fulfill({ path: join(root, 'public/backgrounds/garden-7.webp') }),
  );
});
afterEach(async () => {
  await page?.close();
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
});

const profile = () => page.getByRole('dialog', { name: '設定' });
const row = (label: string) => profile().getByRole('group', { name: label, exact: true });
async function openProfile() {
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await profile().getByRole('button', { name: '名稱與頭像' }).click();
}
const cropDialog = () => page.getByRole('dialog', { name: /^調整頭像區域/ });
const stage = () => cropDialog().getByRole('group', { name: '裁切區域' });
const zoom = () => cropDialog().getByRole('slider', { name: '縮放' });
const cropEvidence = process.env.SAKKAN_AVATAR_CROP_EVIDENCE;
async function shot(name: string, directory: string | undefined = process.env.SAKKAN_PROFILE_EVIDENCE) {
  if (!directory) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' });
}

// Local PNGs distinguish region placement from stretching, uploading the original, or a CSS-only preview.
async function picture(kind: 'regions' | 'face' | 'stripes') {
  const base64 = await page.evaluate((kind) => {
    const c = document.createElement('canvas');
    c.width = kind === 'stripes' ? 120 : 400;
    c.height = kind === 'stripes' ? 80 : 600;
    const ctx = c.getContext('2d')!;
    if (kind === 'regions') {
      ['#ff0000', '#00ff00', '#0000ff', '#ffff00'].forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect((i % 2) * 200, Math.floor(i / 2) * 300, 200, 300);
      });
    } else if (kind === 'face') {
      // Original tall portrait for screenshot evidence: the face is in its upper third.
      const oval = (x: number, y: number, rx: number, ry: number, fill: string) => {
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
      };
      const sky = ctx.createLinearGradient(0, 0, 120, 600);
      sky.addColorStop(0, '#c1ded9');
      sky.addColorStop(1, '#6485a5');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 400, 600);
      oval(210, 586, 150, 310, '#425e70');
      oval(200, 218, 97, 111, '#50445d');
      oval(200, 213, 75, 79, '#ffe4d5');
      oval(169, 219, 9, 12, '#40384e');
      oval(228, 219, 9, 12, '#40384e');
      oval(172, 215, 3, 3, 'white');
      oval(231, 215, 3, 3, 'white');
      oval(152, 237, 11, 5, '#f4babb');
      oval(246, 237, 11, 5, '#f4babb');
      ctx.beginPath();
      ctx.arc(199, 245, 12, 0.16 * Math.PI, 0.84 * Math.PI);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#b76f79';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(117, 218);
      ctx.bezierCurveTo(110, 62, 284, 60, 288, 218);
      ctx.quadraticCurveTo(252, 198, 228, 165);
      ctx.quadraticCurveTo(197, 196, 117, 218);
      ctx.fillStyle = '#67526c';
      ctx.fill();
      oval(278, 161, 14, 8, '#e2a681');
      oval(265, 149, 8, 13, '#e2a681');
    } else {
      ctx.fillStyle = '#405672';
      ctx.fillRect(0, 0, 120, 80);
      ctx.fillStyle = '#51b395';
      ctx.fillRect(20, 0, 80, 80);
      ctx.fillStyle = 'white';
      ctx.beginPath();
      ctx.arc(78, 20, 6, 0, 2 * Math.PI);
      ctx.fill();
    }
    return c.toDataURL().split(',')[1];
  }, kind);
  return { name: kind + '.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}
async function dragStage(dx: number, dy: number) {
  const box = (await stage().boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (dx * box.width) / 240, y + (dy * box.height) / 240, { steps: 4 });
  await page.mouse.up();
}
async function changeAvatar(target: AvatarTarget, label: string) {
  const file = await picture(target === 'user' ? 'face' : 'stripes');
  const chooser = page.waitForEvent('filechooser');
  await row(label)
    .getByRole('button', { name: target === 'user' ? '選擇使用者頭像' : '換頭像' })
    .click();
  await (await chooser).setFiles(file);
  if (target === 'user') {
    await zoom().fill('1.6');
    await dragStage(0, 38);
    await shot('01-crop-dialog-live-previews', cropEvidence);
  }
  await cropDialog().getByRole('button', { name: '套用頭像' }).click();
  await row(label).getByRole('button', { name: '恢復預設' }).waitFor();
  await expect
    .poll(() =>
      row(label)
        .locator('img')
        .evaluate((el) => el.naturalWidth),
    )
    .toBe(256);
}
async function noteColor(dx: number, dy: number) {
  return page
    .locator('.konvajs-content canvas')
    .first()
    .evaluate(
      (el, p) => {
        const canvas = el as HTMLCanvasElement;
        const ratio = canvas.width / canvas.getBoundingClientRect().width;
        return [...canvas.getContext('2d')!.getImageData(Math.floor(p.x * ratio), Math.floor(p.y * ratio), 1, 1).data]
          .slice(0, 3)
          .join(',');
      },
      { x: note.x + dx, y: note.y + dy },
    );
}

it('renames the user, uploads both faces and resets them across the open thread, bubbles, history and Konva note', async () => {
  await page.goto(origin);
  const busy = page.locator('.comment-bubble.working'),
    pair = page.locator('.comment-bubble.replied'),
    card = page.locator('.thread-card');
  await busy.locator('.spinner').waitFor();
  expect(await busy.locator('.comment-avatar').allTextContents()).toEqual(['π']);
  expect(await pair.locator('.comment-avatar').allTextContents()).toEqual(['U', 'π']);
  await pair.click();
  await card.getByText('User', { exact: true }).waitFor();
  await shot('01-default-working-and-reply');
  await openProfile();
  expect(
    await profile()
      .getByRole('group')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))),
  ).toEqual(['使用者', 'Claude Code', 'pi', 'agy', 'Codex', '其他 agent']);
  const name = profile().getByRole('textbox', { name: '使用者名稱' });
  expect(await name.inputValue()).toBe('User');
  await name.fill('  ');
  await name.press('Enter');
  await profile().getByRole('alert').getByText('名稱不能空白').waitFor();
  expect(settings.user_name).toBe('User');
  await name.fill('  春禾  ');
  await name.press('Tab');
  await expect.poll(() => settings.user_name).toBe('春禾');
  await expect.poll(() => pair.locator('.av-user').textContent()).toBe('春');
  await changeAvatar('user', '使用者');
  await changeAvatar('pi', 'pi');
  await shot('02-profile-custom');
  await profile().getByRole('button', { name: '關閉設定' }).click();
  await expect.poll(() => busy.locator('.av-pi img').evaluate((el) => el.naturalWidth)).toBe(256);
  expect(await pair.locator('img').count()).toBe(2);
  await shot('02-applied-bubble-avatars', cropEvidence);
  await pair.click();
  await card.getByText('春禾', { exact: true }).waitFor();
  expect(await card.locator('header img').getAttribute('src')).toBe(`/api/settings/avatars/${settings.avatars.pi}`);
  await expect.poll(() => noteColor(19, 15)).toBe('81,179,149');
  expect(await noteColor(11, 7)).not.toBe('81,179,149'); // corner lies outside the circle
  expect(await noteColor(12, 15)).toBe('81,179,149'); // centre crop omits the blue side stripe
  await shot('03-canvas-and-thread-custom');
  await page.getByRole('button', { name: '歷史', exact: true }).click();
  await page.getByText('春禾移動了備註', { exact: true }).waitFor();
  expect(await page.locator('.history-row .av-user img').getAttribute('src')).toBe(
    `/api/settings/avatars/${settings.avatars.user}`,
  );
  await shot('04-history-custom');
  await openProfile();
  for (const label of ['使用者', 'pi']) {
    await row(label).getByRole('button', { name: '恢復預設' }).click();
    await row(label).locator('img').waitFor({ state: 'detached' });
  }
  await name.fill('User');
  await name.press('Enter');
  await profile().getByRole('button', { name: '關閉設定' }).click();
  await pair.click();
  await card.getByText('User', { exact: true }).waitFor();
  expect(await pair.locator('.comment-avatar').allTextContents()).toEqual(['U', 'π']);
  expect(await busy.locator('.av-pi').textContent()).toBe('π');
  await expect.poll(() => noteColor(19, 15)).not.toBe('81,179,149');
  await shot('05-restored');
}, 45_000);

it.each([50, 150])(
  'keeps profile controls within a small viewport at %i%% and shows fallback for missing avatar files',
  async (scale) => {
    settings.ui_scale = scale;
    settings.user_name = '雨音';
    settings.avatars = { user: 'missing-user.png', pi: 'missing-pi.png' };
    await page.setViewportSize({ width: 540, height: 520 });
    await page.goto(origin);
    await openProfile();
    await expect.poll(() => row('使用者').locator('.av-user').textContent()).toBe('雨');
    await expect.poll(() => row('pi').locator('.av-pi').textContent()).toBe('π');
    await row('其他 agent').getByRole('button', { name: '換頭像' }).scrollIntoViewIfNeeded();
    expect(
      await profile()
        .locator('.settings-content')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    const box = (await profile().boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(541);
    expect(box.y + box.height).toBeLessThanOrEqual(521);
    await shot(`06-small-${scale}`);
    await row('使用者')
      .locator('input[type="file"]')
      .setInputFiles(await picture('face'));
    await stage().waitFor();
    const cropBox = (await cropDialog().boundingBox())!;
    expect(cropBox.x).toBeGreaterThanOrEqual(0);
    expect(cropBox.y).toBeGreaterThanOrEqual(0);
    expect(cropBox.x + cropBox.width).toBeLessThanOrEqual(540);
    expect(cropBox.y + cropBox.height).toBeLessThanOrEqual(520);
    const fit = await cropDialog().evaluate((el) => {
      const body = el.querySelector('.avatar-crop-scroll')!;
      return {
        modal: el.matches(':modal'),
        horizontalOverflow: body.scrollWidth - body.clientWidth,
        verticalOverflow: body.scrollHeight - body.clientHeight,
        zoom: Number(getComputedStyle(el).zoom),
      };
    });
    expect(fit.modal).toBe(true);
    expect(fit.zoom).toBe(scale / 100);
    expect(fit.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(fit.verticalOverflow).toBeLessThanOrEqual(1);
    await zoom().scrollIntoViewIfNeeded();
    await zoom().press('End');
    expect(await zoom().inputValue()).toBe('4');
    await cropDialog().getByRole('button', { name: '重設位置' }).click();
    await stage().scrollIntoViewIfNeeded();
    await shot(`03-crop-viewport-${scale}`, cropEvidence);
    await cropDialog().getByRole('button', { name: '取消' }).click();
    await profile().waitFor();
    expect(posts).toBe(0);
  },
  25_000,
);

const red = [255, 0, 0, 255],
  green = [0, 255, 0, 255],
  blue = [0, 0, 255, 255],
  yellow = [255, 255, 0, 255];
async function openCrop() {
  await page.goto(origin);
  await openProfile();
  await row('使用者')
    .locator('[type="file"]')
    .setInputFiles(await picture('regions'));
  await stage().waitFor();
}
async function previewPixel(label: string, x: number, y: number) {
  return cropDialog()
    .getByRole('img', { name: label })
    .evaluate(
      (el, p) => {
        const canvas = el as HTMLCanvasElement;
        return [
          ...canvas
            .getContext('2d')!
            .getImageData(Math.floor(canvas.width * p.x), Math.floor(canvas.height * p.y), 1, 1).data,
        ];
      },
      { x, y },
    );
}
it('opens above Settings, discards without posting and revokes the file URL on Cancel or Escape', async () => {
  await page.addInitScript(() => {
    const create = URL.createObjectURL,
      revoke = URL.revokeObjectURL;
    const urls = new Set<string>();
    URL.createObjectURL = (file) => {
      const url = create(file);
      if (file instanceof File && file.name === 'regions.png') urls.add(url);
      document.documentElement.dataset.cropUrls = String(urls.size);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revoke(url);
      urls.delete(url);
      document.documentElement.dataset.cropUrls = String(urls.size);
    };
  });
  await openCrop();
  for (const close of ['取消', 'Escape']) {
    if (close === 'Escape')
      await row('使用者')
        .locator('[type="file"]')
        .setInputFiles(await picture('regions'));
    await stage().waitFor();
    expect(posts).toBe(0);
    expect(await page.locator('dialog:modal').count()).toBe(2);
    expect(await page.locator('html').getAttribute('data-crop-urls')).toBe('1');
    expect(
      await stage().evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
    ).toBe(true);
    if (close === 'Escape') await page.keyboard.press('Escape');
    else await cropDialog().getByRole('button', { name: '取消' }).click();
    await cropDialog().waitFor({ state: 'detached' });
    await profile().waitFor();
    await expect.poll(() => page.locator('html').getAttribute('data-crop-urls')).toBe('0');
    expect(posts).toBe(0);
    expect(settings.avatars).toEqual({});
  }
}, 25_000);

it('synchronizes the previews, then posts the exact dragged and zoomed square as a 256×256 PNG', async () => {
  await openCrop();
  // Original 400×600: initial source rectangle is (0, 50, 400, 400), above centre.
  expect(await previewPixel('設定頭像預覽', 0.3, 0.55)).toEqual(red);
  await zoom().fill('2');
  await dragStage(-60, -108); // 200×200 source square now starts at (150, 240).
  for (const label of ['設定頭像預覽', '畫布氣泡預覽']) {
    expect(await previewPixel(label, 0.5, 0.5)).toEqual(yellow);
    expect(await previewPixel(label, 0.2, 0.25)).toEqual(red);
    expect(await previewPixel(label, 0.3, 0.25)).toEqual(green);
    expect(await previewPixel(label, 0.2, 0.35)).toEqual(blue);
  }
  expect(posts).toBe(0);
  await cropDialog().getByRole('button', { name: '套用頭像' }).click();
  await cropDialog().waitFor({ state: 'detached' });
  expect(posts).toBe(1);
  const png = images.get(settings.avatars.user!)!;
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  // Decode the bytes received by the REST fixture, independently of the cropper canvas.
  const result = await page.evaluate(async (base64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + base64;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const points = [
      [128, 128],
      [62, 74],
      [66, 74],
      [62, 79],
      [66, 79],
      [0, 0],
      [255, 255],
    ];
    return {
      width: img.width,
      height: img.height,
      pixels: points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]),
    };
  }, png.toString('base64'));
  expect(result).toEqual({ width: 256, height: 256, pixels: [yellow, red, green, blue, yellow, red, yellow] });
}, 20_000);

it('pans within the image, supports wheel, buttons and slider, and resets both zoom and framing', async () => {
  await openCrop();
  const readout = cropDialog().locator('output');
  expect(await readout.textContent()).toBe('1.00×');
  // Check the location of both quadrant boundaries rather than comparing PNG encodings:
  // Chrome can change raster backends (and edge antialiasing) after repeated canvas reads.
  const framing = () =>
    Promise.all(
      [
        [0.48, 0.6],
        [0.48, 0.65],
        [0.52, 0.6],
        [0.52, 0.65],
      ].map(([x, y]) => previewPixel('設定頭像預覽', x, y)),
    );
  const original = await framing();
  expect(original).toEqual([red, blue, green, yellow]);
  await stage().hover();
  await page.mouse.wheel(0, -150);
  await expect.poll(() => zoom().inputValue()).toBe('1.35');
  await cropDialog().getByRole('button', { name: '放大' }).click();
  expect(await readout.textContent()).toBe('1.45×');
  await cropDialog().getByRole('button', { name: '縮小' }).click();
  expect(await readout.textContent()).toBe('1.35×');
  await zoom().press('End');
  expect(await readout.textContent()).toBe('4.00×');
  await dragStage(1000, 1000);
  for (const [x, y] of [
    [0, 0],
    [0.5, 0.5],
    [0.99, 0.99],
  ])
    expect(await previewPixel('設定頭像預覽', x, y)).toEqual(red);
  await zoom().press('Home'); // shrinking re-clamps, including at both image edges
  expect(await previewPixel('設定頭像預覽', 0, 0)).toEqual(red);
  expect(await previewPixel('設定頭像預覽', 0.99, 0.99)).toEqual(yellow);
  expect(await framing()).toEqual([red, red, green, green]);
  await cropDialog().getByRole('button', { name: '重設位置' }).click();
  expect(await readout.textContent()).toBe('1.00×');
  expect(await framing()).toEqual(original);
  expect(posts).toBe(0);
}, 20_000);

it('recovers in-place from a corrupt file and an upload failure; prevents duplicate submits while busy', async () => {
  await page.goto(origin);
  await openProfile();
  await row('pi')
    .locator('[type="file"]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('text file') });
  await cropDialog()
    .getByRole('alert')
    .getByText(/無法讀取/)
    .waitFor();
  await cropDialog().getByRole('button', { name: '取消' }).click();
  expect(posts).toBe(0);
  await row('pi')
    .locator('[type="file"]')
    .setInputFiles({ name: 'corrupt.png', mimeType: 'image/png', buffer: Buffer.from('not a PNG') });
  await cropDialog()
    .getByRole('alert')
    .getByText(/無法讀取/)
    .waitFor();
  expect(await cropDialog().getByRole('button', { name: '套用頭像' }).isDisabled()).toBe(true);
  expect(posts).toBe(0);
  const chooser = page.waitForEvent('filechooser');
  await cropDialog().getByRole('button', { name: '重新選圖' }).click();
  await (await chooser).setFiles(await picture('face'));
  await stage().waitFor();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/api/settings/avatars/pi',
    async (route) => {
      await gate;
      await route.fulfill({ status: 400, json: { reason: '暫時無法儲存' } });
    },
    { times: 1 },
  );
  const apply = cropDialog().getByRole('button', { name: '套用頭像' });
  await apply.click();
  try {
    await expect.poll(() => posts, { timeout: 10_000 }).toBe(1);
    expect(await cropDialog().getByRole('button', { name: '套用中…' }).isDisabled()).toBe(true);
    expect(await zoom().isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await cropDialog().isVisible()).toBe(true);
  } finally {
    release();
  }
  await cropDialog()
    .getByRole('alert')
    .getByText(/無法套用頭像/)
    .waitFor();
  expect(await apply.isEnabled()).toBe(true);
  await apply.click();
  await row('pi').getByRole('button', { name: '恢復預設' }).waitFor();
  expect(posts).toBe(2);
  expect(settings.avatars.pi).toBeTruthy();
}, 25_000);
