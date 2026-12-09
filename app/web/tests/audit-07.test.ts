import { expect, it, vi } from 'vitest';
import type { ResponseOf, ThreadSummary } from '@sakkan/shared';
import { message as user, threadSummary } from '../../shared/tests/fixtures.js';
import { useThread } from '../src/comments/useThread';
import { api } from '../src/api/client';

type Detail = ResponseOf<'getThread'>;
const ui = vi.hoisted(() => ({
  state: { detail: null as Detail | null, revision: 1 },
  loaded: { current: -1 },
  effects: [] as (() => void)[],
}));
vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useEffect: (effect: () => void) => ui.effects.push(effect),
  useRef: () => ui.loaded,
}));
vi.mock('../src/comments/state', () => ({
  useComments: Object.assign(<T>(select: (s: typeof ui.state) => T) => select(ui.state), {
    setState: (v: Partial<typeof ui.state>) => Object.assign(ui.state, v),
  }),
}));
vi.mock('../src/api/workspace', () => ({ run: (fn: () => Promise<unknown>) => fn() }));
vi.mock('../src/api/client', () => ({ api: vi.fn() }));

it('160: the read acknowledgment names the latest displayed agent reply, not the trailing user message', async () => {
  const t: ThreadSummary = { ...threadSummary, unread: true };
  const reply = { ...user, role: 'agent' as const, status: null, claimed_at: null };
  const detail: Detail = {
    thread: t,
    permissions: [],
    archived_items: [],
    messages: [
      { message: { ...reply, id: 'old' }, selections: [] },
      { message: { ...reply, id: 'seen' }, selections: [] },
      { message: user, selections: [] },
    ],
  };
  vi.mocked(api).mockResolvedValueOnce(detail);
  expect(useThread(t)).toBeNull();
  ui.effects.splice(0).forEach((effect) => effect());
  await Promise.resolve();
  expect(api).toHaveBeenCalledOnce();
  expect(useThread(t)).toBe(detail);
  // Only the read effect's dependencies changed on this second render (the GET completed).
  ui.effects.at(-1)!();
  expect(api).toHaveBeenLastCalledWith('patchThread', {
    params: { id: t.work_id, thread_id: t.id },
    body: { unread: false, seen_reply_id: 'seen' },
  });
});
