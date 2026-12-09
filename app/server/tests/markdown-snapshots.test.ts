import type { Browser } from 'playwright-core';
import { expect, vi } from 'vitest';
import { pageUrl, type CanvasEvent, type ResponseOf } from '@sakkan/shared';
import { importMedia } from '../src/mcp/media-input.js';
import { placeItem, patchItem, addVersion } from '../src/db/canvas.js';
import { getItem } from '../src/db/records.js';
import { groupItems } from '../src/db/layout.js';
import { latest, replay } from '../src/db/events.js';
import { setMarkdownHeight } from '../src/snapshots/markdown-height.js';
import { snapshotBrowser } from '../src/snapshots/chrome.js';
import { SnapshotQueue } from '../src/snapshots/queue.js';
import type { WorkHandle } from '../src/works/catalog.js';
import { test as base } from './fixture.js';
import { png } from './discussion-fixture.js';

const origin = 'http://127.0.0.1:8765';
async function place(h: WorkHandle, design?: { w?: number; h?: number }, w?: number) {
  const m = await importMedia(h, { markdown: '# Markdown' }, undefined, design?.w, design?.h);
  return placeItem(h, 'user', m.file, { design: m, media_json: m.media_json, w });
}
function fakePage(screenshot: () => Promise<Buffer>, height: number) {
  const page = {
    once: vi.fn(),
    goto: vi.fn().mockResolvedValue({ ok: () => true }),
    waitForFunction: vi.fn(),
    evaluate: vi.fn().mockResolvedValue(height),
    setViewportSize: vi.fn(),
    screenshot: vi.fn(screenshot),
  };
  const browser = {
    newContext: vi.fn().mockResolvedValue({ newPage: async () => page, route: vi.fn(), close: vi.fn() }),
    close: vi.fn(),
  };
  return { page, browser, capture: snapshotBrowser(browser as unknown as Browser, async () => {}) };
}
const test = base.extend<{ h: WorkHandle; image: Buffer }>({
  h: async ({ f }, use) => use(f.works.get(f.works.create().id)),
  image: async ({}, use) => use(await png(8, 6, 'blue')),
});

test.for([
  { measure: 581, height: 581, itemHeight: 290.5, resized: false },
  { measure: 5271, height: 4000, itemHeight: 420, resized: true },
  { measure: 80, height: 200, itemHeight: 100, resized: false },
  { measure: 1000, height: 1000, itemHeight: 500, resized: false },
])(
  'measures $measure before the poster and updates to $height without overwriting a resized card',
  async ({ measure, height, itemHeight, resized }, { f, h, image }) => {
    const { item, version } = await place(h, undefined, 400);
    if (resized) patchItem(h, 'user', item.id, { h: 420 });
    const changes: CanvasEvent[] = [];
    const unsubscribe = f.works.subscribe((_handle, event) => changes.push(event));
    const read = () => h.db.prepare('SELECT height,poster_sha FROM versions WHERE id=?').get(version.id);
    let seenAtCapture: { version: ReturnType<typeof read>; h: number } | undefined;
    const { capture, page, browser } = fakePage(async () => {
      seenAtCapture = { version: read(), h: getItem(h.db, h.id, item.id).h };
      return image;
    }, measure);
    const queue = new SnapshotQueue(f.works, origin, async () => capture);
    try {
      queue.start();
      await queue.drain();
      expect(browser.newContext).toHaveBeenCalledWith(expect.objectContaining({ viewport: { width: 800, height: 1 } }));
      expect(page.goto).toHaveBeenCalledWith(pageUrl(origin, h.id, version.id), expect.anything());
      expect(page.evaluate).toHaveBeenCalledTimes(1);
      expect(page.evaluate.mock.calls[0][0].toString()).toContain('document.documentElement.scrollHeight');
      expect(page.setViewportSize).toHaveBeenCalledWith({ width: 800, height });
      expect(seenAtCapture).toEqual({ version: { height, poster_sha: null }, h: itemHeight });
      expect(read()).toMatchObject({ height, poster_sha: expect.stringMatching(/^[a-f\d]{64}$/) });
      expect(changes.map((e) => e.type)).toEqual([
        ...(height !== 1000 ? ['version.updated', ...(resized ? [] : ['item.updated'])] : []),
        'version.updated',
      ]);
    } finally {
      unsubscribe();
      await queue.close();
    }
  },
);

test('updates the measured historical version without resizing the item and never measures an explicit height', async ({
  f,
  h,
  image,
}) => {
  const { item, version } = await place(h);
  const m = await importMedia(h, { markdown: '## New' }, undefined, 720, 540);
  const { version: fixed } = addVersion(h, 'user', item.id, {
    blob_sha: m.file.sha,
    mime: m.file.mime,
    media_json: m.media_json,
    width: m.width,
    height: m.height,
    source_tool: null,
    gen_meta_json: null,
    parent_version_id: version.id,
  });
  const { capture, page, browser } = fakePage(async () => image, 763);
  const queue = new SnapshotQueue(f.works, origin, async () => capture);
  try {
    queue.start();
    await queue.drain();
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    expect(page.screenshot).toHaveBeenCalledTimes(2);
    expect(browser.newContext.mock.calls.map(([options]) => options.viewport)).toEqual([
      { width: 800, height: 1 },
      { width: 720, height: 540 },
    ]);
    const items = (await f.success('getWork', { id: h.id })).items;
    expect(items[0]).toMatchObject({ h: 1000, current_version_id: fixed.id, current_version: { height: 540 } });
    const versions: ResponseOf<'listVersions'> = await f.success('listVersions', { id: h.id, item_id: item.id });
    expect(versions.map((v) => v.height)).toEqual([763, 540]);
  } finally {
    await queue.close();
  }
});

test('Markdown automatic height updates its group frame in the same mutation without a history entry', async ({
  f,
  h,
}) => {
  const { item, version } = await place(h, undefined, 400);
  const group = groupItems(h, 'user', [item.id]);
  const seq = latest(h);
  const before = await f.success('listHistory', { id: h.id });
  setMarkdownHeight(h, version.id, 600);
  expect(getItem(h.db, h.id, group.id)).toMatchObject({ h: 348, w: 448 });
  expect(replay(h, seq).map((event) => event.type)).toEqual(['version.updated', 'item.updated', 'item.updated']);
  expect(await f.success('listHistory', { id: h.id })).toEqual(before);
});

test('keeps 1000 and no poster when Chrome is unavailable', async ({ f, h }) => {
  const { item, version } = await place(h);
  const log = vi.fn();
  const queue = new SnapshotQueue(f.works, origin, async () => undefined, log);
  try {
    queue.start();
    await queue.drain();
    const read = await f.success('listVersions', { id: h.id, item_id: item.id });
    expect(read[0]).toMatchObject({ id: version.id, height: 1000, poster_sha: null });
    expect(getItem(h.db, h.id, item.id).h).toBe(1000);
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    await queue.close();
  }
});
