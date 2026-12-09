import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { StateCreator } from 'zustand';
import type { HistoryStep, WorkSummary } from '@sakkan/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAgentView } from '../src/api/agentView';
import { api } from '../src/api/client';
import { item, work } from '../src/api/fixtures';
import { newWork, rename, restore, selectedIds, selectMany, useSpace } from '../src/api/workspace';
import { AgentControls } from '../src/ui/HistoryMenu';
import { WorkList } from '../src/ui/WorkList';
import { NameInput, WorkRow } from '../src/ui/WorkRow';
import { Works } from '../src/ui/Works';

// Drive successive renders and effects of one mounted component at a time in node.
const hooks = vi.hoisted(() => {
  let slots: unknown[], at: number;
  const effects: (() => void)[] = [];
  function useRef<T>(current: T) {
    return (slots[at++] ??= { current }) as { current: T };
  }
  return {
    mount<T>(component: () => T) {
      const own: unknown[] = [];
      return () => {
        slots = own;
        at = 0;
        const tree = component();
        effects.splice(0).forEach((run) => run());
        return tree;
      };
    },
    useRef,
    useState<T>(initial: T) {
      const state = useRef(initial);
      return [state.current, (value: T) => (state.current = value)];
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const prev = useRef<{ deps: unknown[]; clean: void | (() => void) } | null>(null);
      if (!prev.current || deps.some((v, i) => !Object.is(v, prev.current!.deps[i])))
        effects.push(() => {
          prev.current?.clean?.();
          prev.current = { deps, clean: effect() };
        });
    },
  };
});
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hooks }));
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
vi.mock('../src/api/workspace', async (load) => ({
  ...(await load<typeof import('../src/api/workspace')>()),
  lists: vi.fn(async () => []),
  newWork: vi.fn(async () => {}),
  rename: vi.fn(async () => {}),
  restore: vi.fn(async () => {}),
}));
vi.mock('../src/canvas/usePanTo', () => ({ usePanTo: () => ({ pan: vi.fn() }) }));

function elements(node: ReactNode): ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  return isValidElement<{ children?: ReactNode }>(node) ? [node, ...elements(node.props.children)] : [];
}
const byClass = (tree: ReactNode, name: string) => elements(tree).find((el) => el.props.className === name)!;
const byLabel = (tree: ReactNode, name: string) => elements(tree).find((el) => el.props['aria-label'] === name)!;
const byText = (tree: ReactNode, text: string) => elements(tree).find((el) => el.props.children === text);
const scene = (w: WorkSummary) => ({
  work: w,
  agents: [],
  items: [],
  layers: [],
  sessions: [],
  threads: [],
  permissions: [],
  seq: 0,
});
beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  useSpace.setState(useSpace.getInitialState());
  useAgentView.setState(useAgentView.getInitialState());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('196: switching from A to B discards the pill editor; a late finish can only name A', () => {
  const a = work('A'),
    b = work('B');
  useSpace.setState({ scene: scene(a) });
  const render = hooks.mount(Works);
  const begin = () => byClass(render(), 'work-title').props.onDoubleClick({ stopPropagation: vi.fn() });
  const editor = () => elements(render()).find((el) => el.type === NameInput);
  begin();
  const original = editor()!;
  useSpace.setState({ scene: scene(b) });
  expect(editor()).toBeUndefined();
  expect(byClass(render(), 'work-title').props.children).toBe('B');
  expect(rename).not.toHaveBeenCalled();
  original.props.finish('A 的新名稱');
  expect(rename).toHaveBeenCalledExactlyOnceWith(a.id, 'A 的新名稱');
  begin();
  editor()!.props.finish('B 的新名稱');
  expect(rename).toHaveBeenLastCalledWith(b.id, 'B 的新名稱');
});

