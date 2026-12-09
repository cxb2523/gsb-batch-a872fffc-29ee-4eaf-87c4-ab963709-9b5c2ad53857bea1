import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadWebBundle } from './web-bundle';
import type {
  Agent,
  BuiltinAgentKind,
  CanvasEvent,
  HandoffOptions,
  ThreadHandoff,
  TransferSessionBody,
  TransferSessionResult,
} from '@sakkan/shared';
import {
  agent,
  id,
  message,
  now,
  session,
  thread,
  threadSummary,
  work,
  workSummary,
} from '../../shared/tests/fixtures';
import { illustration, uid } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';

const root = fileURLToPath(new URL('..', import.meta.url));
const picture = decodeURIComponent(illustration(2).split(',')[1]);
const canvas = { ...work, title: '日落光色研究' };
const goal = '請調整夕陽的輪廓光，保留遠山的冷色。';
const sourceSession = { ...session, title: '夕陽的輪廓光' };
const original = { ...thread, anchor_x: 155, anchor_y: 232 };
const claude: Agent = { ...agent, kind: 'claude-code', name: 'Claude Code', id: uid() };
const external: Agent = { ...agent, kind: 'external', name: '色彩助手', external_connected_at: now, id: uid() };
const model = { id: 'p/studio', name: 'Studio', efforts: ['low', 'high'] };
const repliedAt = '2026-05-20T04:16:00.000Z';
const all: HandoffOptions = { include_messages: true, include_assets: true, include_notes: true };
const assetTitle = '日落｜逆光構圖';
const sha = 'ba'.repeat(32);
const tile: Scene['items'][number] = {
  id: uid(),
  parent_id: null,
  kind: 'image',
  x: 48,
  y: 105,
  w: 360,
  h: 252,
  z: 'a0',
  rotation: 0,
  current_version_id: uid(),
  current_version: {
    blob_sha: sha,
    poster_sha: null,
    media_json: null,
    mime: 'image/png',
    num: 2,
    width: 640,
    height: 450,
    created_by: 'user',
  },
  hidden: false,
  locked: false,
  owner: 'user',
  new_by: null,
  new_at: null,
  rev: 1,
  data_json: { name: assetTitle },
};
function summary(o: HandoffOptions) {
  return [
    '# 交接摘要',
    '作品：日落光色研究\n原對話：夕陽的輪廓光',
    `## 原始目標\n${goal}`,
    o.include_messages && '## 尚未完成的指點\n- 微調前景和天空之間的亮度。',
    o.include_assets && `## 相關畫布素材\n- ${assetTitle}（image，v2）`,
    o.include_notes && '## 畫布備註\n- 遠山要保留冷色。',
  ]
    .filter(Boolean)
    .join('\n\n');
}
let browser: Browser, page: Page, server: Server, origin: string;
let stream: ServerResponse | undefined;
let source: Agent, installed: BuiltinAgentKind[], scale: number, hidden: boolean;
let seq: number, previews: HandoffOptions[], sends: TransferSessionBody[], unexpected: string[], reveals: number;
let result: TransferSessionResult | undefined, handoff: ThreadHandoff | null;

// Serve the shared production web app bundle in memory. Only REST data and SSE events are fixtures.
beforeAll(async () => {
  const files = await loadWebBundle();
  server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': connected\n\n');
      if (url.pathname.includes('/works/')) stream = res;
      res.on('close', () => {
        if (stream === res) stream = undefined;
      });
      return;
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = files.get(path);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    const mime = path.endsWith('.js')
      ? 'text/javascript'
      : path.endsWith('.css')
        ? 'text/css'
        : path.endsWith('.html')
          ? 'text/html'
          : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime }).end(file);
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

