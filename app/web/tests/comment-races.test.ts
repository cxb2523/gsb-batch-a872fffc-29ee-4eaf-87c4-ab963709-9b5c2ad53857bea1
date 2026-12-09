import { beforeEach, expect, it, vi } from 'vitest';
import type { CanvasEvent } from '@sakkan/shared';
import { api, events } from '../src/api/client';
import { applyItems, cover, flushView, openWork, setCapture, useSpace, viewport } from '../src/api/workspace';
import { beginDraft, editDraft, resetComments, switchCommentWork, useComments } from '../src/comments/state';
import { sendDraft } from '../src/comments/sendDraft';
import { item, work } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';
vi.mock('../src/api/client', () => ({ api: vi.fn(), events: vi.fn() }));
vi.mock('../src/comments/capture', () => ({ captureSelections: async () => [] }));
const scene: Scene = { work: work('A'), agents: [], sessions: [], items: [], threads: [], layers: [], seq: 1 };
function compose(text: string) {
  beginDraft(scene, { x: 0, y: 0 }, [], false);
  useComments.setState({ picking: false }); // recipient chosen
  editDraft({ text, target: { agentId: 'a', sessionId: 's' } });
}
const drawing = { tiles: [], strokes: new Map(), agents: [], badges: new Map() };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  resetComments();
  useSpace.setState({ scene });
});
it('reopens a hidden draft at the release point, retaining its text and recipient but not the old dragged position', () => {
  compose('打到一半');
  editDraft({ panel: { x: 120, y: 30 } });
  useComments.setState({ hidden: true });
  beginDraft(scene, { x: 200, y: 150 }, [], false);
  expect(useComments.getState().draft).toMatchObject({
    text: '打到一半',
    target: { agentId: 'a', sessionId: 's' },
    panel: undefined,
  });
});
it('keeps text typed while sending the composer', async () => {
  compose('送出');
  const sending = sendDraft([], drawing);
  editDraft({ text: '送出保留' });
  await sending;
  expect(useComments.getState().draft?.text).toBe('保留');
});
it('does not clear a new draft when an old request returns to the same work', async () => {
  compose('舊');
  const result = Promise.withResolvers<never>();
  vi.mocked(api).mockReturnValue(result.promise);
  const sending = sendDraft([], drawing);
  await vi.waitFor(() => expect(api).toHaveBeenCalled());
  resetComments();
  compose('新');
  result.resolve(undefined as never);
  await sending;
  expect(useComments.getState().draft?.text).toBe('新');
});
it('keeps a hidden draft per work but drops a saved draft if its pending send succeeds elsewhere', async () => {
  compose('保留');
  switchCommentWork('B');
  expect(useComments.getState().draft).toBeNull();
  switchCommentWork(scene.work.id);
  expect(useComments.getState()).toMatchObject({ hidden: true, draft: { text: '保留' } });
  const result = Promise.withResolvers<never>();
  vi.mocked(api).mockReturnValue(result.promise);
  const sending = sendDraft([], drawing);
  await vi.waitFor(() => expect(api).toHaveBeenCalled());
  switchCommentWork('B');
  result.resolve(undefined as never);
  await sending;
  switchCommentWork(scene.work.id);
  expect(useComments.getState().draft).toBeNull();
});
it.each([false, true])(
  'retains drafts through viewport save, cover, thread update, reconnect and work switch (hidden=%s)',
  async (hidden) => {
    useSpace.setState({ scene: null });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.mocked(events).mockReturnValue(() => {});
    const other = { ...scene, work: work('B') };
    vi.mocked(api).mockImplementation(
      async (k, request) =>
        (k === 'getWork'
          ? 'params' in request && request.params.id === other.work.id
            ? other
            : { ...scene, seq: 10 }
          : []) as never,
    );
    await openWork(scene.work.id);
    compose('保留');
    useComments.setState({ hidden });
    const check = () =>
      expect(useComments.getState()).toMatchObject({
        hidden,
        draft: { text: '保留', target: { agentId: 'a', sessionId: 's' } },
      });
    const receive = vi.mocked(events).mock.calls[0][2];
    const view = { x: 80, y: -12, scale: 2 };
    viewport(view);
    await flushView();
    expect(api).toHaveBeenCalledWith(
      'patchWork',
      { params: { id: scene.work.id }, body: { viewport_json: view } },
      true,
    );
    receive({ type: 'work.updated', seq: 11, payload: { ...scene.work, viewport_json: view } });
    check();
    setCapture(() => 'data:image/png;base64,AA==');
    try {
      await cover();
    } finally {
      setCapture(null);
    }
    expect(vi.mocked(api).mock.calls.some(([k]) => k === 'putCover')).toBe(true);
    check();
    receive({ type: 'thread.updated', seq: 12, payload: { id: 't' } } as CanvasEvent);
    check();
    receive({ type: 'snapshot.reset', seq: 13, payload: {} });
    await vi.waitFor(() => expect(useSpace.getState().scene?.seq).toBe(10));
    check();
    await openWork(other.work.id);
    await openWork(scene.work.id);
    expect(useComments.getState()).toMatchObject({ hidden: true, draft: { text: '保留' } });
  },
);
it('applies reset snapshot then replays events received during fetch', async () => {
  useSpace.setState({ scene: null });
  vi.mocked(api).mockImplementation(async (k) => (k === 'getWork' ? scene : []) as never);
  await openWork(scene.work.id);
  const receive = vi.mocked(events).mock.calls[0][2];
  const result = Promise.withResolvers<never>();
  vi.mocked(api).mockReturnValue(result.promise);
  receive({ type: 'snapshot.reset', seq: 10, payload: {} });
  receive({ type: 'agent.updated', seq: 11, payload: { id: 'b' } } as CanvasEvent);
  result.resolve({ ...scene, agents: [{ id: 'a' }], seq: 10 } as never);
  await vi.waitFor(() => expect(useSpace.getState().scene?.agents.map((a) => a.id)).toEqual(['a', 'b']));
  receive({ type: 'agent.updated', seq: 10, payload: { id: 'stale' } } as CanvasEvent);
  expect(useSpace.getState().scene?.agents.map((a) => a.id)).toEqual(['a', 'b']);
  expect(useSpace.getState().scene?.seq).toBe(11);
});
it('batches same-version changes without restoring cleared marks or reordering SSE events', async () => {
  useSpace.setState({ scene: null });
  const a = item(scene.work.id, 'a'),
    b = item(scene.work.id, 'b');
  const initial = { ...a, new_by: `agent:${b.id}` as const, new_at: a.updated_at };
  vi.mocked(api).mockImplementation(
    async (k) =>
      (k === 'getWork' ? { ...scene, items: [initial, b].map((t) => ({ ...t, current_version: null })) } : []) as never,
  );
  const frames = new Map<number, FrameRequestCallback>();
  let counter = 0;
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (frames.set(++counter, fn), counter));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  await openWork(scene.work.id);
  const receive = vi.mocked(events).mock.calls[0][2];
  const dirty = useSpace.getState().dirty;
  const moved = { ...initial, x: 10, rev: 1 };
  receive({ type: 'item.updated', seq: 2, payload: moved });
  receive({ type: 'item.updated', seq: 3, payload: { ...b, x: 20, rev: 1 } });
  receive({ type: 'item.updated', seq: 4, payload: { ...moved, new_by: null, new_at: null } });
  expect(frames.size).toBe(1);
  expect(useSpace.getState().scene?.seq).toBe(1);
  receive({ type: 'work.updated', seq: 5, payload: { ...scene.work, title: '後續事件' } });
  expect(frames.size).toBe(0);
  expect(useSpace.getState()).toMatchObject({
    dirty: dirty + 1,
    scene: { seq: 5, work: { title: '後續事件' }, items: [{ x: 10, new_by: null }, { x: 20 }] },
  });
  applyItems([moved]);
  expect(useSpace.getState().scene?.items[0].new_by).toBeNull();
  vi.unstubAllGlobals();
});
it('removes a deleted selection with a notice and does not post a text-only draft', async () => {
  compose('山稜');
  const mark = { kind: 'element' as const, item_id: 'gone', world_rect_json: { x: 0, y: 0, w: 1, h: 1 } };
  editDraft({ marks: [mark] });
  await sendDraft([mark], drawing);
  expect(api).not.toHaveBeenCalled();
  expect(useComments.getState().draft).toMatchObject({ marks: [], text: '山稜' });
  expect(useSpace.getState().notice?.text).toContain('這張圖已刪除');
});
it('a lost response resends the original ULID without consuming later edits', async () => {
  compose('原文');
  vi.mocked(api).mockRejectedValueOnce(Error('network'));
  await expect(sendDraft([], drawing)).rejects.toThrow('network');
  editDraft({ text: '原文後記' });
  await sendDraft([], drawing);
  expect(api).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api).mock.calls[0]).toEqual(vi.mocked(api).mock.calls[1]);
  expect(useComments.getState().draft?.text).toBe('後記');
});
it('ignores storage failures after the server accepts the message', async () => {
  compose('送出');
  vi.stubGlobal('localStorage', {
    setItem() {
      throw Error('quota');
    },
  });
  await expect(sendDraft([], drawing)).resolves.toBeUndefined();
  expect(useComments.getState().draft).toBeNull();
});
