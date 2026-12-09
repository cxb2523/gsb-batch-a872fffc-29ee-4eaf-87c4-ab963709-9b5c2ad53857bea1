import { createServer, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { build, normalizePath } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Agent, CanvasEvent, ThreadProgress } from '@sakkan/shared';
import { agent, thread, threadSummary, session, work, workSummary } from '../../shared/tests/fixtures';
import type { Scene } from '../src/canvas/geometry';

const id = work.id;
const secondId = '01ARZ3NDEKTSV4RRFFQ69G5FA2';
const visible = { ...threadSummary, state: 'working' as const, anchor_x: 180, anchor_y: 180 };
const scene: Scene = {
  work,
  agents: [agent],
  sessions: [session],
  threads: [visible],
  permissions: [],
  items: [],
  layers: [],
  seq: 10,
};
const realCommands = {
  commands: [
    { name: 'compact', description: '壓縮對話', kind: 'builtin' },
    { name: 'paint', description: '調整立繪', kind: 'skill' },
    { name: 'review', description: '檢視修改', kind: 'custom' },
  ],
};
const snapshot: ThreadProgress = {
  thread_id: id,
  agent_id: id,
  session_id: id,
  active: true,
  summary: '正在看圖',
  started_at: '2026-07-11T16:00:00.000Z',
  thinking: '較舊想法' + '…'.repeat(640) + '最近的想法',
  steps: [
    { id: 'a', status: 'done', title: '讀取畫布', detail: '4 個物件' },
    { id: 'b', status: 'error', title: '找不到圖片' },
    { id: 'c', status: 'running', title: '查看圖片' },
  ],
  text: '正在調整髮絲',
};

declare global {
  interface Window {
    canvasFirst: {
      open(id: string): Promise<void>;
      draft(): void;
      reset(): void;
      sequence(): number;
      zoom(percent: number): void;
    };
  }
}
// Real React controls, REST validation, canvas key bindings, workspace installation and native EventSource.
// Only the work/agent backend is a fixture; the SSE response stays open across individual user actions.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { openWork, useSpace } from './src/api/workspace';
  import { useDisplay } from './src/api/agentView';
  import { Bubbles } from './src/comments/Bubbles';
  import { Composer } from './src/comments/Composer';
  import { beginDraft, editDraft, resetComments, useComments } from './src/comments/state';
  import { useOutsideComments } from './src/comments/useOutsideComments';
  import { bindCanvasKeys } from './src/canvas/shortcuts';
  import { canvasEscape, canvasKeyAction } from './src/canvas/keyboardActions';
  import { Toast } from './src/ui/components';
  import './src/ui/tokens.css';
  import './src/home.css';
  import './src/ui/settings.css';
  import './src/comments/comments.css';
  document.documentElement.style.setProperty('--pi-name', '#9be0c0');
  bindCanvasKeys({escape:canvasEscape,action:canvasKeyAction});
  function Canvas() {
    const scene = useSpace(s => s.scene), view = useSpace(s => s.view);
    useOutsideComments();
    if (!scene) return null;
    const size = {width: innerWidth, height: innerHeight};
    return <><Bubbles {...{scene,view,size}} /><Composer {...{scene,view,size}} drawing={{tiles:[]}} /><Toast /></>;
  }
  createRoot(document.getElementById('root')).render(<Canvas/>);
  window.canvasFirst = {
    open: openWork, reset: resetComments, sequence: () => useSpace.getState().scene.seq,
    zoom(percent) {
      useDisplay.setState({ui_scale: percent});
      document.documentElement.style.setProperty('--ui-scale', String(percent / 100));
    },
    draft() {
      const scene = useSpace.getState().scene;
      beginDraft(scene, {x:120, y:390}, [], false);
      editDraft({target:{agentId:scene.agents[0].id,sessionId:scene.sessions[0].id}});
      useComments.setState({picking:false});
    },
  };