const originalSummary = () => ({
  ...threadSummary,
  ...original,
  hidden,
  agent_id: source.id,
  state: 'replied' as const,
  last_message: { role: 'agent' as const, text: '已整理第二版素材，前景還要調整亮度。', created_at: repliedAt },
});
const originalAgent = () => ({
  from_thread_id: original.id,
  from_session_id: session.id,
  from_agent_id: source.id,
  from_agent_kind: source.kind,
  from_agent_name: source.name,
  from_title: sourceSession.title,
});
const scene = (): Scene => ({
  work: canvas,
  items: [tile],
  layers: [],
  permissions: [],
  agents: [source, claude, external, { ...external, id: uid(), external_connected_at: null, name: '尚未連線' }],
  sessions: [{ ...sourceSession, agent_id: source.id }],
  threads: [originalSummary()],
  seq,
});
function emit(e: CanvasEvent) {
  if (!stream) throw Error('Missing work SSE connection');
  stream.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
}
function transfer(body: TransferSessionBody) {
  const to = [claude, external, source].find((a) => a.id === body.target_agent_id) ?? {
    ...agent,
    kind: body.target_agent_kind!,
    id: uid(),
    name: 'Codex',
  };
  const s = {
    ...session,
    agent_id: to.id,
    id: uid(),
    model: body.model ?? null,
    effort: body.effort ?? null,
    title: `接手：${sourceSession.title}`,
  };
  const t = {
    ...original,
    id: uid(),
    session_id: s.id,
    anchor_x: original.anchor_x + 44,
    anchor_y: original.anchor_y + 44,
  };
  const m = { ...message, id: uid(), thread_id: t.id, text: body.note || '請先讀交班單再繼續。' };
  handoff = { ...originalAgent(), summary: body.summary, created_at: now };
  result = { agent: to, session: s, thread: t, message: m };
  emit({ type: 'agent.updated', seq: ++seq, payload: to });
  emit({ type: 'session.updated', seq: ++seq, payload: s });
  emit({
    type: 'thread.updated',
    seq: ++seq,
    payload: { ...threadSummary, ...t, agent_id: to.id, last_message: { role: m.role, text: m.text, created_at: now } },
  });
  return result;
}
async function rest(route: Route) {
  const req = route.request();
  const { pathname: path, search } = new URL(req.url());
  const json = (data: unknown) => route.fulfill({ json: data });
  if (path.endsWith('/events')) return route.continue();
  if (path === '/api/works') return json(search ? [] : [{ ...workSummary, title: canvas.title, has_cover: false }]);
  if (path === '/api/folders')
    return json({ source: 'config', agent_dir: 'local-agents', works_dir: 'local-works', can_pick: false });
  if (path === '/api/settings') return json({ new_mark: 'click', ui_scale: scale, user_name: 'User', avatars: {} });
  if (path === `/api/works/${id}`) return json(req.method() === 'PATCH' ? canvas : scene());
  if (path.endsWith('/installed')) return json(installed);
  if (path.endsWith('/models')) return json({ models: [model] });
  if (path.endsWith('/commands')) return json({ commands: [] });
  if (/\/(health|presence|cover)$/.test(path)) return json({ ok: true });
  if (path.includes('/thumbs/') || path.includes('/blobs/'))
    return route.fulfill({ contentType: 'image/svg+xml', body: picture });
  if (path === `/api/works/${id}/sessions/${session.id}/handoff-summary`) {
    const options = req.postDataJSON() as HandoffOptions;
    previews.push(options);
    return json({
      summary: summary(options),
      source_agent_name: source.name,
      source_agent_kind: source.kind,
      source_agent_id: source.id,
      source_session_id: session.id,
      source_thread_id: original.id,
      source_title: sourceSession.title,
      stats: { messages: 2, pending: 1, assets: 1, notes: 1 },
    });
  }
  if (path === `/api/works/${id}/sessions/${session.id}/transfer`) {
    const body = req.postDataJSON() as TransferSessionBody;
    sends.push(body);
    return json(transfer(body));
  }
  if (path === `/api/works/${id}/threads/${original.id}`) {
    if (req.method() === 'PATCH' && req.postDataJSON().hidden === false) {
      hidden = false;
      reveals++;
      return json({ ...original, hidden });
    }
    return json({
      thread: { ...original, hidden },
      archived_items: [],
      permissions: [],
      handoff: null,
      messages: [
        { message: { ...message, text: goal }, selections: [] },
        {
          message: {
            ...message,
            id: uid(),
            role: 'agent',
            status: null,
            text: originalSummary().last_message.text,
            created_at: repliedAt,
          },
          selections: [],
        },
      ],
    });
  }
  if (result && path === `/api/works/${id}/threads/${result.thread.id}`)
    return json({
      thread: result.thread,
      messages: [{ message: result.message, selections: [] }],
      archived_items: [],
      permissions: [],
      handoff,
    });
  unexpected.push(`${req.method()} ${path}`);
  return route.fulfill({ status: 404, json: { reason: '未定義的測試路徑' } });
}
beforeEach(async () => {
  source = agent;
  installed = ['pi', 'claude-code', 'codex'];
  scale = 100;
  hidden = false;
  seq = 1;
  reveals = 0;
  previews = [];
  sends = [];
  unexpected = [];
  result = undefined;
  handoff = null;
  // 1920x1080 display at Windows 150% scaling, independently from Sakkan's UI scale.
  page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1.5,
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(15_000);
  await page.route('**/api/**', rest);
  await page.route('**/backgrounds/garden-7.webp', (route) =>
    route.fulfill({ path: join(root, 'public/backgrounds/garden-7.webp') }),
  );
  page.on('pageerror', (e) => unexpected.push(e.message));
  // Never touch the user's OS clipboard.
  await page.addInitScript(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (s: string) => {
          text = s;
        },
        readText: async () => text,
      },
    });
  });
});
afterEach(async () => {
  await page?.close();
  expect(unexpected).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
});
const entry = () => page.getByRole('button', { name: '換 Agent 接手', exact: true });
const dialog = () => page.getByRole('dialog', { name: '換 Agent 接手' });
const sheet = () => dialog().getByRole('textbox', { name: '交班單全文' });
const card = () => page.locator('.thread-card');
const submit = () => dialog().getByRole('button', { name: /並開始$/ });
async function openCard() {
  await page.goto(origin);
  await page.locator(`[data-thread="${original.id}"]`).click();
  await expect.poll(() => entry().isEnabled()).toBe(true);
  await expect.poll(() => !!stream).toBe(true);
}
async function openDialog() {
  await entry().click();
  await expect.poll(() => sheet().inputValue()).toBe(summary(all));
  await expect.poll(() => submit().isEnabled()).toBe(true);
}
async function evidence(name: string) {
  if (process.env.SAKKAN_HANDOFF_EVIDENCE) {
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await page.screenshot({ path: join(process.env.SAKKAN_HANDOFF_EVIDENCE, name + '.png') });
  }
}

