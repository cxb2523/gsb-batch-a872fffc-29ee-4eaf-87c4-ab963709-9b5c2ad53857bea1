import { isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Agent, Session, ThreadSummary } from '@sakkan/shared';
import { api } from '../src/api/client';
import { commentEvent } from '../src/api/commentEvents';
import { useSpace } from '../src/api/workspace';
import type { Scene } from '../src/canvas/geometry';
import { CollapseButton } from '../src/comments/CollapseButton';
import { Bubbles } from '../src/comments/Bubbles';
import { collapseThread, revealThread } from '../src/comments/collapse';
import { useComments } from '../src/comments/state';
import { ThreadRow } from '../src/comments/ThreadList';

vi.mock('../src/api/client', () => ({ api: vi.fn() }));
vi.mock('../src/comments/Bubble', () => ({
  Bubble: ({ thread }: { thread: ThreadSummary }) => <i data-bubble={thread.id} />,
}));
vi.mock('../src/comments/AgentMenu', () => ({ Avatar: () => <span className="avatar" /> }));

const stamp = (n: number) => `2026-11-26T00:00:0${n}.000Z`;
const thread = {
  id: 'thread-1',
  work_id: 'work-1',
  session_id: 'session-1',
  agent_id: 'agent-1',
  hidden: false,
  updated_at: stamp(1),
  last_message: { role: 'agent', text: '好了', created_at: stamp(1) },
} as ThreadSummary;
const other = { ...thread, id: 'thread-2', session_id: 'session-2', hidden: true };
const agent = { id: 'agent-1', name: '畫師', kind: 'pi' } as Agent;
const session = { id: 'session-1', title: '立繪' } as Session;
const sceneWith = (...threads: ThreadSummary[]) =>
  ({ work: { id: 'work-1' }, threads, agents: [agent], sessions: [session] }) as unknown as Scene;
const saved = (hidden: boolean) => ({ ...thread, hidden, updated_at: stamp(2) });

beforeEach(() => {
  vi.mocked(api).mockImplementation(async (_name, input) => ({
    ...saved((input as { body: { hidden: boolean } }).body.hidden),
  }));
  useSpace.setState({ scene: sceneWith(thread, other), notice: null });
  useComments.setState({ threadId: null, detail: null });
});
afterEach(() => {
  vi.mocked(api).mockReset();
  vi.unstubAllGlobals();
});

it('draws no bubble for a collapsed thread', () => {
  const html = renderToStaticMarkup(
    <Bubbles scene={sceneWith(thread, other)} view={{ x: 0, y: 0, scale: 1 }} size={{ width: 800, height: 600 }} />,
  );
  expect(html).toContain('data-bubble="thread-1"');
  expect(html).not.toContain('thread-2');
});

it('collapsing sends hidden true, closes an open card and shows the undo pill', async () => {
  useComments.setState({ threadId: thread.id });
  await collapseThread(thread);
  expect(api).toHaveBeenCalledWith('patchThread', {
    params: { id: 'work-1', thread_id: 'thread-1' },
    body: { hidden: true },
  });
  expect(useComments.getState().threadId).toBeNull();
  expect(useSpace.getState().scene?.threads.find((t) => t.id === thread.id)?.hidden).toBe(true);
  expect(useSpace.getState().notice).toMatchObject({ text: '已收起氣泡', label: '復原' });
});

it('the undo pill button sends hidden false and clears the pill', async () => {
  await collapseThread(thread);
  vi.mocked(api).mockClear();
  useSpace.getState().notice?.action?.();
  await vi.waitFor(() => expect(api).toHaveBeenCalledOnce());
  expect(api).toHaveBeenCalledWith('patchThread', {
    params: { id: 'work-1', thread_id: 'thread-1' },
    body: { hidden: false },
  });
  expect(useSpace.getState().notice).toBeNull();
  await vi.waitFor(() => expect(useSpace.getState().scene?.threads[0].hidden).toBe(false));
});

it('the collapse button keeps the click and press away from the bubble', () => {
  const button = CollapseButton({ thread, height: 38 }) as ReactElement<{
    onClick: (e: unknown) => void;
    onPointerDown: (e: unknown) => void;
    style: { left: number; top: number };
  }>;
  expect(isValidElement(button)).toBe(true);
  expect(button.props.style).toEqual({ left: -6, top: -44 });
  const event = { stopPropagation: vi.fn() };
  button.props.onPointerDown(event);
  button.props.onClick(event);
  expect(event.stopPropagation).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith('patchThread', expect.objectContaining({ body: { hidden: true } }));
});

it('lists a collapsed thread with an EyeOff mark and passes the row on click', () => {
  const choose = vi.fn();
  const mark = (t: ThreadSummary) =>
    renderToStaticMarkup(<ThreadRow thread={t} agent={agent} session={session} choose={choose} />);
  expect(mark(other)).toContain('aria-label="氣泡已收起"');
  expect(mark(thread)).not.toContain('氣泡已收起');
  const row = ThreadRow({ thread: other, agent, session, choose }) as ReactElement<{ onClick: () => void }>;
  row.props.onClick();
  expect(choose).toHaveBeenCalledWith(other);
});

it('puts a collapsed thread back before looking for its bubble', async () => {
  const order: string[] = [];
  vi.mocked(api).mockImplementation(async () => {
    order.push('patch');
    return saved(false);
  });
  const bubble = {};
  vi.stubGlobal('document', {
    querySelector: () => {
      order.push('look');
      return bubble;
    },
  });
  expect(await revealThread(other)).toBe(bubble);
  expect(order).toEqual(['patch', 'look']);
  expect(api).toHaveBeenCalledWith('patchThread', {
    params: { id: 'work-1', thread_id: 'thread-2' },
    body: { hidden: false },
  });
  order.length = 0;
  await revealThread(thread);
  expect(order).toEqual(['look']);
});

it('closes the open card when the server reports its thread collapsed', () => {
  useComments.setState({ threadId: thread.id });
  commentEvent(sceneWith(thread), { seq: 1, type: 'thread.updated', payload: { ...thread, hidden: true } });
  expect(useComments.getState().threadId).toBeNull();
});