`;
let browser: Browser, page: Page, server: Server, origin: string;
let stream: ServerResponse | undefined;
let cursors: string[];
let kind: Agent['kind'];
let requests: string[];

beforeAll(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const entry = normalizePath(join(root, 'canvas-first-fixture.tsx'));
  const output = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
    plugins: [
      {
        name: 'canvas-first-fixture',
        resolveId: (id) => (id === entry ? id : null),
        load: (id) => (id === entry ? fixture : null),
      },
    ],
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      rollupOptions: { input: entry, output: { inlineDynamicImports: true } },
    },
  });
  if (!('output' in output)) throw Error('Missing browser bundle');
  const js = output.output.find((asset) => asset.type === 'chunk')!.code;
  const css = output.output.find((asset) => asset.type === 'asset' && asset.fileName.endsWith('.css'))!;
  if (css.type !== 'asset') throw Error('Missing stylesheet');
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname.endsWith('/events')) {
      cursors.push(url.searchParams.get('after')!);
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      res.on('close', () => {
        if (stream === res) stream = undefined;
      });
    } else if (url.pathname === '/app.js') res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
    else if (url.pathname === '/app.css') res.writeHead(200, { 'Content-Type': 'text/css' }).end(css.source);
    else if (url.pathname === '/')
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(
          '<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>',
        );
    else res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing fixture port');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
}, 120_000);

async function rest(route: Route) {
  const url = new URL(route.request().url());
  if (url.pathname.endsWith('/events')) return route.continue();
  requests.push(`${route.request().method()} ${url.pathname}`);
  let result: unknown;
  if (url.pathname.endsWith('/works')) result = url.search ? [] : [workSummary];
  else if (url.pathname.endsWith('/models')) result = { models: [] };
  else if (url.pathname.endsWith('/commands')) result = realCommands;
  else if (url.pathname.includes('/threads/')) result = { thread, messages: [], permissions: [], archived_items: [] };
  else if (url.pathname.endsWith('/health')) result = { ok: true };
  else if (url.pathname.endsWith(id) || url.pathname.endsWith(secondId)) {
    const current = url.pathname.endsWith(id) ? id : secondId;
    result = {
      ...scene,
      work: { ...work, id: current },
      threads: [{ ...visible, work_id: current }],
      agents: [{ ...agent, work_id: current, kind, name: '畫師' }],
    };
  } else return route.fulfill({ status: 404, json: { reason: '沒有此測試路徑' } });
  return route.fulfill({ json: result });
}
async function mount(agentKind: Agent['kind'] = 'pi') {
  kind = agentKind;
  await page.evaluate((id) => window.canvasFirst.open(id), id);
  await expect.poll(() => cursors).toContain('10');
}
function emit(e: CanvasEvent) {
  if (!stream) throw Error('Missing SSE subscriber');
  stream.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
}
const progress = (fields: Partial<ThreadProgress> = {}, seq = 10) =>
  emit({ type: 'thread.progress', seq, payload: { ...snapshot, ...fields } });
const draft = () => page.evaluate(() => window.canvasFirst.draft());
const bubble = () => page.locator('.comment-bubble');
const menu = () => page.getByRole('listbox');
async function evidence(filename: string) {
  if (process.env.SAKKAN_CANVAS_FIRST_EVIDENCE)
    await page.screenshot({ path: join(process.env.SAKKAN_CANVAS_FIRST_EVIDENCE, filename + '.png') });
}
beforeEach(async () => {
  cursors = [];
  requests = [];
  page = await browser.newPage({ viewport: { width: 1000, height: 720 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15_000);
  await page.route('**/api/**', rest);
  await page.goto(origin);
  await page.waitForFunction(() => !!window.canvasFirst);
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server?.listening)
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}, 30_000);

it('renders same-seq SSE on a measured bubble and card; tracks manual, completed and restarted turns', async () => {
  const start = Date.parse(snapshot.started_at);
  await page.clock.install({ time: new Date(start) });
  await page.clock.setFixedTime(new Date(start));
  await mount();
  const before = await bubble().boundingBox();
  progress();
  const pill = page.getByRole('button', { name: snapshot.summary, exact: true });
  await pill.waitFor();
  expect(await bubble().boundingBox()).toEqual(before);
  const position = await pill.boundingBox();
  expect(position!.x).toBeGreaterThanOrEqual(before!.x + before!.width);
  await evidence('bubble-progress');
  await pill.click();
  const summary = page.locator('.process-summary');
  expect(await summary.getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('.thinking-snippet').innerText()).toContain('最近的想法');
  expect(await page.locator('.thinking-snippet').innerText()).not.toContain('較舊想法');
  expect(
    await page.locator('.step-row [role=img]').evaluateAll((icons) => icons.map((el) => el.getAttribute('aria-label'))),
  ).toEqual(['完成', '失敗', '執行中']);
  expect(await page.locator('.step-row').first().innerText()).toContain('4 個物件');
  expect(await page.locator('.thread-streaming').innerText()).toContain('畫師');
  expect(await page.locator('.thread-streaming p').innerText()).toBe(snapshot.text);
  expect(await page.locator('.cursor-blink').count()).toBe(1);
  expect(await page.locator('.bubble-progress-pill,.thread-status').count()).toBe(0);
  await page.clock.setFixedTime(new Date(start + 2000));
  await page.clock.fastForward(1000);
  expect(await summary.innerText()).toContain('0:02');
  await evidence('thread-live');
  await summary.click();
  progress({ text: '新的串流文字' }, 77);
  await page.getByText('新的串流文字').waitFor();
  expect(await page.locator('.process-body').count()).toBe(0);
  // Reopening the card does not lose the manual choice or query its progress over REST.
  await bubble().click();
  await bubble().click();
  expect(await summary.getAttribute('aria-expanded')).toBe('false');
  await summary.click();
  progress({ active: false, summary: '已完成 3 個步驟' });
  await summary.getByText('已完成 3 個步驟').waitFor();
  expect(await summary.getAttribute('aria-expanded')).toBe('false');
  expect(await page.locator('.thread-streaming').count()).toBe(0);
  const elapsed = await page.locator('.elapsed').innerText();
  await page.clock.setFixedTime(new Date(start + 6000));
  await page.clock.fastForward(4000);
  expect(await page.locator('.elapsed').innerText()).toBe(elapsed);
  await summary.click();
  expect(await page.locator('.step-row').count()).toBe(3);
  await summary.click();
  progress({ started_at: '2026-07-11T16:00:06.000Z', thinking: '\n', summary: '下一輪', text: '' });
  await summary.getByText('下一輪').waitFor();
  expect(await summary.getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('.thinking-snippet').count()).toBe(0);
  expect(await page.evaluate(() => window.canvasFirst.sequence())).toBe(10);
  emit({ type: 'thread.updated', seq: 11, payload: { ...visible, state: 'replied' } });
  await expect.poll(() => page.evaluate(() => window.canvasFirst.sequence())).toBe(11);
  await bubble().click();
  expect(await page.locator('.bubble-progress-pill').count()).toBe(0);
}, 20_000);

it('reconnects from the durable cursor, accepts completed replay and clears memory on reset and work switch', async () => {
  await mount();
  progress({ summary: '稍後補送' }, 200);
  await page.locator('.bubble-progress-pill').waitFor();
  stream!.end();
  await expect.poll(() => cursors, { timeout: 15_000 }).toEqual(['10', '10']);
  await page.evaluate(() => window.canvasFirst.reset());
  await page.locator('.bubble-progress-pill').waitFor({ state: 'detached' });
  progress({ active: false, summary: '重連時已完成' }, 0);
  await bubble().click();
  await page.getByText('重連時已完成').waitFor();
  expect(await page.locator('.process-summary').getAttribute('aria-expanded')).toBe('false');
  expect(await page.locator('.elapsed').count()).toBe(0);
  await page.evaluate((id) => window.canvasFirst.open(id), secondId);
  await bubble().click();
  await page.locator('.thread-card').waitFor();
  expect(await page.locator('.process-box').count()).toBe(0);
}, 15_000);

it('shares one focus preload between both inputs; filters, navigates and picks without submitting', async () => {
  let sent = 0;
  await page.route('**/messages', (route) => {
    sent++;
    return route.fulfill({ status: 422, json: { reason: '不應送出' } });
  });
  const pending = Promise.withResolvers<Route>();
  let gets = 0;
  await page.route('**/commands?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('session_id')).toBe(session.id);
    gets++;
    pending.resolve(route);
  });
  await mount();
  await bubble().click();
  const reply = page.getByRole('textbox', { name: '回覆…' });
  await reply.focus();
  await expect.poll(() => gets).toBe(1);
  expect(await menu().count()).toBe(0);
  await reply.fill('文字 /');
  expect(await menu().count()).toBe(0);
  await reply.fill('/');
  await menu().waitFor();
  // A slow list must not turn an immediate Enter into a posted slash.
  await reply.press('Enter');
  await draft();
  const composer = page.getByRole('textbox', { name: '想跟 agent 說什麼？' });
  await composer.fill('/');
  await expect.poll(() => menu().count()).toBe(1);
  await (await pending.promise).fulfill({ json: realCommands });
  const popup = page.locator('.composer .slash-menu');
  await popup.getByRole('option').last().waitFor();
  expect(await popup.innerText()).toContain('畫師 可用指令');
  expect(await popup.locator('.slash-kind').allTextContents()).toEqual(['內建', '技能', '自訂']);
  await evidence('slash-menu');
  await composer.press('ArrowUp');
  expect(await popup.locator('[aria-selected=true] .slash-cmd').innerText()).toBe('/review');
  await composer.press('ArrowDown');
  await composer.press('ArrowDown');
  await composer.press('Enter');
  expect(await composer.inputValue()).toBe('/paint ');
  await popup.waitFor({ state: 'detached' });
  await composer.fill('/壓縮');
  expect(await popup.locator('.slash-cmd').innerText()).toBe('/compact');
  await composer.press('Tab');
  expect(await composer.inputValue()).toBe('/compact ');
  await composer.fill('/RE');
  await popup.getByRole('option').click();
  expect(await composer.inputValue()).toBe('/review ');
  expect(await composer.evaluate((el) => el === document.activeElement)).toBe(true);
  await composer.fill('/');
  await popup.waitFor();
  await composer.press('Escape');
  await popup.waitFor({ state: 'detached' });
  expect(await composer.isVisible()).toBe(true);
  // Exercise the thread input on its own after the composer is dismissed.
  await composer.press('Escape');
  await composer.waitFor({ state: 'detached' });
  if (!(await reply.count())) await bubble().click();
  await reply.fill('/c');
  await menu().waitFor();
  await reply.press('Enter');
  expect(await reply.inputValue()).toBe('/compact ');
  expect({ gets, sent }).toEqual({ gets: 1, sent: 0 });
}, 20_000);

it('leaves raw commands usable after a failed lookup and keeps the menu on screen at high UI zoom', async () => {
  let attempts = 0;
  // Hold the focus preload until / opens, then fail the shared in-flight request.
  const first = Promise.withResolvers<Route>();
  await page.route('**/commands?*', (route) =>
    ++attempts === 1 ? first.resolve(route) : route.fulfill({ json: realCommands }),
  );
  await mount();
  await page.evaluate(() => window.canvasFirst.zoom(300));
  await draft();
  const input = page.locator('.composer textarea');
  await input.fill('/');
  await menu().waitFor();
  await (await first.promise).fulfill({ status: 503, json: { reason: '暫不可用' } });
  await menu().waitFor({ state: 'detached' });
  expect(attempts).toBe(1);
  expect(await page.getByRole('status').count()).toBe(0);
  await input.fill('');
  await input.fill('/');
  await page.getByRole('option').first().waitFor();
  const box = await page.locator('.slash-menu').boundingBox();
  const vp = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
});

it.each(['pi', 'claude-code', 'codex', 'agy', 'external'] as const)(
  'shows only available session actions for %s',
  async (agentKind) => {
    await mount(agentKind);
    await bubble().click();
    await page.locator('.thread-card').waitFor();
    expect(await page.locator('.handoff').count()).toBe(['pi', 'claude-code'].includes(agentKind) ? 1 : 0);
    if (agentKind === 'external') {
      expect(await page.locator('.session-copy').count()).toBe(0);
      await page.getByRole('textbox', { name: '回覆…' }).fill('/');
      expect(await menu().count()).toBe(0);
      expect(requests.some((url) => url.endsWith('/commands'))).toBe(false);
      return;
    }
    const copy = page.locator('.session-copy');
    expect(await copy.isDisabled()).toBe(true);
    expect(await copy.getAttribute('title')).toBe('送出一則留言後才會有 Session ID');
    emit({ type: 'session.updated', seq: 11, payload: { ...session, native_session_id: 'native-abc' } });
    await expect.poll(() => copy.isEnabled()).toBe(true);
    expect(await copy.getAttribute('title')).toBe('複製對話資訊');
  },
);

it('copies sessionInfo text, toasts on success and offers manual copy if clipboard permission is denied', async () => {
  const text = 'Session ID: native-abc\n工作目錄：測試畫布';
  await page.route(`**/works/${id}/sessions/${session.id}/info`, (route) =>
    route.fulfill({ json: { text, native_session_id: 'native-abc', cwd: '測試畫布' } }),
  );
  // Keep the test isolated from the user's operating-system clipboard.
  await page.evaluate(() => {
    let contents = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (next: string) => {
          contents = next;
        },
        readText: async () => contents,
      },
    });
  });
  await mount('codex');
  await bubble().click();
  emit({ type: 'session.updated', seq: 11, payload: { ...session, native_session_id: 'native-abc' } });
  const copy = page.getByRole('button', { name: '複製對話資訊' });
  await copy.click();
  await page.getByText('已複製對話資訊，貼給終端或桌面 App 就能找這段 session').waitFor();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException('denied', 'NotAllowedError');
    };
  });
  await copy.click();
  expect(await page.locator('.command-toast code').innerText()).toBe(text);
  await evidence('copy-fallback');
});
