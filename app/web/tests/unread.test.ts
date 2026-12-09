import { expect, it, vi } from 'vitest';
import type { ThreadSummary } from '@sakkan/shared';
const effects = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useEffect: (fn: () => void) => effects.push(fn),
  useState: (x: unknown) => [x, vi.fn()],
  useRef: (x: unknown) => ({ current: x }),
}));
vi.mock('../src/api/client', () => ({
  api: vi.fn(async () => {
    throw Error('offline');
  }),
}));
vi.mock('../src/comments/state', () => ({ useComments: (select: Function) => select({ detail: null, revision: 0 }) }));
vi.mock('../src/api/workspace', () => ({ run: (fn: () => Promise<unknown>) => void fn().catch(() => {}) }));
import { api } from '../src/api/client';
import { useThread } from '../src/comments/useThread';
it('does not acknowledge unread on an empty render or failed GET', async () => {
  useThread({ work_id: 'w', id: 't', unread: true } as ThreadSummary);
  effects.forEach((fn) => fn());
  await Promise.resolve();
  expect(vi.mocked(api).mock.calls.map(([key]) => key)).toEqual(['getThread']);
});
