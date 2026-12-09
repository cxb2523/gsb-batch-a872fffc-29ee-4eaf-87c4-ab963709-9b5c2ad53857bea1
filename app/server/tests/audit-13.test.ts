import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Browser } from 'playwright-core';
import { expect, test as base, vi } from 'vitest';
import { BRIDGE_PATH, pageUrl } from '@sakkan/shared';
import { stageMarkdown } from '../src/blobs/markdown.js';
import { stagePageBundle } from '../src/blobs/pages.js';
import { archiveItem, patchItem, placeItem } from '../src/db/canvas.js';
import { getItem } from '../src/db/records.js';
import { importMedia } from '../src/mcp/media-input.js';
import { bridgeScript } from '../src/sandbox/bridge.js';
import { injectBridge } from '../src/sandbox/files.js';
import { snapshotBrowser } from '../src/snapshots/chrome.js';
import { setMarkdownHeight } from '../src/snapshots/markdown-height.js';
import { SnapshotQueue, type SnapshotBrowser } from '../src/snapshots/queue.js';
import { Catalog } from '../src/works/catalog.js';
import { png } from './discussion-fixture.js';
import { placePage } from './page-fixture.js';

const test = base.extend<{ dir: string; works: Catalog }>({
  dir: async ({}, use) => {
    const dir = await mkdtemp(join(process.env.SAKKAN_TEST_TMP || tmpdir(), 'audit-13-'));
    try {
      await use(dir);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  works: async ({ dir }, use) => {
    const works = new Catalog({ agentDir: dir, root: dir, platform: dir, thumbs: dir });
    try {
      await use(works);
    } finally {
      works.close();
    }
  },
});

test.for([1, 2])(
  '089: after %i disconnect(s), retry the failed poster only once and serve the next job',
  async (disconnects, { works }) => {
    const h = works.get(works.create().id);
    const first = (await placePage(h, '<p>first')).version;
    const next = (await placePage(h, '<p>next')).version;
    const origin = 'http://127.0.0.1:8765';
    const image = await png(8, 6, 'red');
    const healthy = { capture: vi.fn<SnapshotBrowser['capture']>().mockResolvedValue(image), close: vi.fn() };
    const launch = vi.fn<() => Promise<SnapshotBrowser>>().mockResolvedValue(healthy);
    const broken = Array.from({ length: disconnects }, () => {
      const browser = {
        isConnected: vi.fn(() => false),
        newContext: vi.fn().mockRejectedValue(new Error('browser disconnected')),
        close: vi.fn(),
      };
      launch.mockResolvedValueOnce(snapshotBrowser(browser as unknown as Browser));
      return browser;
    });
    const log = vi.fn();
    const queue = new SnapshotQueue(works, origin, launch, log);
    try {
      queue.start();
      await queue.drain();
      expect(launch).toHaveBeenCalledTimes(disconnects + 1);
      for (const browser of broken) {
        expect(browser.isConnected).toHaveBeenCalled();
        expect(browser.newContext).toHaveBeenCalledTimes(1);
        expect(browser.close).toHaveBeenCalledTimes(1);
      }
      expect(healthy.capture.mock.calls.map(([url]) => url)).toEqual(
        (disconnects === 1 ? [first, next] : [next]).map(({ id }) => pageUrl(origin, h.id, id)),
      );
      const poster = (id: string) => h.db.prepare('SELECT poster_sha FROM versions WHERE id=?').get(id)?.poster_sha;
      expect(poster(first.id)).toEqual(disconnects === 1 ? expect.stringMatching(/^[a-f0-9]{64}$/) : null);
      expect(poster(next.id)).toMatch(/^[a-f0-9]{64}$/);
      expect(log.mock.calls).toEqual(disconnects === 1 ? [] : [[expect.stringContaining(first.id)]]);
    } finally {
      await queue.close();
    }
  },
);

test.for([false, true])(
  '092: restore the archived Markdown with measured height unless manually resized (%s)',
  async (manual, { works }) => {
    const h = works.get(works.create().id);
    const m = await importMedia(h, { markdown: '# title' });
    const { item, version } = placeItem(h, 'user', m.file, { design: m, media_json: m.media_json, w: 400 });
    if (manual) patchItem(h, 'user', item.id, { h: 311 });
    const archived = archiveItem(h, 'user', item.id);
    setMarkdownHeight(h, version.id, 600);
    expect(h.db.prepare('SELECT height FROM versions WHERE id=?').get(version.id)?.height).toBe(600);
    expect(getItem(h.db, h.id, item.id)).toMatchObject({ h: manual ? 311 : 300, archived_at: archived.archived_at });
    expect(archiveItem(h, 'user', item.id, false)).toMatchObject({ w: 400, h: manual ? 311 : 300, archived_at: null });
  },
);

test('111: import both Markdown image spellings according to the actual volume, without double counting', async ({
  dir,
}) => {
  const input = join(dir, 'source'),
    work = join(dir, 'work');
  await mkdir(input);
  await mkdir(work);
  const first = await png(1, 2, 'red'),
    second = await png(2, 2, 'blue');
  await writeFile(join(input, 'Pic.png'), first);
  const aliases = existsSync(join(input, 'pic.png'));
  if (!aliases) await writeFile(join(input, 'pic.png'), second, { flag: 'wx' });
  const text = '![one](Pic.png)\n![two](pic.png)';
  const path = join(input, 'a.md');
  await writeFile(path, text);
  const { bundle } = await stageMarkdown(work, { path, bytes: Buffer.byteLength(text) }, path);
  const html = await readFile(join(bundle.path, 'index.html'), 'utf8');
  expect(html).toContain('src="Pic.png"');
  expect(html).toContain('src="pic.png"');
  expect(await readFile(join(bundle.path, 'Pic.png'))).toEqual(first);
  expect(await readFile(join(bundle.path, 'pic.png'))).toEqual(aliases ? first : second);
  expect((await readdir(bundle.path)).sort()).toEqual(
    (aliases ? ['index.html', 'source.md', 'Pic.png'] : ['index.html', 'source.md', 'Pic.png', 'pic.png']).sort(),
  );
  expect(bundle.bytes).toBe(Buffer.byteLength(text + html) + first.length + (aliases ? 0 : second.length));
});

test('111: merge only an already-copied source AND destination; reject a different source at that destination', async ({
  dir,
}) => {
  const source = join(dir, 'one.png'),
    other = join(dir, 'two.png');
  await writeFile(source, 'one');
  await writeFile(other, 'two');
  const bundle = await stagePageBundle(dir, async (writer) => {
    await writer.add('index.html', Buffer.from('page'));
    await writer.add('a.png', source, { mergeAliases: true });
    await writer.add('a.png', source, { mergeAliases: true });
    await writer.add('b.png', source, { mergeAliases: true });
    await writer.add('c.png', other, { mergeAliases: true });
  });
  expect(bundle.bytes).toBe(13);
  expect(await readFile(join(bundle.path, 'c.png'), 'utf8')).toBe('two');
  await expect(
    stagePageBundle(dir, async (writer) => {
      await writer.add('index.html', Buffer.from('page'));
      await writer.add('a.png', source, { mergeAliases: true });
      await writer.add('a.png', other, { mergeAliases: true });
    }),
  ).rejects.toMatchObject({ code: 'EEXIST' });
});

test.for(['absent', 'directory', 'removed'])(
  '113: refuse to publish a staged page when index.html is %s',
  async (kind, { dir }) => {
    await expect(
      stagePageBundle(dir, async (writer) => {
        await writer.add('style.css', Buffer.from('p{}'));
        if (kind === 'directory') writer.directory('index.html');
        if (kind === 'removed') {
          await writer.add('index.html', Buffer.from('page'));
          const [staging] = await readdir(dir);
          const index = join(dir, staging, 'index.html');
          expect((await stat(index)).isFile()).toBe(true);
          await rm(index);
        }
      }),
    ).rejects.toMatchObject({ statusCode: 400, message: '網頁資料夾需要 index.html' });
    expect(await readdir(dir)).toEqual([]);
  },
);

test('114: preserve the doctype and leading comments when both html and head start tags are omitted', () => {
  const script = `<script src="${BRIDGE_PATH}"></script>`;
  for (const prefix of [
    '',
    '<!doctype html>\n',
    '\uFEFF<!-- fake <head> -->\n<!DOCTYPE html>\n<!-- leading comment -->\t',
  ]) {
    expect(injectBridge(prefix + '<p>body')).toBe(prefix + script + '<p>body');
  }
});

test.for([true, false])(
  '117: ignore hidden canvases, including ancestor opacity; use null when none render (native visibility: %s)',
  (native) => {
    const origin = 'http://localhost:8765';
    const png = 'data:image/png;base64,AA==';
    const parent = { postMessage: vi.fn() };
    type Style = { visibility?: string; opacity?: string };
    const make = (style: Style, ancestor?: Style) => ({
      style,
      parentElement: ancestor && { style: ancestor },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
      toDataURL: vi.fn(() => png),
      ...(native && {
        checkVisibility: (options: { checkVisibilityCSS: boolean; checkOpacity: boolean }) =>
          !(options.checkVisibilityCSS && style.visibility === 'hidden') &&
          !(options.checkOpacity && ancestor?.opacity === '0'),
      }),
    });
    const hidden = make({ visibility: 'hidden' }),
      transparent = make({}, { opacity: '0' }),
      shown = make({});
    const canvases = [hidden, transparent, shown];
    const listeners = new Map<string, (event: unknown) => void>();
    runInNewContext(bridgeScript([origin]), {
      window: { parent, innerWidth: 100, innerHeight: 100, getComputedStyle: (el: { style: Style }) => el.style },
      document: { referrer: origin, readyState: 'loading', querySelectorAll: () => canvases },
      location: {},
      URL,
      requestAnimationFrame: (cb: () => void) => cb(),
      addEventListener: (name: string, cb: (e: unknown) => void) => listeners.set(name, cb),
    });
    const request = () =>
      listeners.get('message')!({ source: parent, origin, data: { type: 'sakkan:capture', id: '1' } });
    request();
    expect(shown.toDataURL).toHaveBeenCalledTimes(1);
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'sakkan:captured', id: '1', png }, origin);
    canvases.pop();
    request();
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'sakkan:captured', id: '1', png: null }, origin);
    expect(hidden.toDataURL).not.toHaveBeenCalled();
    expect(transparent.toDataURL).not.toHaveBeenCalled();
  },
);
