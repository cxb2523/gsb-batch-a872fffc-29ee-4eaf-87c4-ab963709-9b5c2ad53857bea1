import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import { expect, test, vi } from 'vitest';
import { ulid } from 'ulid';
import type { AgentAdapter } from '../../server/src/agents/adapter';

// Requires the built web bundle. Use an isolated --config, ephemeral ports and fake adapters only.
const shots = process.env.SAKKAN_SETTINGS_SHOTS;
const viewport = { width: 1200, height: 800 };
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
async function snap(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: join(shots!, name + '.png'), animations: 'disabled' });
}
async function inViewport(el: Locator) {
  await el.waitFor();
  const box = (await el.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  return box;
}
async function settings(page: Page, tab?: string) {
  await button(page, '設定').click();
  if (tab) await button(page, tab).click();
}
async function scale(page: Page, tab: string, name: string, targetValue: number) {
  await settings(page, tab);
  const input = page.getByRole('textbox', { name, exact: true });
  await input.fill(String(targetValue));
  await input.press('Enter');
  await page.waitForFunction(
    ([label, value]) =>
      document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value === String(value),
    [name, targetValue] as const,
  );
  await inViewport(page.locator('dialog'));
  await button(page, '關閉設定').click();
}
async function navigation(page: Page) {
  await page.locator('dialog').waitFor({ state: 'detached' });
  await page.locator('canvas').first().waitFor();
}
async function categories(page: Page) {
  await settings(page);
  await page.getByLabel('agent 的環境資料夾').waitFor();
  expect(await button(page, '儲存並重新啟動').count()).toBe(0);
  for (const [tab, file] of [
    ['資料夾', 'folders'],
    ['畫布', 'canvas'],
    ['介面大小', 'interface'],
    ['「新」字', 'new-mark'],
    ['快捷鍵和滑鼠', 'inputs'],
  ]) {
    await button(page, tab).click();
    await snap(page, 'settings-' + file);
  }
  await page.locator('.input-add').first().click();
  await page.keyboard.press('Escape');
  expect(await page.locator('.input-record').count()).toBe(0);
  expect(await page.locator('dialog').isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  await navigation(page);
  await settings(page);
  await page.mouse.click(5, 5);
  await navigation(page);
  await page.setViewportSize({ width: 550, height: 480 });
  await settings(page);
  expect(await page.locator('nav').evaluate((el) => getComputedStyle(el).flexDirection)).toBe('row');
  await button(page, '關閉設定').click();
  await page.setViewportSize(viewport);
}
async function popups(page: Page, percent: number) {
  await scale(page, '介面大小', '介面縮放', percent);
  const z = percent / 100;
  const x = 650,
    y = 386;
  await page.mouse.click(x, y, { button: 'right' });
  const row = page.locator('[data-branch="pi"] > button');
  await row.hover();
  const menu = await inViewport(page.locator('.context-agent-menu'));
  expect(Math.abs(menu.x - x - 6 * z)).toBeLessThan(2);
  expect(Math.abs(menu.y - y - 6 * z)).toBeLessThan(2);
  await inViewport(page.locator('.agent-sub'));
  await snap(page, `ui-${percent}-agent`);
  await button(page, '新的對話').click();
  const card = await inViewport(page.locator('.composer'));
  expect(Math.abs(card.x - x - 6 * z)).toBeLessThan(2);
  expect(Math.abs(card.y - y - 6 * z)).toBeLessThan(2);
  expect(card.width).toBeCloseTo(300 * z, 0);
  await page.locator('.composer textarea').fill('請查看這個位置。');
  await snap(page, `ui-${percent}-composer`);
  const grip = (await page.locator('.composer .panel-handle > svg').boundingBox())!;
  await page.mouse.move(grip.x + 3, grip.y + 3);
  await page.mouse.down();
  await page.mouse.move(grip.x - 77, grip.y - 57, { steps: 3 });
  await page.mouse.up();
  const moved = await inViewport(page.locator('.composer'));
  expect(Math.abs(moved.x - card.x + 80)).toBeLessThan(2);
  expect(Math.abs(moved.y - card.y + 60)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await page.mouse.click(1198, 798, { button: 'right' });
  await row.hover();
  await inViewport(page.locator('.context-agent-menu'));
  await inViewport(page.locator('.agent-sub'));
  await button(page, '新的對話').click();
  await inViewport(page.locator('.composer'));
  await page.keyboard.press('Escape');
}
async function bubbles(page: Page) {
  for (const percent of [70, 200]) {
    await scale(page, '畫布', '氣泡大小', percent);
    const bubble = page.locator('.comment-bubble').first();
    const rect = await inViewport(bubble);
    expect(rect.height).toBeCloseTo((38 * percent) / 100, 0);
    expect(rect.x).toBeCloseTo(370, 0);
    expect(rect.y + rect.height).toBeCloseTo(330, 0);
    await snap(page, `bubble-${percent}`);
    await bubble.click();
    expect((await inViewport(page.locator('.thread-card'))).width).toBeCloseTo(450, 0);
    await page.keyboard.press('Escape');
  }
}
async function paths(page: Page, dir: string, nextAgent: string) {
  await settings(page);
  const a = page.getByLabel('agent 的環境資料夾'),
    w = page.getByLabel('作品資料夾', { exact: true });
  const save = button(page, '儲存並重新啟動');
  await a.fill('relative');
  await page.getByText('請輸入完整路徑').waitFor();
  expect(await save.isDisabled()).toBe(true);
  await a.fill(nextAgent);
  await save.click();
  await page.getByText('正在重新啟動 Sakkan…').waitFor();
  expect(await page.locator('.disconnected-banner').count()).toBe(0);
  await navigation(page);
  await settings(page);
  await page.waitForFunction(
    (path) => document.querySelector<HTMLInputElement>('.folder-input input')?.value === path,
    nextAgent,
  );
  for (const kind of ['files', 'works', 'empty']) {
    const dest = join(dir, kind);
    await mkdir(dest);
    if (kind === 'files') await writeFile(join(dest, 'keep.txt'), 'keep');
    if (kind === 'works') {
      await mkdir(join(dest, 'saved'));
      await writeFile(join(dest, 'saved', 'work.db'), 'occupied');
    }
    await w.fill(dest);
    await save.click();
    await page.locator('.folder-confirm').waitFor();
    expect(await button(page, '不移動').count()).toBe(1);
    expect(await button(page, '移動作品').count()).toBe(kind === 'empty' ? 1 : 0);
    await snap(page, `confirm-${kind}`);
    if (kind !== 'empty') await button(page, '取消').click();
    else {
      await button(page, '移動作品').click();
      await page.getByText('正在移動作品…').waitFor();
      await navigation(page);
    }
  }
}

const fakeAdapter = (cwds: string[]): AgentAdapter => ({
  kind: 'pi',
  idleMs: 0,
  open: async (ctx) => {
    cwds.push(ctx.cwd);
    ctx.onSessionId(ulid());
    return {
      nativeSessionId: null,
      run: async () => ({ ok: true, text: '已查看。' }),
      applyModel: async () => {},
      close: async () => {},
      interrupt: async () => {},
    };
  },
  listModels: async () => ({ models: [] }),
  terminalOccupied: async () => false,
  terminalCommand: () => '',
});

test.skipIf(!shots)(
  'built site: five categories, scaled anchors, recording Esc, folder restart/login and fake cwd',
  async () => {
    const { startup } = await import('../../server/src/startup');
    const dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP ?? tmpdir(), 'settings-window-'));
    const agent = join(dir, 'agent'),
      second = join(dir, 'agent2'),
      config = join(dir, 'test-config.json');
    let close: (() => Promise<void>) | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const cwds: string[] = [],
      fake = fakeAdapter(cwds);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {}); // Do not persist a login URL in evidence.
    try {
      await Promise.all([mkdir(agent), mkdir(second)]);
      await writeFile(config, JSON.stringify({ agentDir: agent, worksDir: join(dir, 'source') }));
      let login = '';
      const started = await startup(['--config', config, '--open'], {
        apiPort: 0,
        htmlPort: 0,
        adapters: { pi: fake, codex: fake, agy: fake, 'claude-code': fake },
        select: async () => null,
        openBrowser: async (url) => {
          login = url;
        },
      });
      close = started.close;
      expect(started.code).toBe(0);
      browser = await chromium.launch({
        executablePath: process.env.SAKKAN_CHROME,
        headless: true,
        chromiumSandbox: true,
      });
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      const fail: string[] = [];
      page.on('pageerror', (e) => fail.push(e.message));
      page.setDefaultTimeout(15_000);
      await page.goto(login);
      await navigation(page);
      const root = new URL(page.url()).origin;
      async function rest(path: string, body?: object, method = body ? 'POST' : 'GET') {
        const res = await page.request.fetch(root + path, { method, ...(body && { data: body }) });
        expect(res.status(), path).toBe(200);
        return res.json();
      }
      const work = (await rest('/api/works'))[0],
        url = `/api/works/${work.id}`;
      const pi = await rest(url + '/agents', { kind: 'pi', name: 'pi' });
      async function comment(text: string) {
        const s = await rest(`${url}/agents/${pi.id}/sessions`, undefined, 'POST');
        await rest(url + '/messages', {
          session_id: s.id,
          client_key: ulid(),
          text,
          selections: [],
          anchor_x: 370,
          anchor_y: 330,
        });
      }
      // A second saved kind also keeps the context menu available on machines without installed CLIs.
      const other = await rest(url + '/agents', { kind: 'codex', name: 'Codex' });
      await rest(`${url}/agents/${other.id}/sessions`, undefined, 'POST');
      await comment('色彩設計');
      await page.locator('.comment-bubble.replied').waitFor();
      await categories(page);
      await popups(page, 80);
      await popups(page, 150);
      await bubbles(page);
      await paths(page, dir, second);
      const info = await rest('/api/folders');
      expect(info.agent_dir).toBe(second);
      expect(info.works_dir).toBe(join(dir, 'empty'));
      await comment('新的對話');
      await vi.waitFor(() => expect(cwds).toEqual([agent, second]));
      expect(fail).toEqual([]);
    } finally {
      await browser?.close();
      await close?.();
      log.mockRestore();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  120000,
);