it('opens from the canvas, regenerates chosen sections, protects manual edits and copies the exact text', async () => {
  await openCard();
  await evidence('01-thread-entry');
  await openDialog();
  expect(await dialog().evaluate((el) => el.parentElement === document.body && el.matches(':modal'))).toBe(true);
  const radios = dialog().getByRole('radio');
  expect(await radios.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))).toEqual([
    'claude-code',
    'codex',
    'pi',
    external.id,
  ]);
  expect(await radios.first().isChecked()).toBe(true);
  expect(await dialog().getByRole('radio', { name: 'pi 新開乾淨對話' }).count()).toBe(1);
  expect(await dialog().getByRole('radio', { name: '色彩助手 外部 agent' }).count()).toBe(1);
  expect(await dialog().getByRole('checkbox', { checked: true }).count()).toBe(3);
  await evidence('02-transfer-dialog');
  await dialog().getByRole('radio', { name: /Codex/ }).check();
  await dialog()
    .getByText(/使用預設（送出時自動套用）/)
    .waitFor();
  await dialog()
    .getByRole('radio', { name: /色彩助手/ })
    .check();
  expect(await dialog().getByRole('combobox').count()).toBe(0);
  const options = { ...all };
  for (const [key, label] of [
    ['include_assets', '相關畫布素材'],
    ['include_messages', '對話重點與未完成'],
    ['include_notes', '畫布備註'],
  ] as const) {
    await dialog().getByRole('checkbox', { name: label }).uncheck();
    options[key] = false;
    await expect.poll(() => sheet().inputValue()).toBe(summary(options));
    expect(previews.at(-1)).toEqual(options);
  }
  const edit = '  先看遠山的藍調，保留這行縮排。\n\n';
  await sheet().fill(edit);
  page.once('dialog', (d) => d.dismiss());
  await dialog().getByText('畫布備註', { exact: true }).click();
  expect(await sheet().inputValue()).toBe(edit);
  expect(previews).toHaveLength(4);
  const copy = dialog().getByRole('button', { name: '只複製交班單' });
  await copy.click();
  await dialog().getByText('已複製交班單', { exact: true }).waitFor();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(edit);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException('Denied', 'NotAllowedError');
    };
  });
  await copy.click();
  await dialog()
    .getByText(/複製已選取的交班單/)
    .waitFor();
  expect(await sheet().evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(
    edit,
  );
  expect(await page.locator('.command-toast code').textContent()).toBe(edit);
  page.once('dialog', (d) => d.accept());
  await dialog().getByRole('checkbox', { name: '畫布備註' }).check();
  await expect.poll(() => sheet().inputValue()).toBe(summary({ ...options, include_notes: true }));
  await sheet().press('Escape');
  await dialog().waitFor({ state: 'detached' });
  await entry().waitFor();
  await openDialog();
  await page.mouse.click(2, 2);
  await dialog().waitFor({ state: 'detached' });
  expect(await entry().isVisible()).toBe(true);
  expect(sends).toHaveLength(0);
}, 30_000);

