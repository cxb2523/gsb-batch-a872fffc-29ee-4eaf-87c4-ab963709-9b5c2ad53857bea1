import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { build, normalizePath } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { id } from '../../shared/tests/fixtures';

// Mount two inputs for the same work/agent. Keep the browser's real focus, React lifecycle,
// REST contract/serialization and stylesheet; only the HTTP responses are fixtures.
const fixture = `
  import { StrictMode, useRef, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { SlashMenu } from './src/comments/SlashMenu';
  function Field({ name }) {
    const [value, onChange] = useState(''), input = useRef(null), menu = useRef(null);
    return <section><textarea ref={input} aria-label={name} value={value} onChange={e => onChange(e.target.value)} />
      <SlashMenu {...{value, onChange, input}} ref={menu} context={{workId:'${id}',agentId:'${id}',agentKind:'pi'}} />
    </section>;
  }
  createRoot(document.getElementById('root')).render(<StrictMode><Field name="留言"/><Field name="回覆"/></StrictMode>);
`;
const origin = 'http://sakkan.test';
const url = `${origin}/api/works/${id}/agents/${id}/commands`;
const catalog = (names: string[]) => ({ commands: names.map((name) => ({ name, kind: 'skill', description: '' })) });
let browser: Browser, page: Page, script: string, style: string;
const button = () => page.getByRole('button', { name: '重新整理指令清單' });
const options = () => page.locator('[role=option] .slash-cmd').allTextContents();
const input = (name = '留言') => page.getByRole('textbox', { name });
const menu = () => page.getByRole('listbox');

beforeAll(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const entry = normalizePath(fileURLToPath(new URL('../slash-refresh-fixture.tsx', import.meta.url)));
  const output = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
    plugins: [
      {
        name: 'slash-refresh-fixture',
        resolveId: (id) => (id === entry ? id : null),
        load: (id) => (id === entry ? fixture : null),
      },
    ],
    build: { write: false, minify: false, target: 'es2022', rollupOptions: { input: entry } },
  });
  if (!('output' in output)) throw Error('Missing fixture bundle');
  script = output.output.find((f) => f.type === 'chunk')!.code;
  const css = output.output.find((f) => f.type === 'asset' && f.fileName.endsWith('.css'));
  if (css?.type !== 'asset') throw Error('Missing refresh stylesheet');
  style = String(css.source);
  browser = await chromium.launch(
    process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
  );
}, 120_000);
beforeEach(async () => {
  page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.route(`${origin}/`, (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto(origin);
  await page.addStyleTag({ content: style });
  await page.addScriptTag({ type: 'module', content: script });
  await input().waitFor();
});
afterEach(async () => {
  await page?.close();
});
afterAll(async () => {
  await browser?.close();
});

async function focusAndFinishPreload() {
  const received = page.waitForResponse(url);
  await input().focus();
  await (await received).finished();
  // Allow the browser to consume the response before simulating the later slash keystroke.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
}

it('opens from the warm cache on the first render, refreshes once without blurring, and keeps the list after a 503', async () => {
  const queries: string[] = [];
  const refresh = Promise.withResolvers<Route>();
  await page.route(`${url}*`, (route) => {
    queries.push(new URL(route.request().url()).search);
    if (queries.length === 2) return refresh.resolve(route);
    if (queries.length === 3) return route.fulfill({ status: 503, json: { reason: '未能更新' } });
    return route.fulfill({ json: catalog(['paint']) });
  });
  await focusAndFinishPreload();
  expect(queries).toEqual(['']);
  expect(await menu().count()).toBe(0);
  await page.evaluate(() => {
    new MutationObserver((changes) => {
      if (changes.some((change) => [...change.addedNodes].some((node) => node.textContent?.includes('讀取中…'))))
        document.body.dataset.sawLoading = 'yes';
    }).observe(document.body, { subtree: true, childList: true });
  });
  await input().press('/');
  await expect.poll(options).toEqual(['/paint']);
  expect(await page.locator('body').getAttribute('data-saw-loading')).toBeNull();
  expect(await button().getAttribute('title')).toBe('重新整理指令清單');
  await button().click();
  await button().locator('.is-spinning').waitFor();
  expect(await button().isDisabled()).toBe(true);
  expect(await input().evaluate((el) => el === document.activeElement)).toBe(true);
  // HTMLElement.click() on a disabled button must not start another forced lookup.
  await button().evaluate((el) => (el as HTMLButtonElement).click());
  expect(await options()).toEqual(['/paint']);
  await (await refresh.promise).fulfill({ json: catalog(['ink', 'paint']) });
  await expect.poll(options).toEqual(['/ink', '/paint']);
  await button().click();
  await expect.poll(() => queries.length).toBe(3);
  await expect.poll(() => button().isEnabled()).toBe(true);
  expect(await options()).toEqual(['/ink', '/paint']);
  expect(await button().locator('.is-spinning').count()).toBe(0);
  await input('回覆').fill('/');
  await expect.poll(options).toEqual(['/ink', '/paint']);
  expect(queries).toEqual(['', '?refresh=1', '?refresh=1']);
});

it('retries a failed silent preload on opening, and lets the first newly installed skill be discovered from an empty catalog', async () => {
  const queries: string[] = [];
  await page.route(`${url}*`, (route) => {
    queries.push(new URL(route.request().url()).search);
    if (queries.length === 1) return route.fulfill({ status: 503, json: { reason: '暫不可用' } });
    return route.fulfill({ json: catalog(queries.length === 2 ? [] : ['first-skill']) });
  });
  await focusAndFinishPreload();
  expect(await menu().count()).toBe(0);
  await input().fill('文字 /');
  expect(await button().count()).toBe(0);
  await input().fill('/');
  await expect.poll(() => button().isEnabled()).toBe(true);
  expect(await options()).toEqual([]);
  await button().click();
  await expect.poll(options).toEqual(['/first-skill']);
  expect(queries).toEqual(['', '', '?refresh=1']);
});
