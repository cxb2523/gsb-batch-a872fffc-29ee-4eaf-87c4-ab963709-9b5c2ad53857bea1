import { afterEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_DISPLAY_SETTINGS,
  mergeSettings,
  type InputOverrides,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';
import { item, version, work } from '../src/api/fixtures';

const id = '0'.repeat(26);
const json = (value: unknown, status = 200) => Response.json(value, { status });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('185: an unloaded switch waits for a valid GET; failure allows a retry and does not send a PATCH based on defaults', async () => {
  const { toggleSnap } = await import('../src/api/snapSettings');
  const { api } = await import('../src/api/client');
  const fetch = vi.fn().mockResolvedValueOnce(json({ reason: 'offline' }, 503));
  vi.stubGlobal('fetch', fetch);
  await expect(toggleSnap('grid')).rejects.toThrow('請重試');
  expect(fetch.mock.calls.map(([, o]) => o.method)).toEqual(['GET']);
  const loading = deferred<Response>();
  fetch
    .mockReturnValueOnce(loading.promise)
    .mockResolvedValueOnce(json({ new_mark: 'click', snap: { guides: false, grid: false } }));
  const initial = api('getSettings', {}),
    saved = toggleSnap('grid');
  await Promise.resolve();
  expect(fetch.mock.calls.map(([, o]) => o.method)).toEqual(['GET', 'GET']);
  loading.resolve(json({ new_mark: 'click', snap: { guides: false, grid: true } }));
  await Promise.all([initial, saved]);
  expect(fetch.mock.calls.map(([, o]) => o.method)).toEqual(['GET', 'GET', 'PATCH']);
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ snap: { grid: false } });
});

it('186: PATCH requests wait for the previous response to be applied; stale reads and rejected writes cannot roll the stores back', async () => {
  const { api } = await import('../src/api/client'),
    { useInputs } = await import('../src/input/store');
  const { useSnapSettings } = await import('../src/api/snapState');
  const get = deferred<Response>(),
    first = deferred<Response>(),
    second = deferred<Response>();
  const fetch = vi
    .fn()
    .mockReturnValueOnce(get.promise)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  vi.stubGlobal('fetch', fetch);
  const read = api('getSettings', {});
  const a = api('patchSettings', { body: { inputs: { undo: [] } } });
  const b = api('patchSettings', { body: { snap: { grid: true } } });
  await Promise.resolve();
  expect(fetch.mock.calls.map(([, o]) => o.method)).toEqual(['GET', 'PATCH']);
  first.resolve(json({ new_mark: 'click', inputs: { undo: [] } }));
  await a;
  expect(useInputs.getState().inputs).toEqual({ undo: [] });
  expect(fetch).toHaveBeenCalledTimes(3);
  second.resolve(json({ new_mark: 'click', inputs: { undo: [] }, snap: { guides: false, grid: true } }));
  await b;
  get.resolve(json({ new_mark: 'seen' }));
  await read;
  expect(useInputs.getState().inputs).toEqual({ undo: [] });
  expect(useSnapSettings.getState()).toEqual({ guides: false, grid: true });
  fetch
    .mockResolvedValueOnce(json({ reason: 'bad' }, 400))
    .mockResolvedValueOnce(json({ new_mark: 'seen', inputs: { redo: [] } }));
  const bad = api('patchSettings', { body: { new_mark: 'seen' } }),
    good = api('patchSettings', { body: { inputs: { redo: [], undo: null } } });
  await expect(bad).rejects.toThrow('bad');
  expect((await good).new_mark).toBe('seen');
  expect(useInputs.getState().inputs).toEqual({ redo: [] });
});

it('198: each tab sends only changed/removed actions from its own edit baseline, even with another settings response pending', async () => {
  const savedBinding = { type: 'key' as const, key: 'KeyJ', shift: false, ctrl: true, meta: false, alt: false };
  let settings: ResponseOf<'patchSettings'> = {
    ...DEFAULT_DISPLAY_SETTINGS,
    new_mark: 'click',
    inputs: { future: [savedBinding], download: [savedBinding], undo: [] },
  };
  const sent: RequestOf<'patchSettings'>['body'][] = [];
  const hold = deferred<void>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_: string, options: RequestInit) => {
      if (options.method === 'PATCH') {
        const patch = JSON.parse(String(options.body));
        sent.push(patch);
        if (patch.snap) await hold.promise;
        settings = mergeSettings(settings, patch);
      }
      return json(settings);
    }),
  );
  const a = await import('../src/api/client');
  const base = (await a.api('getSettings', {})).inputs!;
  vi.resetModules();
  const b = await import('../src/api/client');
  await b.api('getSettings', {});
  // A changes a shortcut. B's unrelated, in-flight snap response will include A's edit.
  await a.saveInputOverrides({ download: base.download, undo: base.undo, duplicate: [] });
  const earlier = b.api('patchSettings', { body: { snap: { grid: true } } });
  const next: InputOverrides = { undo: [savedBinding] }; // B restores Download and changes Undo, from its older view.
  const edited = b.saveInputOverrides(next);
  hold.resolve();
  await Promise.all([earlier, edited]);
  expect(sent).toEqual([
    { inputs: { duplicate: [] } },
    { snap: { grid: true } },
    { inputs: { download: null, undo: [savedBinding] } },
  ]);
  expect(settings.inputs).toEqual({ future: [savedBinding], duplicate: [], undo: [savedBinding] });
  await b.saveInputOverrides({ duplicate: [], undo: [{ ...savedBinding }] });
  expect(sent).toHaveLength(3); // No change means no write.
});

