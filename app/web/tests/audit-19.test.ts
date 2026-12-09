import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { build, normalizePath } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { PermissionRequest } from '@sakkan/shared';
import { agent, message, permission, session, thread, threadSummary, work } from '../../shared/tests/fixtures';
import type { Scene } from '../src/canvas/geometry';

const first = { ...permission, id: '01ARZ3NDEKTSV4RRFFQ69G5FA1', title: '第一張' };
const second = { ...permission, id: '01ARZ3NDEKTSV4RRFFQ69G5FA2', title: '第二張' };
const visible = { ...threadSummary, anchor_y: 96 };
const scene: Scene = {
  work,
  agents: [agent],
  sessions: [session],
  threads: [visible],
  permissions: [],
  items: [],
  layers: [],
  seq: 0,
};

type Mode = 'bubbles' | 'context' | 'picker' | 'background';
declare global {
  interface Window {
    mountAudit19(mode: Mode, scene: Scene): void;
    replacePermissions(requests: PermissionRequest[]): void;
  }
}

// Bundle the real components in memory. No dev server, port, agent, or real API is involved.
const root = fileURLToPath(new URL('..', import.meta.url));
const entry = normalizePath(fileURLToPath(new URL('../audit19-browser.tsx', import.meta.url)));
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { Bubbles } from './src/comments/Bubbles';
  import { PermissionAlert } from './src/comments/PermissionAlert';
  import { AgentMenu } from './src/comments/AgentMenu';
  import { BackgroundMenu } from './src/ui/BackgroundMenu';
  import { useSpace } from './src/api/workspace';
  import { beginDraft, useComments } from './src/comments/state';
  import './src/ui/tokens.css';
  import './src/home.css';
  import './src/comments/comments.css';
  import './src/comments/permissions.css';
  import './src/ui/background.css';
  const root = createRoot(document.querySelector('#root'));
  function Fixture({mode}) {
    const scene = useSpace(s => s.scene), view = useSpace(s => s.view);
    const size = {width: innerWidth, height: innerHeight};
    if (mode === 'background') return <BackgroundMenu id={scene.work.id} setting={scene.work.background_json} />;
    if (mode !== 'bubbles') return <div style={{position:'absolute', left:12, top:12, width:220}}>
      <AgentMenu scene={scene} context={mode === 'context'} target={{agentId:null, sessionId:null}} /></div>;
    return <><Bubbles {...{scene,view,size}} /><PermissionAlert {...{scene,view,size}} /></>;
  }
  window.mountAudit19 = (mode, scene) => {
    useSpace.setState({scene,view:{x:0,y:0,scale:1}});
    if (mode === 'context' || mode === 'picker') {
      beginDraft(scene, {x:12,y:12}, [], false);
      useComments.setState({picking:true,menu:true});
    }
    root.render(<Fixture mode={mode} />);
  };
  window.replacePermissions = permissions => useSpace.setState(s => ({scene: {...s.scene, permissions}}));
