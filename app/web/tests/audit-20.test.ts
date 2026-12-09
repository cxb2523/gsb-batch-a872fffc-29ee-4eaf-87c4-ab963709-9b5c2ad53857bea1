import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Endpoint, Item, ResponseOf, WorkSummary } from '@sakkan/shared';
import { message, threadSummary } from '../../shared/tests/fixtures';
import { api, events } from '../src/api/client';
import { item, version, work } from '../src/api/fixtures';
import {
  applyItems,
  applyWorkSummary,
  archive,
  flushView,
  lists,
  newWork,
  openWork,
  patch,
  rename,
  setCapture,
  useSpace,
  viewport,
} from '../src/api/workspace';
import { resetComments, useComments, viewThread } from '../src/comments/state';

vi.mock('../src/api/client', () => ({ api: vi.fn(), events: vi.fn() }));

type Snapshot = ResponseOf<'getWork'>;
function snapshot(w: WorkSummary, items: Item[] = [], seq = 1): Snapshot {
  return {
    work: w,
    items: items.map((t) => ({ ...t, current_version: null })),
    threads: [],
    agents: [],
    sessions: [],
    permissions: [],
    layers: [],
    seq,
  };
}
const snapshots = new Map<string, Snapshot>();
const replies = new Map<Endpoint, Promise<unknown>[]>();
function deferred<K extends Endpoint>(key: K) {
  let resolve!: (value: ResponseOf<K>) => void, reject!: (reason: Error) => void;
  const p = new Promise<ResponseOf<K>>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  replies.set(key, [...(replies.get(key) ?? []), p]);
  return { resolve, reject };
}
let active: WorkSummary[];
const scene = () => useSpace.getState().scene!;
const listener = () => vi.mocked(events).mock.calls.at(-1)![2];
const calls = (key: Endpoint) => vi.mocked(api).mock.calls.filter(([k]) => k === key);
const turn = () => new Promise<void>((r) => setImmediate(r));
beforeEach(() => {
  vi.resetAllMocks();
  snapshots.clear();
  replies.clear();
  active = [];
  resetComments();
  useSpace.setState({ scene: null, active: [], archived: [], notice: null });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.mocked(events).mockReturnValue(() => {});
  vi.mocked(api).mockImplementation(async (key, input) => {
    const reply = replies.get(key)?.shift();
    if (reply) return (await reply) as never;
    if (key === 'listWorks') return ('query' in input ? [] : active) as never;
    if (key === 'getWork' && 'params' in input) {
      const next = snapshots.get(input.params.id);
      if (next) return next as never;
    }
    throw Error(`Unexpected request: ${key}`);
  });
});
afterEach(() => {
  setCapture(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function open(s: Snapshot) {
  snapshots.set(s.work.id, s);
  await openWork(s.work.id);
  return listener();
}

it('173: keeps the old cursor and buffers events across failed reset retries, including a quiet reconnect', async () => {
  const w = work('A'),
    s = snapshot(w),
    t = item(w.id, 'a');
  const send = await open(s);
  vi.useFakeTimers();
  const first = deferred('getWork'),
    second = deferred('getWork'),
    third = deferred('getWork');
  send({ type: 'snapshot.reset', seq: 50, payload: {} });
  send({ type: 'item.created', seq: 51, payload: t });
  first.reject(Error('offline'));
  await vi.advanceTimersByTimeAsync(0);
  expect(scene()).toBe(s);
  expect(useSpace.getState().notice?.text).toBe('offline');
  send({ type: 'item.updated', seq: 52, payload: { ...t, rev: 1, x: 52 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls('getWork')).toHaveLength(3);
  second.resolve(snapshot(work('其他作品'), [], 100));
  await vi.advanceTimersByTimeAsync(0);
  expect(scene()).toBe(s);
  expect(useSpace.getState().notice?.text).toBe('快照與請求的作品不符');
  // No new SSE or user action is needed to retry. Only seqs after the installed snapshot are replayed.
  await vi.advanceTimersByTimeAsync(1000);
  third.resolve(snapshot({ ...w, title: '完整快照' }, [], 50));
  await vi.advanceTimersByTimeAsync(0);
  expect(scene()).toMatchObject({ work: { title: '完整快照' }, seq: 52, items: [{ id: t.id, x: 52 }] });
  await vi.advanceTimersByTimeAsync(3000);
  expect(calls('getWork')).toHaveLength(4);
});

it('173: a second reset during a GET discards the pre-reset GET and events even if the server cursor rewinds', async () => {
  const w = work('A'),
    t = item(w.id, 'a');
  const send = await open(snapshot(w, [], 100));
  const before = deferred('getWork'),
    after = deferred('getWork');
  send({ type: 'snapshot.reset', seq: 200, payload: {} });
  send({ type: 'item.created', seq: 201, payload: item(w.id, 'obsolete') });
  send({ type: 'snapshot.reset', seq: 5, payload: {} });
  send({ type: 'item.created', seq: 6, payload: t });
  before.resolve(snapshot({ ...w, title: '過期快照' }, [], 200));
  await turn();
  expect(scene()).toMatchObject({ work: { title: 'A' }, seq: 100, items: [] });
  after.resolve(snapshot(w, [], 5));
  await turn();
  expect(scene()).toMatchObject({ seq: 6, items: [{ id: t.id }] });
});

it.each(['success', 'failure'])(
  '174: a late version PATCH (%s) for A does not replace B’s reload or lose its events',
  async (outcome) => {
    const a = work('A'),
      b = work('B'),
      t = item(a.id, 'a'),
      added = item(b.id, 'b');
    await open(snapshot(a, [t]));
    const result = deferred('patchItem');
    const editing = patch(a.id, t.id, { rev: 0, current_version_id: t.id });
    const send = await open(snapshot(b));
    const reloading = deferred('getWork');
    send({ type: 'snapshot.reset', seq: 20, payload: {} });
    send({ type: 'item.created', seq: 21, payload: added });
    if (outcome === 'success') {
      result.resolve({ ...t, rev: 1 });
      await editing;
    } else {
      result.reject(Error('conflict'));
      await expect(editing).rejects.toThrow('conflict');
    }
    expect(calls('getWork').map(([, input]) => input)).toEqual([a, b, b].map(({ id }) => ({ params: { id } })));
    reloading.resolve(snapshot({ ...b, title: 'B 新快照' }, [], 20));
    await turn();
    expect(scene()).toMatchObject({ seq: 21, work: { title: 'B 新快照' }, items: [{ id: added.id }] });
  },
);

it('174/184: A → B → A rejects the first opening’s stream, GET, PATCH and rename even with matching IDs', async () => {
  const a = work('A'),
    t = item(a.id, 'a');
  const stale = await open(snapshot(a, [t]));
  const write = deferred('patchItem'),
    title = deferred('patchWork'),
    fetch = deferred('getWork');
  const editing = patch(a.id, t.id, { rev: 0, current_version_id: t.id }),
    naming = rename(a.id, '舊名稱');
  stale({ type: 'snapshot.reset', seq: 2, payload: {} });
  await open(snapshot(work('B')));
  await open(snapshot({ ...a, title: '重新開啟' }));
  write.resolve({ ...t, rev: 7 });
  title.resolve({ ...a, rev: 8, title: '舊名稱' });
  fetch.resolve(snapshot(a, [t], 9));
  stale({ type: 'item.created', seq: 10, payload: t });
  await Promise.all([editing, naming]);
  expect(scene()).toMatchObject({ work: { title: '重新開啟' }, seq: 1, items: [] });
  expect(calls('getWork')).toHaveLength(4);
});

it('175: an archive remembers its revision, refuses stale HTTP/SSE and permits a newer restore', async () => {
  const w = work('A'),
    t = item(w.id, 'a');
  const send = await open(snapshot(w, [t]));
  const write = deferred('patchItem'),
    editing = patch(w.id, t.id, { rev: 0, x: 9 });
  send({ type: 'item.archived', seq: 2, payload: { ...t, rev: 2, archived_at: t.created_at } });
  write.resolve({ ...t, rev: 1, x: 9 });
  await editing;
  send({ type: 'item.updated', seq: 3, payload: { ...t, rev: 2 } });
  expect(scene()).toMatchObject({ seq: 3, items: [] });
  send({ type: 'item.restored', seq: 4, payload: { ...t, rev: 3 } });
  applyItems([{ ...t, rev: 2, archived_at: t.created_at }]);
  expect(scene()).toMatchObject({ seq: 4, items: [{ id: t.id, rev: 3 }] });
});

it('175: an archive acknowledged during a GET is newer than the visible row in its snapshot', async () => {
  const w = work('A'),
    t = item(w.id, 'a');
  const send = await open(snapshot(w, [t]));
  const fetch = deferred('getWork');
  send({ type: 'version.created', seq: 2, payload: version(t, 'ab'.repeat(32)) });
  applyItems([{ ...t, rev: 2, archived_at: t.created_at }]);
  fetch.resolve(snapshot(w, [{ ...t, rev: 1 }], 2));
  await turn();
  expect(scene().items).toEqual([]);
  applyItems([{ ...t, rev: 1 }]);
  expect(scene().items).toEqual([]);
  send({ type: 'item.restored', seq: 4, payload: { ...t, rev: 3 } });
  expect(scene().items).toMatchObject([{ id: t.id, rev: 3 }]);
});

it('175: a snapshot that covers an archive cannot be undone by an older in-flight PATCH', async () => {
  const w = work('A'),
    t = item(w.id, 'a');
  const send = await open(snapshot(w, [t]));
  const write = deferred('patchItem'),
    editing = patch(w.id, t.id, { rev: 0, x: 3 });
  const fetch = deferred('getWork');
  send({ type: 'snapshot.reset', seq: 4, payload: {} });
  fetch.resolve(snapshot(w, [], 5));
  await turn();
  write.resolve({ ...t, rev: 1, x: 3 });
  await editing;
  expect(scene()).toMatchObject({ seq: 5, items: [] });
});

it.each([true, false])(
  '176: installing a snapshot invalidates the open detail once even for covered messages (open=%s)',
  async (opened) => {
    const w = work('A'),
      thread = { ...threadSummary, work_id: w.id },
      t = item(w.id, 'a');
    const s = { ...snapshot(w), threads: [thread] };
    const send = await open(s);
    if (opened) viewThread(thread.id);
    const revision = useComments.getState().revision,
      fetch = deferred('getWork');
    send({ type: 'version.created', seq: 2, payload: version(t, 'ab'.repeat(32)) });
    for (const seq of [3, 4]) send({ type: 'message.created', seq, payload: { ...message, thread_id: thread.id } });
    expect(useComments.getState().revision).toBe(revision);
    fetch.resolve({ ...s, seq: 4 });
    await turn();
    expect(useComments.getState().revision).toBe(revision + Number(opened));
    send({ type: 'message.created', seq: 4, payload: { ...message, thread_id: thread.id } });
    expect(useComments.getState().revision).toBe(revision + Number(opened));
  },
);

it('181: merges in-flight unread/permission and archive/restore summaries into both returned and published REST rows', async () => {
  const a = work('A'),
    b = work('B'),
    c = work('C'),
    d = work('D');
  const unread = { ...a, asking: true, unread_count: 4 },
    archived = { ...b, archived_at: b.created_at };
  const activeResponse = deferred('listWorks'),
    archivedResponse = deferred('listWorks');
  const loading = lists();
  activeResponse.resolve([a, b, d]);
  applyWorkSummary({ ...unread, unread_count: 1 });
  applyWorkSummary(unread);
  applyWorkSummary(archived);
  applyWorkSummary(c);
  archivedResponse.resolve([{ ...c, archived_at: c.created_at }]);
  const rows = await loading;
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(expect.arrayContaining([unread, c, d]));
  expect(useSpace.getState()).toMatchObject({ active: rows, archived: [archived] });
  active = [a];
  expect(await lists()).toEqual([a]); // No overlay from a completed read.
});

it.each([1, 2, 3])(
  '184: accepts rename rev %i only when at least as recent as the work.updated revision',
  async (rev) => {
    const w = work('A');
    const send = await open(snapshot(w));
    const write = deferred('patchWork'),
      naming = rename(w.id, 'REST');
    const updated = { ...w, rev: 2, title: 'SSE', viewport_json: { x: 40, y: 20, scale: 2 } };
    send({ type: 'work.updated', seq: 2, payload: updated });
    const renamed = { ...w, rev, title: 'REST' };
    write.resolve(renamed);
    await naming;
    expect(scene().work).toEqual(rev < 2 ? updated : renamed);
  },
);

it.each(['active', 'event', 'reset'])(
  '24 integration: the %s archive path opens the successor at the removed row',
  async (path) => {
    // Keep the list in the same known edit order before and after archival; work() uses wall-clock time.
    const [a, b, c] = ['A', 'B', 'C'].map((name, i) => ({
      ...work(name),
      updated_at: `2026-05-20T04:15:0${3 - i}.000Z`,
    }));
    active = [a, b, c];
    const send = await open(snapshot(b));
    expect(useSpace.getState().active.map((w) => w.id)).toEqual([a.id, b.id, c.id]);
    snapshots.set(c.id, snapshot(c));
    active = [a, c];
    const archived = { ...b, rev: 1, archived_at: b.created_at };
    if (path !== 'active') applyWorkSummary(archived); // Global updates can arrive before per-work events.
    if (path === 'active') {
      const write = deferred('archiveWork');
      const archiving = archive(b);
      write.resolve(archived);
      await archiving;
    } else if (path === 'event') send({ type: 'work.updated', seq: 2, payload: archived });
    else {
      snapshots.set(b.id, snapshot(archived, [], 2));
      send({ type: 'snapshot.reset', seq: 2, payload: {} });
    }
    await vi.waitFor(() => expect(scene().work.id).toBe(c.id));
    expect(useSpace.getState().active.map((w) => w.id)).toEqual([a.id, c.id]);
  },
);

it('24 integration: departure retries the viewport and opens the new work selected during a switch despite a cover error', async () => {
  const a = work('A'),
    b = work('B'),
    c = work('C');
  await open(snapshot(a));
  snapshots.set(c.id, snapshot(c));
  viewport({ x: 7, y: 9, scale: 2 });
  const offline = deferred('patchWork');
  const firstSave = flushView();
  offline.reject(Error('offline'));
  await expect(firstSave).rejects.toThrow('offline');
  setCapture(() => {
    throw Error('capture');
  });
  const retry = deferred('patchWork'),
    loadB = deferred('getWork');
  const switching = openWork(b.id);
  retry.resolve(a);
  await vi.waitFor(() => expect(calls('getWork')).toHaveLength(2));
  const create = deferred('createWork'),
    creating = newWork();
  create.resolve(c);
  loadB.resolve(snapshot(b));
  await Promise.all([switching, creating]);
  expect(scene().work.id).toBe(c.id);
  expect(calls('patchWork')[1]).toEqual(calls('patchWork')[0]);
  expect(useSpace.getState().notice?.text).toContain('作品封面儲存失敗');
});
