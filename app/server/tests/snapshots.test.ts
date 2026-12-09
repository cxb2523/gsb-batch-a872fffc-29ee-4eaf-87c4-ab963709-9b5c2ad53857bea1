import { expect, it, vi } from 'vitest';
import { HOST, pageUrl } from '@sakkan/shared';
import { SnapshotQueue, type SnapshotBrowser } from '../src/snapshots/queue.js';
import { setPoster } from '../src/blobs/store.js';
import { Catalog, type WorkHandle } from '../src/works/catalog.js';
import { test as base, withTestEnv } from './fixture.js';
import { png } from './discussion-fixture.js';
import { placePage } from './page-fixture.js';

const origin = `http://${HOST}:8765`;
const poster = (h: WorkHandle, id: string) =>
  h.db.prepare('SELECT poster_sha FROM versions WHERE id=?').get(id)?.poster_sha;
const test = base.extend<{ image: Buffer; h: WorkHandle }>({
  image: async ({}, use) => use(await png(8, 6, '#b64')),
  h: async ({ f }, use) => use(f.works.get(f.works.create().id)),
});

// Keep the DB alive until the entire job (including async PNG I/O) has settled. A Vitest timeout does
// not cancel the test body; independent fixture teardown could otherwise delete a live Windows DB.
it(
  'queues a new HTML version, caps viewport size and emits version.updated after saving the poster',
  { timeout: 15_000 },
  () =>
    withTestEnv(async (f) => {
      const h = f.works.get(f.works.create().id);
      const capture = vi.fn<SnapshotBrowser['capture']>().mockResolvedValue(await png(8, 6, '#b64'));
      const close = vi.fn<SnapshotBrowser['close']>().mockResolvedValue(undefined);
      const queue = new SnapshotQueue(f.works, origin, async () => ({ capture, close }));
      try {
        queue.start();
        const { version } = await placePage(h, '<p>New</p>', { design: { width: 4096, height: 600 } });
        await queue.drain();
        expect(capture).toHaveBeenCalledExactlyOnceWith(pageUrl(origin, h.id, version.id), {
          width: 2048,
          height: 600,
        });
        const sha = poster(h, version.id);
        expect(sha).toMatch(/^[a-f0-9]{64}$/);
        const rows = h.db.prepare("SELECT payload_json FROM events WHERE type='version.updated'").all();
        expect(rows.map((row) => JSON.parse(String(row.payload_json)))).toEqual([
          expect.objectContaining({ id: version.id, poster_sha: sha }),
        ]);
      } finally {
        await queue.close();
      }
      expect(close).toHaveBeenCalledTimes(1);
    }),
);

test('backfills versions without posters at startup, including archived works', async ({ f, h, image }) => {
  const { version: missing } = await placePage(h, '<p>Older</p>');
  const { version: complete } = await placePage(h, '<p>Complete</p>');
  await setPoster(h, complete.id, image);
  await f.success('archiveWork', { id: h.id });
  const capture = vi.fn<SnapshotBrowser['capture']>().mockResolvedValue(image);
  const queue = new SnapshotQueue(f.works, origin, async () => ({ capture, close: async () => {} }));
  try {
    queue.start();
    await queue.drain();
    expect(capture).toHaveBeenCalledExactlyOnceWith(pageUrl(origin, h.id, missing.id), { width: 1280, height: 800 });
    expect(poster(h, missing.id)).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    await queue.close();
  }
});

test('090: discovering a work after startup waits for the first open and backfills only once', async ({ f, image }) => {
  const capture = vi.fn<SnapshotBrowser['capture']>().mockResolvedValue(image);
  const queue = new SnapshotQueue(f.works, origin, async () => ({ capture, close: async () => {} }));
  const other = new Catalog(f.env);
  try {
    queue.start();
    const work = other.create();
    const { version } = await placePage(other.get(work.id), '<p>Late backup</p>');
    other.close();
    expect((await f.success('listWorks')).map((w) => w.id)).toContain(work.id);
    await queue.drain();
    expect(capture).not.toHaveBeenCalled();
    await f.success('getWork', { id: work.id });
    await f.success('getWork', { id: work.id });
    await queue.drain();
    expect(capture).toHaveBeenCalledExactlyOnceWith(pageUrl(origin, work.id, version.id), { width: 1280, height: 800 });
    expect(poster(f.works.get(work.id), version.id)).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    other.close();
    await queue.close();
  }
});

test('logs once and disables the queue when no browser is installed', async ({ f, h }) => {
  const launch = vi.fn().mockResolvedValue(undefined);
  const log = vi.fn();
  const queue = new SnapshotQueue(f.works, origin, launch, log);
  try {
    await placePage(h, '<p>Old</p>');
    queue.start();
    await queue.drain();
    await placePage(h, '<p>New</p>');
    await queue.drain();
    expect(log).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(1);
  } finally {
    await queue.close();
  }
});

test('runs one capture at a time and continues after a failed capture', async ({ f, h, image }) => {
  let failCapture!: (error: Error) => void;
  const first = new Promise<Buffer>((_resolve, reject) => {
    failCapture = reject;
  });
  const capture = vi
    .fn<SnapshotBrowser['capture']>()
    .mockImplementationOnce(() => first)
    .mockResolvedValue(image);
  const log = vi.fn();
  const queue = new SnapshotQueue(f.works, origin, async () => ({ capture, close: async () => {} }), log);
  try {
    queue.start();
    const { version: failed } = await placePage(h, '<p>Broken</p>');
    const { version: next } = await placePage(h, '<p>Next</p>');
    expect(capture).toHaveBeenCalledTimes(1);
    failCapture(new Error('page failed'));
    await queue.drain();
    expect(log).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(poster(h, failed.id)).toBeNull();
    expect(poster(h, next.id)).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    void first.catch(() => {});
    failCapture(new Error('test finished'));
    await queue.close();
  }
});

test('closes an idle browser after 60 seconds and reopens it for new work', async ({ f, h, image }) => {
  const close = vi.fn<SnapshotBrowser['close']>().mockResolvedValue(undefined);
  const launch = vi.fn().mockResolvedValue({ capture: async () => image, close });
  const queue = new SnapshotQueue(f.works, origin, launch);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    queue.start();
    await placePage(h, '<p>First</p>');
    await queue.drain();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(close).toHaveBeenCalledTimes(1);
    await placePage(h, '<p>Next</p>');
    await queue.drain();
    expect(launch).toHaveBeenCalledTimes(2);
  } finally {
    await queue.close();
    vi.useRealTimers();
  }
  expect(close).toHaveBeenCalledTimes(2);
});
