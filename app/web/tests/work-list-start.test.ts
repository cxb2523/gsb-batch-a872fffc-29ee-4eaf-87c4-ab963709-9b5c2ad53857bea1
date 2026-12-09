import { afterEach, expect, it, vi } from 'vitest';
import { work } from '../src/api/fixtures';
import { createViewSaver, createWorkNavigation, saveCoverSafely } from '../src/api/workNavigation';
import { lists, useSpace } from '../src/api/workspace';
import { beginDraft, editDraft, resetComments, switchCommentWork, useComments } from '../src/comments/state';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}

const row = (id: string) => ({ id, archived_at: null });
const view = (x: number) => ({ x, y: 12, scale: 2 });

afterEach(() => {
  resetComments();
  vi.unstubAllGlobals();
});

it('returns its own rows even when a newer list refresh finishes first', async () => {
  const older = [work('舊作品')];
  let releaseFirst: () => void = () => {};
  const firstReady = new Promise<void>((resolve) => (releaseFirst = resolve));
  let call = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const archived = String(url).includes('archived=1');
      const n = archived ? 0 : ++call;
      if (n === 1) await firstReady;
      return Response.json(archived ? [] : n === 1 ? older : []);
    }),
  );
  const first = lists();
  const second = lists();
  await second;
  releaseFirst();
  expect((await first).map((w) => w.title)).toEqual(['舊作品']);
  expect(useSpace.getState().active).toEqual([]);
});

it('178: retries a failed viewport on departure without another pan and saves each work to its own ID', async () => {
  const save = vi.fn(async (_id: string, _view: ReturnType<typeof view>) => {}).mockRejectedValueOnce(Error('offline'));
  const { queueView, flushView } = createViewSaver(save);
  queueView('A', view(1));
  await expect(flushView()).rejects.toThrow('offline');
  queueView('B', view(2));
  await flushView();
  await flushView();
  expect(save.mock.calls).toEqual([
    ['A', view(1)],
    ['A', view(1)],
    ['B', view(2)],
  ]);
});

it('178: a late success cannot clear a newer viewport or overwrite it with an older PATCH', async () => {
  const saving = gate();
  const save = vi
    .fn(async (_id: string, _view: ReturnType<typeof view>) => {})
    .mockImplementationOnce(() => saving.wait);
  const { queueView, flushView } = createViewSaver(save);
  queueView('A', view(1));
  const first = flushView();
  await Promise.resolve();
  queueView('A', view(2));
  const second = flushView();
  queueView('A', view(3));
  const third = flushView();
  expect(save.mock.calls).toEqual([['A', view(1)]]);
  saving.release();
  await Promise.all([first, second, third]);
  await flushView();
  expect(save.mock.calls).toEqual([
    ['A', view(1)],
    ['A', view(3)],
  ]);
});

it('179/D15: passive archive uses the normal switch and restores the old work’s draft when reopened', async () => {
  const a = work('A');
  const scene = { work: a, agents: [], sessions: [], threads: [], permissions: [], items: [], layers: [], seq: 0 };
  beginDraft(scene, { x: 1, y: 2 }, [], false);
  useComments.setState({ picking: false });
  editDraft({ text: '還沒送出的留言' });
  const draft = useComments.getState().draft;
  let current = a.id;
  const nav = createWorkNavigation({
    getWork: () => current,
    open: async (id) => {
      switchCommentWork(id);
      current = id;
    },
    create: vi.fn(),
    lists: async () => [row('above'), row('next')],
  });
  await nav.afterArchive(a.id, 1);
  expect(current).toBe('next');
  expect(useComments.getState().draft).toBeNull();
  await nav.openWork(a.id);
  expect(useComments.getState()).toMatchObject({ hidden: true, draft });
});

it('179/180: active archive and its SSE echo create only one work when no valid row remains', async () => {
  const creating = gate();
  let current = 'A';
  const create = vi.fn(async () => {
    await creating.wait;
    return row('new');
  });
  const open = vi.fn(async (id: string) => {
    current = id;
  });
  const nav = createWorkNavigation({ getWork: () => current, open, create, lists: async () => [row('A')] });
  const local = nav.afterArchive('A', 0);
  const event = nav.afterArchive('A', 0);
  creating.release();
  await Promise.all([local, event]);
  expect(create.mock.calls).toEqual([['A']]);
  expect(open.mock.calls).toEqual([['new']]);
});