`;
let browser: Browser;
let page: Page;
let script: string;
let css: string;
beforeAll(async () => {
  const output = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
    plugins: [
      {
        name: 'audit19-fixture',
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
  if (!('output' in output)) throw Error('Expected an in-memory browser bundle');
  script = output.output.find((chunk) => chunk.type === 'chunk')!.code;
  css = String(
    output.output.filter((asset) => asset.type === 'asset').find((asset) => asset.fileName.endsWith('.css'))!.source,
  );
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
  // A full Vite build plus a Chrome launch; busy CI runners need more than 30 s for this setup.
}, 120_000);
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 640, height: 300 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15_000);
  await page.route('**/*', (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      : route.abort(),
  );
  await page.goto('http://audit.test/');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: script });
  await page.waitForFunction(() => typeof window.mountAudit19 === 'function');
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});
const mount = (mode: Mode, changes: Partial<Scene> = {}) =>
  page.evaluate(({ mode, data }) => window.mountAudit19(mode, JSON.parse(data)), {
    mode,
    data: JSON.stringify({ ...scene, ...changes }),
  });
async function evidence(name: string) {
  if (process.env.SAKKAN_AUDIT19_EVIDENCE)
    await page.screenshot({ path: join(process.env.SAKKAN_AUDIT19_EVIDENCE, `${name}.png`) });
}

it('074/07: a resolved user message without an agent reply has a completed bubble label', async () => {
  await mount('bubbles', { threads: [{ ...visible, state: 'resolved' }] });
  const bubble = page.getByRole('button', { name: 'pi：已處理、無回覆', exact: true });
  expect(await bubble.getAttribute('title')).toBe('已處理、無回覆');
  expect(await bubble.locator('.clock,.reply-dot,.spinner').count()).toBe(0);
});
it('D16: the interrupted message offers a manual retry; failure leaves the button available', async () => {
  const input = { ...message, status: 'claimed', claimed_at: message.created_at };
  await page.route('**/threads/*', (route) =>
    route.fulfill({
      json: {
        thread,
        messages: [{ message: input, selections: [], can_retry: true }],
        permissions: [],
        archived_items: [],
      },
    }),
  );
  const posts: Route[] = [];
  await page.route('**/messages/*/retry', (route) => {
    posts.push(route);
  });
  await mount('bubbles', { threads: [{ ...visible, state: 'replied' }] });
  await page.getByRole('button', { name: 'pi：已回覆', exact: true }).press('Enter');
  const row = page.locator('article').filter({ hasText: message.text });
  const button = row.getByRole('button', { name: '再送一次', exact: true });
  await row.getByText('這則沒有完成', { exact: false }).first().waitFor();
  expect(posts).toHaveLength(0);
  await button.click();
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(await button.isDisabled()).toBe(true);
  expect(posts[0].request().method()).toBe('POST');
  expect(posts[0].request().url()).toContain(`/works/${work.id}/messages/${message.id}/retry`);
  await posts[0].fulfill({ status: 503, json: { reason: '請重試' } });
  await button.click();
  await vi.waitFor(() => expect(posts).toHaveLength(2));
  await posts[1].fulfill({ json: { ...message, status: 'queued', claimed_at: null } });
  await button.waitFor({ state: 'detached' });
  expect(await row.isVisible()).toBe(true);
});

const answered = (r: PermissionRequest, choice = 'allow') => ({
  ...r,
  status: 'answered',
  choice,
  answered_at: r.created_at,
});
const captureAnswers = async () => {
  const calls: Route[] = [];
  await page.route('**/permissions/*', (route) => {
    calls.push(route);
  });
  return calls;
};

it.each(['success', 'late error'])('155: successive requests are independently answerable (%s)', async (outcome) => {
  const calls = await captureAnswers();
  await mount('bubbles', { permissions: [second, first] }); // Bubble sorts before displaying.
  const allow = page.getByRole('button', { name: '允許', exact: true });
  await allow.click();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].request().url()).toMatch(new RegExp(first.id + '$'));
  if (outcome === 'success') await calls[0].fulfill({ json: answered(first) });
  else await page.evaluate((next) => window.replacePermissions([next]), second); // SSE beats HTTP
  await page.getByRole('heading', { name: second.title }).waitFor();
  expect(await allow.isEnabled()).toBe(true);
  await allow.click();
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1].request().url()).toMatch(new RegExp(second.id + '$'));
  if (outcome === 'late error') {
    await calls[0].fulfill({ status: 503, json: { reason: '第一張已經離開' } });
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await page.locator('.permission-option').isDisabled()).toBe(true);
  }
  await calls[1].fulfill({ json: answered(second) });
  await page.getByRole('dialog', { name: '權限詢問' }).waitFor({ state: 'detached' });
});

it('161: a pending, collapsed on-screen bubble is revealed by the alert before opening the thread', async () => {
  const patch = vi.fn();
  const expanded = { ...thread, anchor_y: visible.anchor_y, hidden: false };
  await page.route('**/threads/*', (route) => {
    if (route.request().method() === 'PATCH') {
      patch(route.request().postDataJSON());
      return route.fulfill({ json: expanded });
    }
    return route.fulfill({ json: { thread: expanded, messages: [], permissions: [first], archived_items: [] } });
  });
  await mount('bubbles', { threads: [{ ...visible, hidden: true }], permissions: [first] });
  expect(await page.locator('.permission-card').count()).toBe(0);
  await page.getByRole('button', { name: '跳到等待中的權限詢問' }).click();
  await page.locator('.thread-card').waitFor();
  expect(patch).toHaveBeenCalledExactlyOnceWith({ hidden: false });
  expect(await page.locator('.permission-alert').count()).toBe(0);
  expect(await page.getByRole('button', { name: '允許', exact: true }).isEnabled()).toBe(true);
});

it('169: twenty options fit a short viewport; native Tab reaches and Enter submits the last option', async () => {
  const calls = await captureAnswers();
  const ask: PermissionRequest = {
    ...first,
    options_json: Array.from({ length: 20 }, (_, i) => ({ id: String(i), label: `選項 ${i + 1}`, role: 'choice' })),
  };
  await mount('bubbles', { permissions: [ask] });
  const options = page.locator('.permission-options');
  await page.waitForFunction(() => document.activeElement?.textContent === '選項 1');
  const rect = await page.locator('.permission-card').boundingBox();
  expect(rect!.y).toBeGreaterThanOrEqual(12);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(288);
  expect(await options.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  for (let i = 1; i < 20; i++) await page.keyboard.press('Tab');
  expect(await page.locator(':focus').textContent()).toBe('選項 20');
  expect(await options.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const optionBounds = (await options.boundingBox())!;
  const last = (await page.locator(':focus').boundingBox())!;
  expect(last.y).toBeGreaterThanOrEqual(optionBounds.y);
  expect(last.y + last.height).toBeLessThanOrEqual(optionBounds.y + optionBounds.height + 1);
  await evidence('169-last-option-focused');
  await page.keyboard.press('Enter');
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].request().postDataJSON()).toEqual({ option_id: '19' });
  await calls[0].fulfill({ json: answered(ask, '19') });
});

it.each([
  ['context', 400],
  ['picker', 320],
  ['context', 960],
] as const)('170: %s submenu at %ipx stays reachable', async (mode, width) => {
  await page.setViewportSize({ width, height: 300 });
  await mount(mode);
  await page.locator('.branch-row > button').first().hover();
  const main = (await page.locator('.agent-menu').boundingBox())!;
  const sub = (await page.locator('.agent-sub').boundingBox())!;
  expect(sub.x).toBeGreaterThanOrEqual(0);
  expect(sub.x + sub.width).toBeLessThanOrEqual(width);
  if (width < 500) {
    expect(sub.x).toBeGreaterThanOrEqual(main.x);
    expect(sub.x + sub.width).toBeLessThanOrEqual(main.x + main.width);
  } else expect(sub.x).toBeGreaterThan(main.x + main.width);
  if (mode === 'context' && width === 400) await evidence('170-narrow-submenu');
  await page.getByRole('button', { name: new RegExp(session.title) }).click();
  await page.locator('.agent-sub').waitFor({ state: 'detached' });
});

it('211: the short background panel scrolls to its bottom grid slider', async () => {
  await mount('background', {
    work: {
      ...work,
      background_json: { ...work.background_json, kind: 'image', sha: 'ab'.repeat(32), brightness: 0.45, blur: 0 },
    },
  });
  await page.getByRole('button', { name: '背景', exact: true }).click();
  const panel = page.locator('.background-menu');
  const rect = (await panel.boundingBox())!;
  expect(rect.y + rect.height).toBeLessThanOrEqual(288);
  expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const bottom = page.getByRole('slider', { name: '深淺' });
  await bottom.scrollIntoViewIfNeeded();
  expect(await panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await bottom.click({ trial: true }); // hit-test without changing a setting
  await evidence('211-short-background-panel');
});