it.for(['file', 'clipboard'])(
  '177: each %s uses one multipart POST with the world coordinates and original file',
  async (kind) => {
    const { uploadFile } = await import('../src/api/client');
    const row = item(id, 'a0'),
      v = version(row, 'a'.repeat(64));
    const fetch = vi.fn(async (_: string, _options: RequestInit) => json({ item: row, version: v }));
    vi.stubGlobal('fetch', fetch);
    const file = new File(['# content'], 'art.md', { type: 'text/markdown' });
    await uploadFile(id, file, kind === 'clipboard', { x: 0, y: -1.25 });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/works/${id}/upload`, {
      method: 'POST',
      body: expect.any(FormData),
    });
    const form = fetch.mock.calls[0][1].body as FormData;
    expect([form.get('kind'), form.get('x'), form.get('y')]).toEqual([kind, '0', '-1.25']);
    expect(await (form.get('bytes') as File).text()).toBe('# content');
  },
);

it('177/224: the display mock accepts the same positioned empty Markdown upload contract', async () => {
  vi.stubGlobal('location', { search: '' });
  const { dispatch } = await import('../src/api/mock');
  const [w] = (await dispatch('listWorks', {})) as ResponseOf<'listWorks'>;
  const result = await dispatch('upload', {
    params: { id: w.id },
    body: { kind: 'file', name: 'a.md', mime: 'text/markdown', bytes: new Uint8Array(), x: -6, y: 4 },
  });
  expect(result).toMatchObject({
    item: { x: -6, y: 4, kind: 'html' },
    version: { media_json: { format: 'markdown' } },
  });
});

it('225: Duplicate sends the selected source version ID instead of its poster SHA', async () => {
  const { duplicate } = await import('../src/canvas/actions');
  const w = work('畫面'),
    row = item(w.id, 'a0'),
    v = version(row, 'a'.repeat(64));
  const source = { ...row, current_version_id: v.id, current_version: { ...v, poster_sha: 'b'.repeat(64) } };
  const created = item(w.id, 'a1');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(json(created))
    .mockResolvedValueOnce(json(version(created, v.blob_sha)));
  vi.stubGlobal('fetch', fetch);
  await duplicate(
    { work: w, items: [source], permissions: [], seq: 0, agents: [], sessions: [], threads: [], layers: [] },
    source,
  );
  const body = JSON.parse(fetch.mock.calls[1][1].body);
  expect(body.copy_from_version_id).toBe(v.id);
  expect(body).not.toHaveProperty('poster_sha');
});

it('226: revision conflicts prompt another operation; state conflicts display their specific reason for both single and batch updates', async () => {
  const { api } = await import('../src/api/client'),
    row = item(id, 'a0');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const action of ['patchItem', 'moveItems', 'archiveItems'] as const) {
    const single = action === 'patchItem';
    const rev = { item_id: row.id, rev: row.rev };
    const request = () =>
      action === 'patchItem'
        ? api(action, { params: { id, item_id: row.id }, body: { rev: row.rev, x: 42 } })
        : action === 'moveItems'
          ? api(action, { params: { id }, body: { items: [{ ...rev, x: 1, y: 2 }] } })
          : api(action, { params: { id }, body: { items: [rev] } });
    const latest = single ? row : [row];
    fetch.mockResolvedValueOnce(json({ latest }, 409)).mockResolvedValueOnce(json({ reason: '請先還原物件' }, 409));
    await expect(request()).rejects.toMatchObject({ message: '資料已變更，請重新操作', ...(single ? {} : { latest }) });
    await expect(request()).rejects.toMatchObject({ message: '請先還原物件', latest: undefined });
  }
});
