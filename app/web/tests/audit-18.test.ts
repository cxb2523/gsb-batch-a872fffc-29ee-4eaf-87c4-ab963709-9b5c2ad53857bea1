import { createElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StateCreator } from 'zustand';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThreadSummary } from '@sakkan/shared';
import { agent, session, threadSummary } from '../../shared/tests/fixtures';
import { api } from '../src/api/client';
import { newSession, postMessage } from '../src/api/discussion';
import { work } from '../src/api/fixtures';
import { useSpace } from '../src/api/workspace';
import type { Point, Scene } from '../src/canvas/geometry';
import { captureSelections } from '../src/comments/capture';
import { revealThread } from '../src/comments/collapse';
import { Composer } from '../src/comments/Composer';
import { CommentInput } from '../src/comments/Input';
import type { Mark, Target } from '../src/comments/model';
import { useReplies } from '../src/comments/replyDraft';
import { sendDraft } from '../src/comments/sendDraft';
import { beginDraft, editDraft, resetComments, switchCommentWork, useComments } from '../src/comments/state';
import { ThreadCard } from '../src/comments/Thread';
import { useAgentMenu } from '../src/comments/useAgentMenu';
import { useThreadList } from '../src/comments/useThreadList';

const ui = vi.hoisted(() => ({
  layouts: [] as Array<() => void>,
  pan: vi.fn<(point: Point, done: () => void) => void>(),
  cancel: vi.fn(),
}));
vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useLayoutEffect: (fn: () => void) => ui.layouts.push(fn),
}));
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  return {
    create: <T>(init: StateCreator<T>) => {
      const store = createStore(init);
      return Object.assign(<U>(select: (s: T) => U) => select(store.getState()), store);
    },
  };
});
vi.mock('../src/api/client', () => ({ api: vi.fn() }));
vi.mock('../src/api/discussion', () => ({ recentSession: () => null, newSession: vi.fn(), postMessage: vi.fn() }));
vi.mock('../src/comments/capture', () => ({ captureSelections: vi.fn() }));
vi.mock('../src/comments/collapse', () => ({ revealThread: vi.fn() }));
vi.mock('../src/canvas/usePanTo', () => ({ usePanTo: () => ({ pan: ui.pan, cancel: ui.cancel }) }));
vi.mock('../src/canvas/Editor', () => ({ Editor: () => null }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
// Obtain the real event handlers without mounting a canvas or opening a server.
function render<T>(read: () => T): T {
  let result!: T;
  renderToStaticMarkup(
    createElement(() => {
      result = read();
      return null;
    }),
  );
  return result;
}
const scene: Scene = {
  work: work('原作'),
  agents: [agent],
  sessions: [session],
  permissions: [],
  items: [],
  layers: [],
  threads: [],
  seq: 0,
};
const copy = { ...scene, work: work('副本') };
const point = { x: 12, y: -21 };
const mark: Mark = { kind: 'area', world_rect_json: { ...point, w: 20, h: 9 } };
const drawing = { groups: [], tiles: [], strokes: new Map(), stacks: new Map(), badges: new Map(), agents: [] };
const target = { agentId: agent.id, sessionId: session.id };
const comments = useComments.getState;
function compose(text: string, recipient: Target = target, marks: Mark[] = []) {
  const active = useSpace.getState().scene!;
  beginDraft(active, point, marks, false);
  useComments.setState({ picking: false }); // Simulate choosing a recipient, after installed-agent discovery.
  editDraft({ text, target: recipient });
}
function open(next: Scene) {
  switchCommentWork(next.work.id);
  useSpace.setState({ scene: next });
}
beforeEach(() => {
  resetComments();
  useSpace.setState({ scene });
  useReplies.setState({}, true);
  vi.resetAllMocks();
  vi.mocked(captureSelections).mockResolvedValue([]);
  ui.layouts.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  { agentId: agent.id, sessionId: 'another-session' },
  { agentId: 'another-agent', sessionId: null },
])('153: changing the recipient to $agentId / $sessionId invalidates the failed request', async (next) => {
  compose('請修改');
  vi.mocked(postMessage).mockRejectedValueOnce(Error('offline'));
  await expect(sendDraft([], drawing)).rejects.toThrow('offline');
  const oldKey = comments().draft!.pending!.body.client_key;
  editDraft({ target: next });
  expect(comments().draft?.pending).toBeUndefined();
  vi.mocked(newSession).mockResolvedValueOnce({ ...session, id: 'created', agent_id: next.agentId });
  await sendDraft([], drawing);
  expect(postMessage).toHaveBeenLastCalledWith(
    scene.work.id,
    expect.objectContaining({ session_id: next.sessionId ?? 'created' }),
  );
  expect(vi.mocked(postMessage).mock.calls[1][1].client_key).not.toBe(oldKey);
  if (!next.sessionId) expect(newSession).toHaveBeenCalledExactlyOnceWith(scene.work.id, next.agentId, undefined);
});

it('153: an acknowledgement cannot consume a draft redirected during the POST', async () => {
  compose('重選');
  const ack = deferred<void>();
  vi.mocked(postMessage).mockReturnValueOnce(ack.promise);
  const old = sendDraft([], drawing);
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
  editDraft({ target: { ...target, sessionId: 'B' } });
  const nextAck = deferred<void>();
  vi.mocked(postMessage).mockReturnValueOnce(nextAck.promise);
  const next = sendDraft([], drawing);
  ack.resolve();
  await old;
  expect(comments()).toMatchObject({ sending: true, draft: { text: '重選', target: { sessionId: 'B' } } });
  nextAck.resolve();
  await next;
  expect(comments().draft).toBeNull();
});

function inputIn(node: ReactNode): ReactElement<ComponentProps<typeof CommentInput>> | undefined {
  if (Array.isArray(node)) return node.map(inputIn).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return;
  if (node.type === CommentInput) return node as ReactElement<ComponentProps<typeof CommentInput>>;
  return inputIn(node.props.children);
}
const card = (t: ThreadSummary) =>
  render(
    () =>
      inputIn(
        ThreadCard({
          t,
          scene,
          agent,
          view: { ...point, scale: 1 },
          size: { width: 1000, height: 800 },
          bubble: mark.world_rect_json,
        }),
      )!.props,
  );
it('154/D15: original and copy cards never share text, busy state, retry keys or late acknowledgements', async () => {
  const a = { ...threadSummary, work_id: scene.work.id },
    b = { ...a, work_id: copy.work.id };
  card(a).onChange('原作回覆');
  vi.mocked(postMessage).mockRejectedValueOnce(Error('offline'));
  await expect(card(a).onSend()).rejects.toThrow('offline');
  expect(card(b).value).toBe('');
  const requestA = vi.mocked(postMessage).mock.calls[0][1];
  const ack = deferred<void>();
  vi.mocked(postMessage).mockReturnValueOnce(ack.promise);
  const retry = card(a).onSend();
  expect(postMessage).toHaveBeenLastCalledWith(a.work_id, requestA);
  expect(card(b).disabledReason).toBeUndefined();
  card(b).onChange('副本回覆');
  await card(b).onSend();
  expect(postMessage).toHaveBeenLastCalledWith(
    b.work_id,
    expect.objectContaining({ session_id: a.session_id, text: '副本回覆', keep_anchor: true }),
  );
  expect(vi.mocked(postMessage).mock.calls[2][1].client_key).not.toBe(requestA.client_key);
  expect(requestA.keep_anchor).toBe(true);
  card(b).onChange('副本的新稿');
  card(a).onChange('原作回覆後記');
  ack.resolve();
  await retry;
  expect(card(a).value).toBe('後記');
  expect(card(b).value).toBe('副本的新稿');
});

it.each(['reopen', 'new area', 'replacement text'] as const)(
  '156: lost POST followed by hide and %s',
  async (change) => {
    compose('原文', target, [mark]);
    vi.mocked(postMessage).mockRejectedValueOnce(Error('lost response'));
    await expect(sendDraft([mark], drawing)).rejects.toThrow('lost response');
    const first = vi.mocked(postMessage).mock.calls[0][1];
    useComments.setState({ hidden: true });
    const selected = { ...mark, world_rect_json: { ...mark.world_rect_json, x: change === 'new area' ? 90 : point.x } };
    beginDraft(scene, point, [selected], false);
    editDraft({ text: change === 'replacement text' ? '另一則' : '原文' });
    await sendDraft([selected], drawing);
    const second = vi.mocked(postMessage).mock.calls[1][1];
    if (change === 'reopen') {
      expect(second).toEqual(first);
      expect(captureSelections).toHaveBeenCalledOnce();
    } else {
      expect(second.client_key).not.toBe(first.client_key);
      expect(second).toMatchObject(change === 'new area' ? { anchor_x: 110 } : { text: '另一則' });
    }
    expect(comments().draft).toBeNull();
  },
);

it.each([true, false])(
  '157: only the last recipient choice takes effect (explicit re-selection=%s)',
  async (chooseAgain) => {
    compose('收件人');
    useComments.setState({ menu: true });
    const response = deferred<typeof agent>();
    vi.mocked(api).mockReturnValueOnce(response.promise);
    const menu = render(() => useAgentMenu(scene, false));
    menu.create({ key: 'codex', kind: 'codex', name: 'Codex' });
    if (chooseAgain) {
      menu.choose({ ...target }); // Even re-selecting the original recipient is a later intent.
      useComments.setState({ menu: true });
    }
    response.resolve({ ...agent, id: 'new-agent' });
    await response.promise;
    await Promise.resolve();
    expect(comments().draft?.target).toEqual(chooseAgain ? target : { agentId: 'new-agent', sessionId: null });
    expect(comments().menu).toBe(chooseAgain);
  },
);

it.each([true, false])(
  '158: remembers the owner of an in-flight createSession (return before response=%s)',
  async (early) => {
    compose('原作', { agentId: agent.id, sessionId: null });
    const created = deferred<typeof session>();
    vi.mocked(newSession).mockReturnValueOnce(created.promise);
    const original = sendDraft([], drawing);
    await vi.waitFor(() => expect(newSession).toHaveBeenCalledOnce());
    open(copy);
    compose('副本');
    if (early) {
      open(scene);
      expect(await sendDraft([], drawing)).toBe('留言正在送出');
    }
    created.resolve({ ...session, id: 'created-once' });
    await original;
    if (!early) {
      expect(comments()).toMatchObject({ sending: false, draft: { text: '副本', target } });
      expect(postMessage).not.toHaveBeenCalled();
      open(scene);
      expect(comments()).toMatchObject({ sending: false, draft: { target: { sessionId: 'created-once' } } });
      beginDraft(scene, point, [], false);
      await sendDraft([], drawing);
    }
    expect(newSession).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      scene.work.id,
      expect.objectContaining({ text: '原作', session_id: 'created-once' }),
    );
    expect(comments().draft).toBeNull();
    open(copy);
    expect(comments().draft).toMatchObject({ text: '副本', target });
  },
);

it('158: an outstanding session in the original does not block or unlock the copy’s own send', async () => {
  const forOriginal = deferred<typeof session>(),
    forCopy = deferred<typeof session>();
  vi.mocked(newSession).mockReturnValueOnce(forOriginal.promise).mockReturnValueOnce(forCopy.promise);
  const recipient = { agentId: agent.id, sessionId: null };
  compose('原作', recipient);
  const sendingA = sendDraft([], drawing);
  await vi.waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  open(copy);
  compose('副本', recipient);
  const sendingB = sendDraft([], drawing);
  await vi.waitFor(() => expect(newSession).toHaveBeenCalledTimes(2));
  forOriginal.resolve({ ...session, id: 'original-session' });
  await sendingA;
  expect(comments()).toMatchObject({ sending: true, draft: { workId: copy.work.id, target: recipient, text: '副本' } });
  forCopy.resolve({ ...session, id: 'copy-session' });
  await sendingB;
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    copy.work.id,
    expect.objectContaining({ session_id: 'copy-session', text: '副本' }),
  );
  open(scene);
  expect(comments()).toMatchObject({
    sending: false,
    draft: { target: { sessionId: 'original-session' }, text: '原作' },
  });
});

