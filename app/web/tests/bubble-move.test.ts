import type { PointerEvent } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ThreadSummary } from '@sakkan/shared';
import { useBubbleDrag } from '../src/comments/useBubbleDrag';
import { api } from '../src/api/client';

// Exercise the hook with deterministic renders and animation frames, without a browser dependency.
const hooks = vi.hoisted(() => {
  let index = 0;
  let identity: string | undefined;
  const values: unknown[] = [],
    effects: Array<() => void> = [];
  return {
    render<T>(key: string, read: () => T) {
      if (key !== identity) {
        values.length = 0;
        identity = key;
      }
      index = 0;
      const result = read();
      for (const effect of effects.splice(0)) effect();
      return result;
    },
    useState<T>(initial: T | (() => T)) {
      const i = index++;
      if (!(i in values)) values[i] = typeof initial === 'function' ? (initial as () => T)() : initial;
      return [
        values[i],
        (next: T) => {
          values[i] = typeof next === 'function' ? next(values[i]) : next;
        },
      ];
    },
    useRef<T>(current: T) {
      const i = index++;
      return (values[i] ??= { current });
    },
    useLayoutEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index++;
      const prev = values[i] as { deps: unknown[]; clean?: () => void } | undefined;
      if (!prev || deps.some((d, j) => !Object.is(d, prev.deps[j])))
        effects.push(() => {
          prev?.clean?.();
          values[i] = { deps, clean: run() };
        });
    },
  };
});
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hooks }));
vi.mock('react-dom', () => ({ flushSync: (run: () => void) => run() }));
vi.mock('../src/api/client', () => ({ api: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pointer = (x: number, y: number) =>
  ({
    pointerId: 1,
    button: 0,
    clientX: x,
    clientY: y,
    currentTarget: { setPointerCapture() {} },
  }) as PointerEvent<HTMLButtonElement>;

it('moves a changed anchor in world coordinates over 250ms and drags without easing', () => {
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = undefined;
  });
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  let t = { anchor_x: 10, anchor_y: 20 } as ThreadSummary;
  let view = { x: 0, y: 0, scale: 1 };
  const render = () => hooks.render('animation', () => useBubbleDrag(t, view, () => {}));
  expect(render().anchor).toEqual({ x: 10, y: 20 });
  t = { ...t, anchor_x: 110, anchor_y: 60, last_user_message_at: '2026-11-25T00:00:00.001Z' };
  render(); // Apply the layout effect's state update before paint.
  expect(render().anchor).toEqual({ x: 10, y: 20 });
  frame!(1125);
  view = { x: 15, y: -7, scale: 2 };
  expect(render().anchor).toEqual({ x: 210, y: 103 });
  frame!(1250);
  const { anchor, handlers } = render();
  expect(anchor).toEqual({ x: 235, y: 113 });
  handlers.onPointerDown(pointer(240, 100));
  handlers.onPointerMove(pointer(280, 116));
  expect(render().anchor).toEqual({ x: 275, y: 129 });
});

it('follows each item position and rotation frame without easing and freezes at the last server position on deletion', () => {
  const frame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', frame);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  let t = { anchor_x: 140, anchor_y: 10, anchor_item_id: 'tile', anchor_u: 0.5, anchor_v: 0.25 } as ThreadSummary;
  const initial = { x: 100, y: 0, w: 80, h: 40, rotation: 0 };
  const view = { x: 0, y: 0, scale: 1 };
  const render = (tile?: typeof initial) => hooks.render('follow', () => useBubbleDrag(t, view, () => {}, tile));
  expect(render(initial).anchor).toEqual({ x: 140, y: 10 });
  expect(render({ ...initial, x: 115, y: 20 }).anchor).toEqual({ x: 155, y: 30 });
  const rotated = { x: 150, y: 40, w: 100, h: 80, rotation: 90 };
  expect(render(rotated).anchor).toEqual({ x: 130, y: 90 });
  t = { ...t, anchor_x: 130, anchor_y: 90 };
  expect(render().anchor).toEqual({ x: 130, y: 90 });
  expect(render(rotated).anchor).toEqual({ x: 130, y: 90 });
  expect(frame).not.toHaveBeenCalled();
});

it('ends the bubble drag preview when the saved relative anchor arrives during an item move', async () => {
  let t = {
    work_id: 'work',
    id: 'thread',
    anchor_x: 110,
    anchor_y: 20,
    anchor_item_id: 'tile',
    anchor_u: 0.1,
    anchor_v: 0.2,
  } as ThreadSummary;
  const view = { x: 0, y: 0, scale: 1 };
  let tile = { x: 100, y: 0, w: 100, h: 100, rotation: 0 };
  const saved = {
    ...t,
    anchor_x: 140,
    anchor_y: 30,
    anchor_u: 0.4,
    anchor_v: 0.3,
    updated_at: '2026-11-25T00:00:00.001Z',
  };
  vi.mocked(api).mockResolvedValueOnce(saved);
  const render = () => hooks.render('ack', () => useBubbleDrag(t, view, () => {}, tile));
  const { handlers } = render();
  handlers.onPointerDown(pointer(110, 20));
  handlers.onPointerMove(pointer(140, 30));
  handlers.onPointerUp(pointer(140, 30));
  expect(render().anchor).toEqual({ x: 140, y: 30 });
  tile = { ...tile, x: 175 };
  t = { ...saved, anchor_x: 215 };
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  render();
  expect(render().anchor).toEqual({ x: 215, y: 30 });
  tile = { ...tile, x: 190 };
  expect(render().anchor).toEqual({ x: 230, y: 30 });
});
