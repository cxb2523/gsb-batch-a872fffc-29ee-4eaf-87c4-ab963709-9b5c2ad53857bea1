import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PermissionRequest } from '@sakkan/shared';
import { permission } from '../../shared/tests/fixtures';
import { PermissionPrompt } from '../src/comments/PermissionPrompt';

const options: PermissionRequest['options_json'] = [
  { id: 'once', label: '允許一次', role: 'allow' },
  { id: 'session', label: '這個 session 都允許', role: 'always' },
  { id: 'always', label: '永遠允許（會寫進 Codex 設定）', role: 'always' },
  { id: 'deny', label: '拒絕', role: 'deny' },
];
const simple = 'Codex 想用 Sakkan 的 sakkan_info';
const cards = [
  { name: '2-options', count: 2, title: simple },
  { name: '3-options', count: 3, title: simple },
  { name: '4-options', count: 4, title: simple },
  { name: 'long-title', count: 4, title: `Codex 想用 Sakkan 的 ${'very_long_tool_name_'.repeat(5)}info` },
].map(({ name, count, title }) => ({
  name,
  request: {
    ...permission,
    id: name,
    title,
    detail: name === 'long-title' ? `工具說明：${'long_unbroken_word'.repeat(3)}` : '要使用 Sakkan 的 sakkan_info 工具',
    options_json: [...options.slice(0, count - 1), options.at(-1)!],
    default_option: 'deny',
  },
}));
const cardProps = {
  workId: 'work',
  agent: 'codex',
  agentName: 'Codex',
  sessionTitle: '草稿',
  bubble: { x: 160, y: 160, w: 38, h: 38 },
  threadOpen: false,
  size: { width: 980, height: 640 },
} satisfies Omit<ComponentProps<typeof PermissionPrompt>, 'requests'>;

it.each(cards)(
  '$name: the card constrains its width and keeps all text and options in the wrapping layout',
  ({ request }) => {
    const html = renderToStaticMarkup(<PermissionPrompt {...cardProps} requests={[request]} />);
    expect(html).toContain('width:340px');
    expect(html).toContain('class="panel glass permission-card"');
    expect(html).toContain(`<div class="permission-heading"><h2>${request.title}</h2>`);
    expect(html).toContain(`>${request.detail}</div>`);
    expect(html).toContain('class="permission-options"');
    expect([...html.matchAll(/<button\b[^>]*>([^<]*)<\/button>/g)].map(([, label]) => label)).toEqual(
      request.options_json.map((o) => o.label),
    );
    expect(html).toContain('class="permission-option deny" data-default-option="deny">拒絕</button>');
  },
);

it('lets grid content shrink, long words break, and buttons wrap at their label widths', () => {
  // Node has no layout engine. Guard the rules on the rendered elements; Chrome checks the resulting pixels below.
  const css = readFileSync(new URL('../src/comments/permissions.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.permission-card\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  expect(css).toMatch(/\.permission-card\s*\{[^}]*overflow-wrap:\s*anywhere/);
  expect(css).toMatch(/\.permission-heading h2\s*\{[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.permission-options,\s*\.permission-option\s*\{[^}]*display:\s*flex/);
  expect(css).toMatch(/\.permission-options\s*\{[^}]*flex-wrap:\s*wrap/);
  expect(css).toMatch(/\.permission-option\s*\{[^}]*min-width:\s*fit-content/);
});

describe.skipIf(process.env.SAKKAN_TEST_CHROME !== '1')('installed Chrome', () => {
  let browser: Browser, page: Page;
  beforeAll(async () => {
    const output = await build({
      root: fileURLToPath(new URL('..', import.meta.url)),
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
      build: {
        target: 'es2022',
        write: false,
        assetsInlineLimit: Infinity, // Keep the app's fonts in the in-memory stylesheet.
        rollupOptions: { input: fileURLToPath(new URL('./permission-card-browser.tsx', import.meta.url)) },
      },
    });
    if (!('output' in output)) throw Error('Expected an in-memory browser bundle');
    const script = output.output.find((item) => item.type === 'chunk');
    const style = output.output.find((item) => item.type === 'asset' && item.fileName.endsWith('.css'));
    if (!script || style?.type !== 'asset') throw Error('Missing permission card script or stylesheet');
    browser = await chromium.launch(
      process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
    );
    page = await browser.newPage({ viewport: cardProps.size, reducedMotion: 'reduce' });
    await page.route('**/*', (route) => route.abort());
    await page.setContent('<!doctype html><html lang="zh-Hant"><body><div id="root"></div></body></html>');
    await page.addStyleTag({ content: String(style.source) });
    await page.addScriptTag({ type: 'module', content: script.code });
    await page.waitForFunction(() => typeof window.showPermissionCard === 'function');
  }, 30_000);
  afterAll(async () => {
    await browser?.close();
  });

  it.each(cards)(
    '$name: the 340px card contains every line and keeps deny last',
    async ({ name, request }) => {
      await page.evaluate((props) => window.showPermissionCard(props), { ...cardProps, requests: [request] });
      const card = page.getByRole('dialog', { name: '權限詢問' });
      await card.getByRole('heading', { name: request.title, exact: true }).waitFor();
      const count = request.options_json.length;
      await page.waitForFunction(
        (count) =>
          document.querySelectorAll('.permission-option').length === count &&
          document.activeElement?.textContent === '拒絕',
        count,
      );
      expect(await card.getByRole('button').allTextContents()).toEqual(request.options_json.map((o) => o.label));
      const geometry = await card.evaluate(async (el) => {
        await document.fonts.ready;
        const heading = el.querySelector('h2')!;
        const range = document.createRange();
        range.selectNodeContents(heading);
        const bounds = heading.getBoundingClientRect();
        const lines = [...range.getClientRects()];
        return {
          width: el.getBoundingClientRect().width,
          overflow: [el, ...el.querySelectorAll<HTMLElement>('*')]
            .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
            .map((node) => node.className),
          buttonRows: new Set([...el.querySelectorAll('button')].map((button) => button.offsetTop)).size,
          titleLines: lines.length,
          titleFits: lines.every(
            (line) =>
              line.left >= bounds.left - 1 && line.right <= bounds.right + 1 && line.bottom <= bounds.bottom + 1,
          ),
        };
      });
      expect(geometry.width).toBe(340);
      expect(geometry.overflow).toEqual([]);
      expect(geometry.titleFits).toBe(true);
      if (count === 4) expect(geometry.buttonRows).toBeGreaterThan(1);
      if (count === 2) expect(geometry.buttonRows).toBe(1);
      if (name === 'long-title') expect(geometry.titleLines).toBeGreaterThan(1);
      if (process.env.SAKKAN_POLISH1_EVIDENCE) {
        await page.screenshot({ path: join(process.env.SAKKAN_POLISH1_EVIDENCE, `${name}.png`) });
        console.log(name, JSON.stringify(geometry));
      }
    },
    15_000,
  );
});