it.each([
  { pick: [0], keep: [] },
  { pick: [2], keep: [2] },
  { pick: [0, 1], keep: [] },
  { pick: [0, 2], keep: [2] },
  { pick: [0, 2, 1, 3, 4], keep: [2, 3, 4] },
])('199: hiding agent marks keeps only visible selected IDs: $pick → $keep', ({ pick, keep }) => {
  const w = work('備註');
  const base = { ...item(w.id, 'a0'), current_version: null };
  const tiles = [
    { ...base, id: 'note', kind: 'note', owner: 'agent:a' },
    { ...base, id: 'stroke', kind: 'stroke', owner: 'subagent:a:one' },
    { ...base, id: 'image', owner: 'agent:a' },
    { ...base, id: 'my-note', kind: 'note' },
    { ...base, id: 'my-stroke', kind: 'stroke' },
  ] as const;
  useSpace.setState({ scene: { ...scene(w), items: [...tiles] } });
  const ids = (ns: number[]) => ns.map((i) => tiles[i].id);
  selectMany(ids(pick));
  const render = hooks.mount(() => AgentControls({ id: w.id }));
  byLabel(render(), '隱藏 agent 備註').props.onClick();
  expect(selectedIds()).toEqual(ids(keep));
  expect(useSpace.getState()).toMatchObject({
    selected: keep.length === 1 ? tiles[keep[0]].id : null,
    multi: keep.length > 1 ? ids(keep) : [],
  });
  byLabel(render(), '顯示 agent 備註').props.onClick();
  expect(selectedIds()).toEqual(ids(keep));
});

function list() {
  const active = [work('First'), work('Artwork')],
    archive = { ...work('ARTWORK old'), archived_at: new Date().toISOString() };
  useSpace.setState({ active, archived: [archive, { ...work('Old study'), archived_at: archive.archived_at }] });
  const choose = vi.fn(),
    close = vi.fn();
  const render = hooks.mount(() =>
    WorkList({
      current: active[0].id,
      editing: null,
      menuOpen: false,
      close,
      choose,
      context: vi.fn(),
      finish: vi.fn(),
    }),
  );
  const search = { closest: () => null };
  byLabel(render(), '搜尋作品').props.ref.current = search;
  const key = (target: object, key: string) => {
    const e = { target, key, nativeEvent: {}, preventDefault: vi.fn() };
    byClass(render(), 'work-list').props.onKeyDown(e);
    return e.preventDefault.mock.calls.length > 0;
  };
  return { render, active, archive, search, key, choose, close };
}
it('204: Enter on archive/restore keeps native activation; search Enter still creates or opens the highlighted row', () => {
  const { render, active, archive, search, key, choose, close } = list();
  const activate = (button: ReactElement<any>) => {
    const target = { tagName: 'BUTTON', closest: (selector: string) => (selector === 'button' ? target : null) };
    const prevented = key(target, 'Enter');
    expect(prevented).toBe(false);
    if (!prevented) button.props.onClick();
  };
  activate(byClass(render(), 'archived-toggle'));
  const row = elements(render()).find((el) => el.type === WorkRow && el.props.w.id === archive.id)!;
  activate(byText(WorkRow(row.props), '復原')!);
  expect(restore).toHaveBeenCalledExactlyOnceWith(archive.id);
  expect(close).not.toHaveBeenCalled();
  expect(choose).not.toHaveBeenCalled();
  expect(newWork).not.toHaveBeenCalled();
  expect(key(search, 'Enter')).toBe(true);
  expect(newWork).toHaveBeenCalledOnce();
  expect(key(search, 'ArrowDown')).toBe(true);
  expect(key(search, 'Enter')).toBe(true);
  expect(choose).toHaveBeenCalledExactlyOnceWith(active[0].id);
});
it('205: the same mixed-case substring filters active and expanded archived works', () => {
  const { render, active, archive } = list();
  byClass(render(), 'archived-toggle').props.onClick();
  byLabel(render(), '搜尋作品').props.onChange({ target: { value: 'rtWo' } });
  expect(
    elements(render())
      .filter((el) => el.type === WorkRow)
      .map((el) => el.props.w.id),
  ).toEqual([active[1].id, archive.id]);
});

const historyPage = (start: number, length: number): HistoryStep[] =>
  Array.from({ length }, (_, n) => ({
    id: `step-${start + n}`,
    actor: 'user',
    applied: true,
    summary: '編輯',
    created_at: '2026-11-27T00:00:00Z',
    item_ids: [],
  }));