it('retries a cross-agent transfer with the same key, opens the new card and reveals a collapsed source', async () => {
  await openCard();
  await openDialog();
  await dialog().getByRole('combobox', { name: '模型', exact: true }).selectOption(model.id);
  await dialog().getByRole('combobox', { name: '思考強度' }).selectOption('high');
  const edited = `## 接下來\n保留遠山的藍調，優先調整天空。\n\n${summary(all)}\n`;
  const note = '請先檢查輪廓光的亮度。';
  await sheet().fill(edited);
  const instruction = dialog().getByRole('textbox', { name: '給新 Agent 的第一句交代' });
  await instruction.fill(note);
  let first: TransferSessionBody | undefined;
  await page.route(
    '**/transfer',
    (route) => {
      first = route.request().postDataJSON();
      return route.fulfill({ status: 409, json: { reason: '暫時無法交接' } });
    },
    { times: 1 },
  );
  await submit().click();
  await dialog().getByRole('alert').getByText('暫時無法交接').waitFor();
  await dialog().getByRole('button', { name: '關閉交接視窗' }).click();
  await openDialog();
  await dialog().getByRole('combobox', { name: '模型', exact: true }).selectOption(model.id);
  await dialog().getByRole('combobox', { name: '思考強度' }).selectOption('high');
  await sheet().fill(edited);
  await instruction.fill(note);
  await instruction.press('Control+Enter');
  await dialog().waitFor({ state: 'detached' });
  await card().getByText('接手自 pi', { exact: true }).waitFor();
  expect(sends).toEqual([
    {
      target_agent_id: claude.id,
      model: model.id,
      effort: 'high',
      summary: edited,
      note,
      client_key: expect.stringMatching(/^[A-Z0-9]{26}$/),
    },
  ]);
  expect(sends[0]).toEqual(first);
  await page.getByText('已交接給 Claude Code', { exact: true }).waitFor();
  await card().getByText(note).waitFor();
  expect(await card().locator('.thread-messages > :first-child').getAttribute('aria-label')).toBe('交接摘要');
  const expand = card().getByRole('button', { name: '展開交班單' });
  expect(await expand.getAttribute('aria-expanded')).toBe('false');
  await evidence('03-transferred-card');
  await expand.click();
  const full = card().locator('pre[aria-label="交班單全文"]');
  expect(await full.textContent()).toBe(edited);
  expect(await full.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await evidence('04-expanded-handoff');
  await card().getByRole('button', { name: '收起交班單' }).click();
  expect(await full.isVisible()).toBe(false);
  hidden = true;
  emit({ type: 'thread.updated', seq: ++seq, payload: originalSummary() });
  await page.locator(`[data-thread="${original.id}"]`).waitFor({ state: 'detached' });
  await card().getByRole('button', { name: '看原對話' }).click();
  await card().getByText(goal, { exact: true }).waitFor();
  expect(reveals).toBe(1);
  expect(await card().getByText('接手自 pi').count()).toBe(0);
}, 30_000);

it.each([50, 150])(
  'keeps the footer and all controls reachable at %i%% scale on a small canvas',
  async (percent) => {
    scale = percent;
    installed = ['pi'];
    await page.setViewportSize({ width: 480, height: 456 });
    await openCard();
    await openDialog();
    const selected = dialog().getByRole('radio', { name: 'pi 新開乾淨對話' });
    expect(await selected.isChecked()).toBe(true);
    const rect = await page.locator('.transfer-dialog').boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(481);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(457);
    expect(await page.locator('.transfer-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // At high zoom Chrome once scrolled the panel itself when focusing the note, clipping the header and footer.
    const heading = page.locator('.transfer-heading'),
      footer = page.locator('.transfer-footer');
    const headerBefore = await heading.boundingBox(),
      footerBefore = await footer.boundingBox();
    const note = dialog().getByRole('textbox', { name: '給新 Agent 的第一句交代' });
    await note.fill('先看交班單');
    await note.scrollIntoViewIfNeeded();
    await submit().click({ trial: true });
    expect(await heading.boundingBox()).toEqual(headerBefore);
    expect(await footer.boundingBox()).toEqual(footerBefore);
    const noteBox = await note.boundingBox();
    expect(noteBox!.y).toBeGreaterThanOrEqual(headerBefore!.y + headerBefore!.height - 1);
    expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(footerBefore!.y + 1);
    if (percent === 150) await evidence('05-small-150');
    await submit().click();
    await card().getByText('接手自 pi', { exact: true }).waitFor();
    expect(sends[0].target_agent_id).toBe(source.id);
    expect(result!.session.id).not.toBe(sourceSession.id);
  },
  20_000,
);

it('transfers to an installed built-in without an agent record and ignores a superseded preview', async () => {
  await openCard();
  await openDialog();
  const delayed = Promise.withResolvers<Route>();
  await page.route('**/handoff-summary', (r) => delayed.resolve(r), { times: 1 });
  await dialog().getByRole('checkbox', { name: '相關畫布素材' }).uncheck();
  const first = await delayed.promise;
  expect(await submit().isDisabled()).toBe(true);
  await dialog().getByRole('checkbox', { name: '畫布備註' }).uncheck();
  const expected = summary({ ...all, include_assets: false, include_notes: false });
  await expect.poll(() => sheet().inputValue()).toBe(expected);
  await rest(first);
  await dialog().getByRole('radio', { name: /Codex/ }).check();
  await submit().click();
  await card().getByText('接手自 pi', { exact: true }).waitFor();
  expect(sends).toEqual([
    {
      target_agent_kind: 'codex',
      model: null,
      effort: null,
      note: '',
      summary: expected,
      client_key: expect.any(String),
    },
  ]);
}, 20_000);

it('also transfers from a connected external agent; terminal and copy-session actions stay hidden', async () => {
  source = { ...agent, kind: 'external', name: '構圖助手', external_connected_at: now };
  await openCard();
  expect(await card().locator('.handoff,.session-copy').count()).toBe(0);
  await openDialog();
  await dialog().getByRole('radio', { name: '色彩助手 外部 agent' }).check();
  await dialog().getByRole('textbox', { name: '給新 Agent 的第一句交代' }).press('Meta+Enter');
  await card().getByText('接手自 構圖助手').waitFor();
  expect(sends[0]).toEqual({
    target_agent_id: external.id,
    note: '',
    summary: summary(all),
    client_key: expect.any(String),
  });
  expect(await card().locator('.handoff,.session-copy').count()).toBe(0);
}, 20_000);