it('180: selects the successor from this refresh even if the global list still contains the archived work', async () => {
  const a = work('archived'),
    next = work('next');
  const rows = [work('above'), a, { ...work('also archived'), archived_at: a.created_at }, next].map((w) => ({
    ...w,
    updated_at: a.updated_at,
  }));
  const refresh = gate();
  let first = true;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('archived=1')) return Response.json([]);
    if (!first) return Response.json([a]);
    first = false;
    await refresh.wait;
    return Response.json(rows);
  });
  const open = vi.fn(async (_id: string) => {});
  const nav = createWorkNavigation({ getWork: () => a.id, open, create: vi.fn(), lists });
  const archiving = nav.afterArchive(a.id, 1);
  await lists();
  refresh.release();
  await archiving;
  expect(useSpace.getState().active.map(({ id }) => id)).toEqual([a.id]);
  expect(open.mock.calls).toEqual([[next.id]]);
});

it('180: an unknown prior row index chooses the first active work; the final row falls back to the preceding work', async () => {
  const open = vi.fn(async (_id: string) => {});
  const nav = createWorkNavigation({
    getWork: () => 'A',
    open,
    create: vi.fn(),
    lists: async () => [row('B'), row('C')],
  });
  await nav.afterArchive('A', -1);
  await nav.afterArchive('A', 2);
  await nav.afterArchive('other work', 0);
  expect(open.mock.calls).toEqual([['B'], ['C']]);
});

it('182: the last selection, including a newly created work, opens after a busy switch finishes', async () => {
  let current = 'A';
  const installed = gate(),
    refreshed = gate();
  const open = vi.fn(async (id: string) => {
    current = id;
    if (id === 'B') {
      installed.release();
      await refreshed.wait;
    }
  });
  const create = vi.fn(async () => row('new'));
  const nav = createWorkNavigation({ getWork: () => current, open, create, lists: vi.fn() });
  const opening = nav.openWork('B');
  await installed.wait;
  const skipped = nav.openWork('C');
  const last = nav.newWork();
  expect(create.mock.calls).toEqual([['B']]);
  expect(current).toBe('B');
  refreshed.release();
  await last;
  expect(current).toBe('new');
  await Promise.all([opening, skipped]);
  expect(open.mock.calls).toEqual([['B'], ['new']]);
});

it('182: a late create response does not replace the work selected afterwards', async () => {
  let current = 'A';
  const creating = gate();
  const open = vi.fn(async (id: string) => {
    current = id;
  });
  const nav = createWorkNavigation({
    getWork: () => current,
    open,
    create: async () => {
      await creating.wait;
      return row('new');
    },
    lists: vi.fn(),
  });
  const created = nav.newWork();
  await nav.openWork('chosen');
  creating.release();
  await created;
  expect(open.mock.calls).toEqual([['chosen']]);
});

it('182: a failed switch rejects its caller but releases the next choice', async () => {
  const started = gate(),
    saving = gate();
  const open = vi.fn(async (id: string) => {
    if (id === 'B') {
      started.release();
      await saving.wait;
      throw Error('背景儲存失敗');
    }
  });
  const nav = createWorkNavigation({ getWork: () => 'A', open, create: vi.fn(), lists: vi.fn() });
  const failed = expect(nav.openWork('B')).rejects.toThrow('背景儲存失敗');
  await started.wait;
  const last = nav.openWork('C');
  saving.release();
  await Promise.all([failed, last]);
  expect(open.mock.calls).toEqual([['B'], ['C']]);
});

it.each(['capture', 'upload'])('183: reports a cover %s failure and still loads the target work', async (step) => {
  const notify = vi.fn();
  const cover = () => {
    if (step === 'capture') throw Error(step);
    return Promise.reject(Error(step));
  };
  const load = vi.fn();
  const nav = createWorkNavigation({
    getWork: () => 'A',
    open: async (id) => {
      await saveCoverSafely(cover, notify);
      load(id);
    },
    create: vi.fn(),
    lists: vi.fn(),
  });
  await nav.openWork('B');
  expect(notify.mock.calls).toEqual([[`作品封面儲存失敗：${step}`]]);
  expect(load.mock.calls).toEqual([['B']]);
});