const bubble = (x: number) => ({ getBoundingClientRect: () => ({ x, y: 2, width: 20, height: 10 }) }) as HTMLElement;
it('167: reopening the list cancels a pending reveal; late responses and pan callbacks cannot open an old card', async () => {
  const a = { ...threadSummary, work_id: scene.work.id, id: 'A', hidden: true },
    b = { ...a, id: 'B' };
  const revealed = deferred<HTMLElement | null>();
  vi.mocked(revealThread).mockReturnValueOnce(revealed.promise).mockResolvedValueOnce(bubble(20));
  const list = render(useThreadList);
  list.choose(a);
  list.show(point);
  list.choose(b);
  await vi.waitFor(() => expect(ui.pan).toHaveBeenCalledOnce());
  const [at, done] = ui.pan.mock.calls[0];
  expect(at).toEqual({ x: 30, y: 7 });
  done();
  revealed.resolve(bubble(100));
  await revealed.promise;
  expect(ui.pan).toHaveBeenCalledOnce();
  expect(comments().threadId).toBe(b.id);
  open(copy);
  done();
  expect(comments().threadId).toBeNull();
});

it('167: a new reveal on another control cancels a pan that already began', async () => {
  const a = { ...threadSummary, work_id: scene.work.id, id: 'A' },
    b = { ...a, id: 'B' };
  vi.mocked(revealThread).mockResolvedValue(bubble(0));
  const first = render(useThreadList),
    second = render(useThreadList);
  first.choose(a);
  await vi.waitFor(() => expect(ui.pan).toHaveBeenCalledOnce());
  second.choose(b);
  expect(ui.cancel).toHaveBeenCalledOnce();
  ui.pan.mock.calls[0][1]();
  expect(comments().threadId).toBeNull();
  await vi.waitFor(() => expect(ui.pan).toHaveBeenCalledTimes(2));
  ui.pan.mock.calls[1][1]();
  expect(comments().threadId).toBe('B');
});

it('171: shrinking the viewport brings the dragged composer, including its handle, back on screen', () => {
  compose('拖曳');
  editDraft({ panel: { x: 820, y: 610 } });
  const panel = { offsetWidth: 300, offsetHeight: 160 };
  const id = `composer-${comments().draft!.id}`;
  vi.stubGlobal('document', { getElementById: (key: string) => (key === id ? panel : null) });
  const resize = (width: number, height: number) => {
    render(() => Composer({ scene, view: { ...point, scale: 1 }, size: { width, height }, drawing }));
    ui.layouts.splice(0).forEach((layout) => layout());
    return comments().draft?.panel;
  };
  expect(resize(1200, 800)).toEqual({ x: 820, y: 610 });
  expect(resize(440, 340)).toEqual({ x: 140, y: 180 });
  // Even when not all of the panel fits vertically its top/handle remains reachable.
  expect(resize(320, 120)).toEqual({ x: 20, y: 0 });
});
