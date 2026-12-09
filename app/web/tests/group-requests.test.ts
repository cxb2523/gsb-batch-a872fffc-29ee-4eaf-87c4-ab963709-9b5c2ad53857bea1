import { afterEach, expect, it, vi } from 'vitest';
import { item, work } from '../src/api/fixtures';
import { select, useSpace } from '../src/api/workspace';
import { createSelectionGroup, deleteSelection, finishGroupName, arrange } from '../src/canvas/groupActions';
import { useCanvasMovement } from '../src/canvas/useCanvasMovement';
import { arrangeDuration, useArrangement } from '../src/canvas/arrangement';
import type { Tile } from '../src/canvas/geometry';
import type { CanvasSnap } from '../src/canvas/useCanvasSnap';
import type { Item } from '@sakkan/shared';

const slots = vi.hoisted(() => ({ values: [] as unknown[], at: 0 }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: () => {},
  useRef: <T>(current: T) => {
    const i = slots.at++;
    return (slots.values[i] ??= { current });
  },
  useState: <T>(initial: T | (() => T)) => {
    const i = slots.at++;
    if (!(i in slots.values)) slots.values[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [
      slots.values[i],
      (update: T | ((old: T) => T)) => {
        slots.values[i] = typeof update === 'function' ? (update as (old: T) => T)(slots.values[i] as T) : update;
      },
    ];
  },
}));
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const summary = (t: Item): Tile => ({ ...t, current_version: null });
const canvas = () => {
  const w = work('分組測試');
  const items = [item(w.id, 'a0'), { ...item(w.id, 'a1'), x: 250 }];
  useSpace.setState({
    scene: {
      work: w,
      seq: 0,
      items: items.map(summary),
      threads: [],
      agents: [],
      sessions: [],
      permissions: [],
      layers: [],
    },
    selected: null,
    groupEdit: null,
    multi: items.map((t) => t.id),
  });
  return { id: w.id, items, scene: useSpace.getState().scene! };
};
const fetchStub = () => {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
const snap = () => ({ begin: vi.fn(), end: vi.fn(), apply: vi.fn((_id, box) => box) });
const render = (id: string, align: ReturnType<typeof snap>) => {
  slots.at = 0;
  return useCanvasMovement(id, align as unknown as CanvasSnap, vi.fn());
};
const mouse = {} as MouseEvent;
afterEach(() => {
  slots.values = [];
  useSpace.setState({ scene: null, selected: null, multi: [], groupEdit: null, notice: null });
  useArrangement.setState({ active: undefined });
  vi.unstubAllGlobals();
});

it.each([200, 409])(
  'drags the complete selection with one moveItems request; %i clears the preview atomically',
  async (status) => {
    const { id, items } = canvas();
    const fetch = fetchStub();
    const response = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(response.promise);
    const align = snap(),
      { movement } = render(id, align);
    expect(movement.begin(summary(items[0]))).toBe(true);
    expect(align.begin).toHaveBeenCalledWith(items[0].id, new Set(items.map((t) => t.id)), undefined);
    movement.update(items[0].id, { x: 20, y: 30 }, mouse);
    expect(render(id, align).positions.get(items[1].id)).toEqual({ x: 270, y: 30 });
    movement.end(items[0].id);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/works/${id}/items/move`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ items: items.map((t) => ({ item_id: t.id, rev: t.rev, x: t.x + 20, y: t.y + 30 })) }),
      }),
    );
    expect(useSpace.getState().scene?.items.map((t) => t.x)).toEqual([0, 250]);
    const latest = { ...items[0], rev: 1 };
    response.resolve(
      status === 409
        ? json({ latest: [latest] }, 409)
        : json(items.map((t) => ({ ...t, rev: 1, x: t.x + 20, y: t.y + 30 }))),
    );
    await vi.waitFor(() => expect(render(id, align).positions.size).toBe(0));
    expect(useSpace.getState().scene?.items.map((t) => t.x)).toEqual(status === 409 ? [0, 250] : [20, 270]);
    expect(useSpace.getState().scene?.items[0].rev).toBe(1);
    expect(useSpace.getState().multi).toEqual(items.map((t) => t.id));
  },
);

it.each([200, 409])('archives a selection in one request and retains it on %i when rejected', async (status) => {
  const { id, items, scene } = canvas();
  const fetch = fetchStub();
  fetch.mockResolvedValueOnce(
    status === 409
      ? json({ latest: [{ ...items[0], rev: 1 }] }, 409)
      : json(items.map((t) => ({ ...t, rev: 1, archived_at: t.updated_at }))),
  );
  const request = deleteSelection(scene);
  if (status === 409) await expect(request).rejects.toMatchObject({ status: 409 });
  else await request;
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `/api/works/${id}/items/archive`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ items: items.map((t) => ({ item_id: t.id, rev: t.rev })) }),
    }),
  );
  expect(useSpace.getState().scene?.items.map((t) => t.id)).toEqual(status === 409 ? items.map((t) => t.id) : []);
  expect(useSpace.getState().multi).toEqual(status === 409 ? items.map((t) => t.id) : []);
});

it('creates a default-named group and enters rename; cancel never sends a PATCH, confirm sends only title and rev', async () => {
  const { id, items } = canvas(),
    fetch = fetchStub();
  const group = { ...item(id, 'a2'), kind: 'group' as const, data_json: { name: '群組' } };
  fetch.mockResolvedValueOnce(json(group));
  await createSelectionGroup();
  expect(fetch).toHaveBeenCalledWith(
    `/api/works/${id}/groups`,
    expect.objectContaining({
      body: JSON.stringify({ item_ids: items.map((t) => t.id) }),
    }),
  );
  expect(useSpace.getState()).toMatchObject({ selected: group.id, groupEdit: group.id, multi: [] });
  finishGroupName(id, summary(group));
  expect(fetch).toHaveBeenCalledOnce();
  expect(useSpace.getState().groupEdit).toBeNull();
  fetch.mockResolvedValueOnce(json({ ...group, rev: 1, data_json: { name: '稿件' } }));
  finishGroupName(id, summary(group), ' 稿件 ');
  expect(fetch).toHaveBeenLastCalledWith(
    `/api/works/${id}/items/${group.id}`,
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ rev: 0, title: '稿件' }),
    }),
  );
  await vi.waitFor(() => expect(useSpace.getState().scene?.items.at(-1)?.data_json.name).toBe('稿件'));
});

it('highlights the destination and sends one PATCH each for drag in, cross-group transfer and drag out', async () => {
  const { id, items, scene } = canvas(),
    align = snap(),
    fetch = fetchStub();
  let driver = items[0];
  const g = { ...item(id, 'a2'), kind: 'group' as const, x: 300, w: 300, h: 260 };
  const h = { ...g, id: item(id, 'a3').id, x: 650 };
  useSpace.setState({ scene: { ...scene, items: [...items, g, h].map(summary) } });
  select(driver.id);
  const { movement } = render(id, align);
  for (const [x, parent_id] of [
    [320, g.id],
    [660, h.id],
    [1100, null],
  ] as const) {
    expect(movement.begin(summary(driver))).toBe(true);
    movement.update(driver.id, { x, y: 18 }, mouse);
    expect(render(id, align).target).toBe(parent_id);
    const body = { x, y: 18, rev: driver.rev, parent_id };
    driver = { ...driver, x, y: 18, rev: driver.rev + 1, parent_id };
    fetch.mockResolvedValueOnce(json(driver));
    movement.end(driver.id);
    const [path, options] = fetch.mock.lastCall!;
    expect(path).toBe(`/api/works/${id}/items/${driver.id}`);
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(String(options.body))).toEqual(body);
    await vi.waitFor(() => expect(useSpace.getState().scene?.items[0].parent_id).toBe(parent_id));
    expect(render(id, align).target).toBeNull();
  }
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('drags only the grabbed member out of a selected group, leaving its siblings in place', async () => {
  const { id, items, scene } = canvas(),
    align = snap(),
    fetch = fetchStub();
  const g = { ...item(id, 'a2'), kind: 'group' as const, x: -24, y: -24, w: 538, h: 236 };
  const [a, b] = items.map((t) => ({ ...t, parent_id: g.id }));
  useSpace.setState({ scene: { ...scene, items: [a, b, g].map(summary) } });
  select(g.id);
  const { movement } = render(id, align);
  expect(movement.begin(summary(g))).toBe(false);
  expect(movement.begin(summary(a))).toBe(true);
  expect(useSpace.getState().selected).toBe(g.id);
  expect(align.begin).toHaveBeenCalledExactlyOnceWith(a.id, new Set([a.id]), undefined);
  const position = { x: 620, y: 280 };
  movement.update(a.id, position, mouse);
  expect(render(id, align).positions.has(b.id)).toBe(false);
  fetch.mockResolvedValueOnce(json({ ...a, ...position, rev: 1, parent_id: null }));
  movement.end(a.id);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `/api/works/${id}/items/${a.id}`,
    expect.objectContaining({ method: 'PATCH' }),
  );
  expect(JSON.parse(String(fetch.mock.lastCall![1].body))).toEqual({ ...position, rev: a.rev, parent_id: null });
  await vi.waitFor(() => expect(useSpace.getState().scene?.items[0]).toMatchObject({ ...position, parent_id: null }));
  expect(useSpace.getState().scene?.items[1]).toEqual(summary(b));
});

it('holds arrange preview until the response, animates for 200ms, and surfaces the server’s 409 reason', async () => {
  const { id, items, scene } = canvas(),
    fetch = fetchStub();
  const group = { ...item(id, 'a2'), kind: 'group' as const };
  useSpace.setState({
    scene: { ...scene, items: [...items.map((t) => ({ ...t, parent_id: group.id })), group].map(summary) },
  });
  const response = Promise.withResolvers<Response>(),
    reason = '組裡有鎖定的東西，不能排整齊';
  fetch.mockReturnValueOnce(response.promise);
  const arranging = arrange(id, group.id);
  expect(useArrangement.getState().active?.started).toBeUndefined();
  expect(useArrangement.getState().active?.from.size).toBe(3);
  response.resolve(json({ reason }, 409));
  await expect(arranging).rejects.toMatchObject({ message: reason, status: 409 });
  expect(useArrangement.getState().active).toBeUndefined();
  fetch.mockResolvedValueOnce(json(items.map((t) => ({ ...t, parent_id: group.id, x: t.x + 12, rev: 1 }))));
  await arrange(id, group.id);
  expect(useArrangement.getState().active?.started).toEqual(expect.any(Number));
  expect(arrangeDuration).toBe(200);
  await vi.waitFor(() => expect(useArrangement.getState().active).toBeUndefined());
});
