import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build, normalizePath } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { KNOWN_ACTION_IDS, type PermissionInput, type PermissionRequest } from '@sakkan/shared';
import {
  agent,
  id,
  message,
  permission,
  selection,
  session,
  thread,
  threadSummary,
  work,
} from '../../shared/tests/fixtures';
import { send } from '../src/api/client';
import { commentDispatch, commentSnapshot, seedComments } from '../src/api/mockComments';
import { actionIds, actionName, actions } from '../src/input/actions';
import { resolveBindings } from '../src/input/store';
import { inputName } from '../src/input/trace';
import { InputPanel } from '../src/ui/InputMenu';
import { propose } from '../src/ui/inputEdits';
import { ThreadCard } from '../src/comments/Thread';
import { useThread } from '../src/comments/useThread';
import { PermissionResult } from '../src/comments/PermissionResult';

vi.mock('../src/comments/useThread', () => ({ useThread: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const bubble = { x: 40, y: 50, w: 38, h: 38 };
const size = { width: 1280, height: 900 };
const ask: PermissionRequest = {
  ...permission,
  kind: 'input',
  title: 'Codex 需要你輸入內容',
  detail: '確認資料',
  options_json: [
    { id: 'cancel', label: '取消', role: 'deny' },
    { id: 'submit', label: '送出', role: 'allow' },
  ],
  default_option: 'cancel',
};

it('166: same-millisecond messages keep their original order and match the numbered canvas marks', () => {
  const messages = ['01ARZ3NDEKTSV4RRFFQ69G5FAZ', '01ARZ3NDEKTSV4RRFFQ69G5FAX'].map((id, index) => ({
    message: { ...message, id, text: `留言${index + 1}` },
    selections: [
      {
        ...selection,
        id,
        message_id: id,
        item_title: `圖${index + 1}`,
        world_rect_json: { x: 10 + index, y: 0, w: 4, h: 4 },
      },
    ],
  }));
  vi.mocked(useThread).mockReturnValue({ messages, thread, permissions: [], archived_items: [] });
  const scene = {
    work,
    sessions: [session],
    agents: [agent],
    threads: [threadSummary],
    items: [],
    layers: [],
    permissions: [],
    seq: 0,
  };
  const html = renderToStaticMarkup(
    <ThreadCard t={threadSummary} {...{ agent, scene, size, bubble }} view={{ x: 0, y: 0, scale: 1 }} />,
  );
  expect(html.match(/<article>.*?<\/article>/g)?.map((row) => row.replace(/<[^>]+>/g, ''))).toEqual([
    'User留言1#1 圖1 v1 的區域',
    'User留言2#2 圖2 v1 的區域',
  ]);
  expect(html).toMatch(/left:10px;[^\"]*\"><b>#1<\/b>/);
  expect(html).toMatch(/left:11px;[^\"]*\"><b>#2<\/b>/);
});

it.each([
  'downloadItem',
  'getCover',
  'getBlob',
  'getThumb',
  'avatarFile',
  'exportPsdPng',
  'exportCanvasStack',
  'psdAsset',
] as const)('189: reads %s as raw bytes', async (endpoint) => {
  const bytes = Uint8Array.of(0, 255, 128, 42);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(bytes)));
  const response = await send(endpoint, '/fixture', {});
  expect(response).toBeInstanceOf(Uint8Array);
  expect(response).toEqual(bytes);
});

it('matches the shared action registry exactly', () => {
  expect(actionIds).toEqual(KNOWN_ACTION_IDS);
});
it.each([
  ['mac', 'MacIntel', '⌘'],
  ['other', 'Win32', 'Ctrl'],
] as const)('212: uses the %s modifier in the menu, conflict message and trace', (platform, os, modifier) => {
  vi.stubGlobal('navigator', { platform: os });
  const name = `拖的時候按住 ${modifier} 暫時不吸附`;
  const bindings = resolveBindings(undefined, platform);
  const binding = bindings.pauseSnap[0];
  expect(actionName('pauseSnap', platform)).toBe(name);
  expect(actions.pauseSnap.name).toBe('拖的時候按住 Ctrl 暫時不吸附');
  expect(renderToStaticMarkup(<InputPanel area={{ current: null }} close={vi.fn()} />)).toContain(name);
  expect(propose('area', binding, bindings, platform)).toEqual({ hint: expect.stringContaining(name) });
  expect(inputName({ id: 'pauseSnap', binding })).toBe(`${modifier}＋左鍵拖 ${name}`);
});

it('renders the input result and its tooltip without the entered value', () => {
  for (const [type, choice, prefix] of [
    ['password', 'submit', '你輸入了密碼'],
    ['text', 'submit', '你輸入了內容'],
    ['integer', 'cancel', '你取消了'],
  ] as const) {
    const request = {
      ...ask,
      status: 'answered' as const,
      choice,
      input_json: { type, default_value: 'private-fixture' },
    };
    const html = renderToStaticMarkup(<PermissionResult request={request} />);
    expect(html).toContain(`title="${prefix}：確認資料"`);
    expect(html).toContain(`>${prefix}：確認資料</span>`);
    expect(html).not.toContain('private-fixture');
  }
});
it('keeps the submitted value out of mock results, snapshots and events', async () => {
  seedComments(id, 'asking');
  const lookup = () => undefined;
  const request = commentSnapshot(id, lookup).permissions[0];
  Object.assign(request, { kind: 'input', input_json: { type: 'password' }, options_json: ask.options_json });
  const emit = vi.fn();
  const result = await commentDispatch(
    'answerPermission',
    {
      params: { id, request_id: request.id },
      body: { option_id: 'submit', value: 'private-fixture' },
    },
    id,
    emit,
    vi.fn(),
    vi.fn(),
    lookup,
  );
  expect(result).toMatchObject({ status: 'answered', choice: 'submit' });
  expect(JSON.stringify([result, commentSnapshot(id, lookup), emit.mock.calls])).not.toContain('private-fixture');
});

describe('input permission card in Chrome', () => {
  let browser: Browser, page: Page, script: string, css: string;
  let answers: unknown[];
  beforeAll(async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const entry = normalizePath(join(root, 'permission-input-browser.ts'));
    const buildResult = await build({
      root,
      configFile: false,
      publicDir: false,
      logLevel: 'error',
      plugins: [
        {
          name: 'permission-input-test',
          resolveId: (id) => (id === entry ? id : null),
          load: (id) =>
            id === entry
              ? `import './tests/permission-card-browser';
          import { useDisplay } from './src/api/agentView';
          window.setPermissionScale = ui_scale => useDisplay.setState({ui_scale});`
              : null,
        },
      ],
      define: { 'import.meta.env.VITE_CANVAS_MOCK': 'undefined' },
      esbuild: { jsx: 'automatic' },
      build: {
        target: 'es2022',
        minify: false,
        write: false,
        assetsInlineLimit: Infinity,
        rollupOptions: { input: entry },
      },
    });
    if (!('output' in buildResult)) throw Error('Missing browser bundle');
    script = buildResult.output.find((file) => file.type === 'chunk')!.code;
    const style = buildResult.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'));
    if (style?.type !== 'asset') throw Error('Missing permission card styles');
    css = String(style.source);
    browser = await chromium.launch(
      process.env.SAKKAN_CHROME ? { executablePath: process.env.SAKKAN_CHROME } : { channel: 'chrome' },
    );
  }, 120_000);
  beforeEach(async () => {
    answers = [];
    page = await browser.newPage({ viewport: size, reducedMotion: 'reduce' });
    await page.route('**/*', (route) => {
      if (route.request().isNavigationRequest())
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html lang="zh-Hant"><body><div id="root"></div></body></html>',
        });
      if (route.request().url().endsWith(`/permissions/${id}`)) {
        const body = route.request().postDataJSON();
        answers.push(body);
        return route.fulfill({
          json: { ...ask, status: 'answered', choice: body.option_id, answered_at: ask.created_at },
        });
      }
      return route.abort();
    });
    await page.goto('http://permission.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ type: 'module', content: script });
    await page.waitForFunction(() => typeof window.showPermissionCard === 'function');
  });
  afterEach(async () => {
    await page?.close();
  });
  afterAll(async () => {
    await browser?.close();
  });
  async function mount(input: PermissionInput, scale = 100) {
    await page.evaluate(
      ({ props, scale }) => {
        window.setPermissionScale(scale);
        window.showPermissionCard(props);
      },
      {
        props: {
          workId: id,
          agent: 'codex' as const,
          agentName: 'Codex',
          sessionTitle: '色稿',
          size,
          bubble,
          threadOpen: false,
          requests: [{ ...ask, input_json: input }],
        },
        scale,
      },
    );
    const field = page.getByLabel(ask.title, { exact: true });
    await page.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
    return field;
  }
  it('validates text length, accepts spaces, and isolates IME, Escape and shortcuts', async () => {
    const field = await mount({
      type: 'text',
      default_value: '色稿',
      placeholder: '請輸入名稱',
      required: true,
      min_length: 2,
      max_length: 4,
    });
    expect(await field.inputValue()).toBe('色稿');
    expect(await field.getAttribute('placeholder')).toBe('請輸入名稱');
    await page.evaluate(() => {
      window.addEventListener('keydown', () => (document.body.dataset.bubbled = 'true'));
    });
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await field.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
    await field.press('Escape');
    await field.press('Control+d');
    expect(await page.evaluate(() => document.body.dataset.bubbled)).toBeUndefined();
    for (const [value, error] of [
      ['', '請輸入內容'],
      ['字', '請至少輸入 2 個字'],
      ['一二三四五', '最多可輸入 4 個字'],
    ]) {
      await field.fill(value);
      await field.press('Enter');
      expect(await page.getByRole('alert').textContent()).toBe(error);
    }
    expect(answers).toEqual([]);
    await field.fill('  ');
    await field.press('Enter');
    await vi.waitFor(() => expect(answers).toEqual([{ option_id: 'submit', value: '  ' }]));
  });
  it('allows an empty optional value', async () => {
    const field = await mount({ type: 'text' });
    await field.press('Enter');
    await vi.waitFor(() => expect(answers).toEqual([{ option_id: 'submit', value: '' }]));
  });
  it.each([50, 100, 400])(
    'masks and reveals the password, and keeps controls inside the card at %i%%',
    async (scale) => {
      const field = await mount({ type: 'password', placeholder: '輸入密碼', min_length: 6 }, scale);
      expect(await field.getAttribute('type')).toBe('password');
      expect(await field.getAttribute('autocomplete')).toBe('off');
      expect(await field.getAttribute('spellcheck')).toBe('false');
      await field.fill('abc');
      await page.getByRole('button', { name: '顯示密碼' }).click();
      expect(await field.getAttribute('type')).toBe('text');
      await page.getByRole('button', { name: '隱藏密碼' }).click();
      expect(await field.getAttribute('type')).toBe('password');
      expect(await field.inputValue()).toBe('abc');
      const card = page.getByRole('dialog');
      expect(
        await card.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const wrap = el.querySelector('.permission-input-wrap')!.getBoundingClientRect();
          const input = el.querySelector('input')!.getBoundingClientRect();
          return (
            wrap.top <= input.top &&
            wrap.bottom >= input.bottom &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight &&
            el.scrollWidth <= el.clientWidth &&
            [...el.querySelectorAll('input,button')].every((child) => {
              const box = child.getBoundingClientRect();
              return box.left >= rect.left && box.right <= rect.right;
            })
          );
        }),
      ).toBe(true);
      if (process.env.SAKKAN_PERMISSION_EVIDENCE)
        await card.screenshot({ path: join(process.env.SAKKAN_PERMISSION_EVIDENCE, `input-${scale}.png`) });
      await page.getByRole('button', { name: '取消' }).click();
      await vi.waitFor(() => expect(answers).toEqual([{ option_id: 'cancel' }]));
    },
  );
  it.each(['number', 'integer'] as const)(
    'validates %s with native numeric input and sends its exact string',
    async (type) => {
      const field = await mount({ type, required: true, default_value: '3', minimum: -1, maximum: 5 });
      expect(await field.getAttribute('type')).toBe('number');
      expect(await field.getAttribute('step')).toBe(type === 'integer' ? '1' : 'any');
      expect(await field.getAttribute('min')).toBe('-1');
      expect(await field.getAttribute('max')).toBe('5');
      expect(await field.inputValue()).toBe('3');
      await field.fill('');
      await field.press('e');
      await field.press('Enter');
      expect(await page.getByRole('alert').textContent()).toBe('請輸入有效的數字');
      for (const [value, error] of [
        ['', '請輸入內容'],
        ['-2', '數值不可小於 -1'],
        ['6', '數值不可大於 5'],
        ...(type === 'integer' ? [['1.5', '請輸入整數']] : []),
      ]) {
        await field.fill(value);
        await page.getByRole('button', { name: '送出' }).click();
        expect(await page.getByRole('alert').textContent()).toBe(error);
      }
      expect(answers).toEqual([]);
      const value = type === 'integer' ? '-1' : '0.25';
      await field.fill(value);
      await page.getByRole('button', { name: '送出' }).click();
      await vi.waitFor(() => expect(answers).toEqual([{ option_id: 'submit', value }]));
    },
  );
});

declare global {
  interface Window {
    setPermissionScale(scale: number): void;
  }
}
