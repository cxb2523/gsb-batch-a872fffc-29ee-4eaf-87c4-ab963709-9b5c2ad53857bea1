import { afterEach, expect, it, vi } from 'vitest';
import { watchNewMark } from '../src/canvas/watchNewMark';
import { item, uid, work } from '../src/api/fixtures';
import { select } from '../src/api/workspace';
import { beginDraft, editDraft, escapeComments, finishDraft, resetComments, useComments } from '../src/comments/state';
import { reportPresence, operatingIds, visiblePresence } from '../src/canvas/usePresence';
import {
  historyTitle,
  loadSettings,
  openAgentView,
  toggleNotes,
  saveUserName,
  useAgentView,
  useProfile,
  uploadAvatar,
} from '../src/api/agentView';
const seen = vi.fn();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  seen.mockClear();
  resetComments();
  select(null);
  useProfile.setState(useProfile.getInitialState());
});
it('077: samples the viewport after pan/zoom even when the viewer is not operating a tile', () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', send);
  const id = uid(),
    near = { ...item(id, 'near'), x: 10, y: 5, w: 10, h: 10, rotation: 0 },
    distant = { ...near, id: uid(), x: 2010 };
  let view = { x: 0, y: 0, scale: 1 };
  const stop = reportPresence(id, [], () => visiblePresence([near, distant], [], view, { width: 200, height: 100 }));
  const body = () => JSON.parse((send.mock.lastCall as unknown as [string, RequestInit])[1].body as string);
  expect(body()).toEqual({ item_ids: [], visible_item_ids: [near.id], viewport: { x: 0, y: 0, w: 200, h: 100 } });
  view = { x: -4000, y: 0, scale: 2 };
  vi.advanceTimersByTime(2000);
  expect(body()).toEqual({ item_ids: [], visible_item_ids: [distant.id], viewport: { x: 2000, y: 0, w: 100, h: 50 } });
  stop?.();
  vi.advanceTimersByTime(2000);
  expect(send).toHaveBeenCalledTimes(2);
});
it('click mode clears only selected items; switching mode cancels the dwell', () => {
  vi.useFakeTimers();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }));
  vi.stubGlobal('window', new EventTarget());
  const stop = watchNewMark('seen', true, true, seen);
  vi.advanceTimersByTime(1499);
  stop?.();
  watchNewMark('click', false, true, seen);
  vi.advanceTimersByTime(2000);
  expect(seen).not.toHaveBeenCalled();
  watchNewMark('click', true, true, seen);
  expect(seen).toHaveBeenCalledOnce();
});
it('seen requires 1500 continuous visible foreground milliseconds', () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  watchNewMark('seen', true, false, seen);
  vi.advanceTimersByTime(2000);
  expect(seen).not.toHaveBeenCalled();
  const stop = watchNewMark('seen', false, true, seen);
  vi.advanceTimersByTime(1450);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(2000);
  expect(seen).not.toHaveBeenCalled();
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(1499);
  expect(seen).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(seen).toHaveBeenCalledOnce();
  stop?.();
});
it('PUT presence sends [] for selection alone and reports drag/resize and pen ids every 2 seconds', () => {
  vi.useFakeTimers();
  const sent = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', sent);
  const id = uid(),
    drag = uid(),
    pen = uid();
  select(uid());
  const send = (gesture: string | null, drawing: string | null) =>
    reportPresence(id, operatingIds([], gesture, drawing, id, useComments.getState()));
  const req = (ids: string[]) => expect.objectContaining({ method: 'PUT', body: JSON.stringify({ item_ids: ids }) });
  send(null, null);
  expect(sent).toHaveBeenLastCalledWith(`/api/works/${id}/presence`, req([]));
  const stop = send(drag, pen);
  expect(sent).toHaveBeenLastCalledWith(`/api/works/${id}/presence`, req([drag, pen].sort()));
  vi.advanceTimersByTime(1999);
  expect(sent).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  expect(sent).toHaveBeenCalledTimes(3);
  stop?.();
  vi.advanceTimersByTime(4000);
  expect(sent).toHaveBeenCalledTimes(3);
});
it('PUT presence includes comment images only while the composer is visible and drops them after send', () => {
  vi.useFakeTimers();
  const sent = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', sent);
  const w = work('test'),
    t = { ...item(w.id, 'a'), current_version: null };
  const scene = { work: w, items: [t], agents: [], sessions: [], threads: [], layers: [], seq: 0 };
  const mark = { kind: 'area' as const, item_id: t.id, world_rect_json: { x: 0, y: 0, w: 10, h: 10 } };
  const start = () => beginDraft(scene, { x: 0, y: 0 }, [mark, mark], false);
  const check = (ids: string[]) => {
    const stop = reportPresence(w.id, operatingIds(scene.items, null, null, w.id, useComments.getState()));
    expect(sent).toHaveBeenLastCalledWith(
      `/api/works/${w.id}/presence`,
      expect.objectContaining({ body: JSON.stringify({ item_ids: ids }) }),
    );
    stop?.();
  };
  start();
  check([]);
  useComments.setState({ picking: false });
  check([t.id]);
  useComments.setState({ hidden: true });
  check([]);
  useComments.setState({ hidden: false });
  escapeComments();
  check([]);
  start();
  useComments.setState({ picking: false });
  editDraft({ text: 'send' });
  check([t.id]);
  finishDraft(useComments.getState().draft!, 'send');
  check([]);
});
it.each([
  ['Claude Code', '給「立繪」加了 v2', 'Claude Code 給「立繪」加了 v2'],
  ['助手2', '改了位置', '助手2 改了位置'],
  ['User', '放了「立繪」', 'User 放了「立繪」'],
  ['小林', '放了「立繪」', '小林放了「立繪」'],
])('history title spaces the summary according to the last character of %s', (name, summary, title) => {
  expect(historyTitle(name, summary)).toBe(title);
});
it('does not let an older settings read overwrite a completed profile change', async () => {
  let finish!: (value: Response) => void;
  const reading = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((_path: string, request: RequestInit) =>
      request.method === 'GET'
        ? reading
        : Promise.resolve(Response.json({ new_mark: 'click', user_name: '小林', avatars: { pi: 'pi-test.png' } })),
    ),
  );
  const load = loadSettings();
  await saveUserName('小林');
  finish(Response.json({ new_mark: 'click' }));
  await load;
  expect(useProfile.getState()).toEqual({ user_name: '小林', avatars: { pi: 'pi-test.png' } });
});
it('reports an invalid upload without losing the previous avatar or blocking the next profile save', async () => {
  const before = { user_name: 'User', avatars: { user: 'user-old.png' } };
  useProfile.setState(before);
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ reason: '無法讀取頭像圖片' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ ...before, new_mark: 'click', user_name: '小林' }));
  vi.stubGlobal('fetch', send);
  await expect(uploadAvatar('user', new File(['invalid'], 'image.png'))).rejects.toThrow('無法讀取頭像圖片');
  expect(useProfile.getState()).toEqual(before);
  await saveUserName('小林');
  expect(useProfile.getState()).toEqual({ ...before, user_name: '小林' });
});
it('note visibility is per work and storage errors fall back to visible', () => {
  const values = new Map();
  vi.stubGlobal('localStorage', {
    setItem: (k: string, v: string) => values.set(k, v),
    getItem: (k: string) => values.get(k),
  });
  openAgentView('A');
  toggleNotes('A');
  openAgentView('B');
  expect(useAgentView.getState().hiddenWork).toBeNull();
  openAgentView('A');
  expect(useAgentView.getState().hiddenWork).toBe('A');
  vi.stubGlobal('localStorage', {});
  toggleNotes('A');
  openAgentView('A');
  expect(useAgentView.getState().hiddenWork).toBeNull();
});