function openHistory() {
  const w = work('歷史');
  useSpace.setState({ scene: scene(w) });
  const controls = hooks.mount(() => AgentControls({ id: w.id }));
  byLabel(controls(), '歷史').props.onClick();
  const panel = elements(controls()).find((el) => el.props.id === w.id)!;
  const renderPanel = panel.type as (props: { id: string }) => ReactElement;
  const render = hooks.mount(() => renderPanel({ id: w.id }));
  render();
  const steps = () => elements(render()).flatMap((el) => el.props['data-step'] ?? []);
  const expectRequest = (before?: string) =>
    expect(api).toHaveBeenLastCalledWith('listHistory', { params: { id: w.id }, query: { limit: 50, before } });
  return { render, steps, expectRequest };
}
it('207: a failed scroll leaves the displayed page intact and a retry button requests the same cursor', async () => {
  const first = historyPage(1, 50),
    last = historyPage(51, 1);
  vi.mocked(api).mockResolvedValueOnce(first).mockRejectedValueOnce(Error('離線')).mockResolvedValueOnce(last);
  const { render, steps, expectRequest } = openHistory();
  await vi.waitFor(() => expect(steps()).toHaveLength(50));
  byClass(render(), 'history-scroll').props.onScroll({
    currentTarget: { scrollTop: 50, clientHeight: 50, scrollHeight: 100 },
  });
  expectRequest('step-50');
  await vi.waitFor(() => expect(byText(render(), '重試載入更多')?.props.disabled).toBe(false));
  expect(steps()).toEqual(first.map((s) => s.id));
  byText(render(), '重試載入更多')!.props.onClick();
  expectRequest('step-50');
  await vi.waitFor(() => expect(steps()).toEqual([...first, ...last].map((s) => s.id)));
  expect(api).toHaveBeenCalledTimes(3);
  expect(byText(render(), '載入更多')).toBeUndefined();
});
it('207: refreshing history while a page is in flight keeps the refreshed rows and cursor', async () => {
  const first = historyPage(1, 50),
    refreshed = historyPage(101, 50);
  let finishStale!: (steps: HistoryStep[]) => void;
  vi.mocked(api)
    .mockResolvedValueOnce(first)
    .mockReturnValueOnce(new Promise<HistoryStep[]>((resolve) => (finishStale = resolve)))
    .mockResolvedValueOnce(refreshed)
    .mockResolvedValueOnce(historyPage(151, 1));
  const { render, steps, expectRequest } = openHistory();
  await vi.waitFor(() => expect(steps()).toHaveLength(50));
  byText(render(), '載入更多')!.props.onClick();
  expectRequest('step-50');
  useAgentView.setState((s) => ({ historyRevision: s.historyRevision + 1 }));
  render();
  expectRequest();
  await vi.waitFor(() => expect(steps()[0]).toBe('step-101'));
  finishStale(historyPage(51, 1));
  await Promise.resolve();
  expect(steps()).toEqual(refreshed.map((s) => s.id));
  byText(render(), '載入更多')!.props.onClick();
  expectRequest('step-150');
  await vi.waitFor(() => expect(steps().at(-1)).toBe('step-151'));
});
it('208: a full first page exposes the next page without a scroll; two activations share one pending request', async () => {
  let finish!: (steps: HistoryStep[]) => void;
  vi.mocked(api)
    .mockResolvedValueOnce(historyPage(1, 50))
    .mockReturnValueOnce(new Promise<HistoryStep[]>((resolve) => (finish = resolve)));
  const { render, steps, expectRequest } = openHistory();
  await vi.waitFor(() => expect(steps()).toHaveLength(50));
  const more = byText(render(), '載入更多')!;
  expect(more.props.disabled).toBe(false);
  more.props.onClick();
  more.props.onClick();
  expectRequest('step-50');
  expect(api).toHaveBeenCalledTimes(2);
  expect(byText(render(), '載入更多')?.props.disabled).toBe(true);
  finish(historyPage(51, 1));
  await vi.waitFor(() => expect(steps().at(-1)).toBe('step-51'));
  expect(byText(render(), '載入更多')).toBeUndefined();
});
