import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Agent, Session } from '@sakkan/shared';
import { api } from '../src/api/client';
import { work } from '../src/api/fixtures';
import type { Scene } from '../src/canvas/geometry';
import { ModelPicker, ModelTag } from '../src/comments/ModelPicker';

const mock = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  slots: [] as unknown[],
  next: 0,
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (effect: () => void | (() => void)) => mock.effects.push(effect),
  // State survives between renders of the same hook position, like a mounted component's.
  useState: <T,>(initial: T | (() => T)) => {
    const at = mock.next++;
    if (!(at in mock.slots)) mock.slots[at] = typeof initial === 'function' ? (initial as () => T)() : initial;
    const set = (update: T | ((previous: T) => T)) => {
      mock.slots[at] = typeof update === 'function' ? (update as (previous: T) => T)(mock.slots[at] as T) : update;
    };
    return [mock.slots[at], set];
  },
}));
vi.mock('../src/api/client', () => ({ api: vi.fn() }));

const catalog = {
  models: [{ id: 'p/slow', name: 'Deep model', efforts: ['low', 'medium', 'high'] }],
  current: { model: 'p/slow', effort: 'high' },
};
const defaults = { model: null, effort: null };
const medium = { model: null, effort: 'medium' };
const tag = (choice: typeof defaults, ready?: typeof catalog) =>
  renderToStaticMarkup(<ModelTag choice={choice} catalog={ready} open={false} onToggle={vi.fn()} />);
const scene: Scene = {
  work: work('Model tag'),
  items: [],
  layers: [],
  threads: [],
  seq: 1,
  agents: [{ id: 'a' } as Agent],
  sessions: [{ id: 's', agent_id: 'a', model: null, effort: 'medium', updated_at: '01' } as Session],
};

const render = (view: Scene, agentId: string) => {
  mock.next = 0;
  mock.effects.length = 0;
  return renderToStaticMarkup(<ModelPicker scene={view} target={{ agentId, sessionId: `s-${agentId}` }} />);
};
beforeEach(() => {
  vi.resetAllMocks();
  mock.effects.length = 0;
  mock.slots.length = 0;
  mock.next = 0;
});
it('writes the chosen effort on the default model before and after the model list arrives', () => {
  expect(tag(medium)).toContain('aria-label="模型：預設 · medium"');
  expect(tag(medium, catalog)).toContain('aria-label="模型：Deep model · medium"');
  expect(tag(defaults)).toContain('aria-label="模型：預設"');
  expect(tag(defaults, catalog)).toContain('aria-label="模型：Deep model · high"');
});
it('asks the server for the model list as soon as the tag appears, without opening the menu', async () => {
  vi.mocked(api).mockResolvedValue(catalog as never);
  const html = renderToStaticMarkup(<ModelPicker scene={scene} target={{ agentId: 'a', sessionId: 's' }} />);
  expect(html).toContain('aria-label="模型：預設 · medium"');
  mock.effects.forEach((effect) => effect());
  expect(api).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith('getAgentModels', { params: { id: scene.work.id, agent_id: 'a' } });
});
it('does not show the previous agent catalog while a newly selected agent loads', async () => {
  const sessions = ['x', 'y'].map((agent) => ({
    id: `s-${agent}`,
    agent_id: agent,
    model: null,
    effort: 'medium',
    updated_at: '01',
  }));
  const two = { ...scene, agents: [{ id: 'x' }, { id: 'y' }], sessions } as Scene;
  const named = (name: string) => ({ models: [{ id: name, name, efforts: ['medium'] }], current: { model: name } });
  const second = Promise.withResolvers<never>();
  vi.mocked(api)
    .mockResolvedValueOnce(named('Model X') as never)
    .mockReturnValueOnce(second.promise);
  render(two, 'x');
  mock.effects.forEach((effect) => effect());
  await Promise.resolve();
  await Promise.resolve();
  expect(render(two, 'x')).toContain('aria-label="模型：Model X · medium"');
  const switched = render(two, 'y');
  expect(switched).toContain('aria-label="模型：預設 · medium"');
  mock.effects.forEach((effect) => effect());
  expect(api).toHaveBeenLastCalledWith('getAgentModels', { params: { id: two.work.id, agent_id: 'y' } });
  expect(render(two, 'y')).toContain('aria-label="模型：預設 · medium"');
  second.resolve(named('Model Y') as never);
  await second.promise;
  expect(render(two, 'y')).toContain('aria-label="模型：Model Y · medium"');
});
