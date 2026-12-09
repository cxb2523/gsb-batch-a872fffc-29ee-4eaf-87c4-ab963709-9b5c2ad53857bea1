import { afterEach, expect, it, vi } from 'vitest';
import type { InputBinding } from '@sakkan/shared';
import { bindInputRecorder } from '../src/ui/useInputRecorder';
import { assignInput, knownOverrides, propose } from '../src/ui/inputEdits';
import { loadInputs, resolveBindings, useInputs } from '../src/input/store';
import { modifiers } from '../src/input/actions';

const key = (key: string, mods = {}) => ({ type: 'key', key, ...modifiers, ...mods }) as const;
const wheel = { type: 'wheel', ...modifiers } as const;
const pointer = { type: 'mouse', button: 'left', ...modifiers } as const;
const keys = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
const defaultBindings = resolveBindings(undefined, 'other');

function recorder() {
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  const target = new EventTarget();
  const outside = new EventTarget();
  const box = { current: null as HTMLDivElement | null };
  const focus = { contains: (el: unknown) => el === target, setPointerCapture: vi.fn() } as unknown as HTMLDivElement;
  const area = { current: focus };
  const emit = vi.fn<(binding: InputBinding) => void>();
  const canvas = vi.fn<(e: Event) => void>();
  const close = vi.fn(() => {
    box.current = null;
    binding.reset();
  });
  const cancel = vi.fn(close);
  const binding = bindInputRecorder(() => ({ area, box, emit, close, cancel: box.current ? cancel : undefined }));
  for (const type of ['keydown', 'keyup', 'wheel', 'pointerdown', 'pointermove', 'pointerup', 'click'])
    win.addEventListener(type, canvas);
  const dispatch = (type: string, data = {}, at: EventTarget = target) => {
    const e = Object.assign(new Event(type, { cancelable: true }), keys, data);
    Object.defineProperty(e, 'target', { value: at });
    win.dispatchEvent(e);
    return e;
  };
  const point = (type: string, ms: number, x = 0, data = {}, at = target) => {
    const e = Object.assign(
      new Event(type, { cancelable: true }),
      keys,
      {
        clientX: x,
        clientY: 0,
        pointerId: 1,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        isPrimary: true,
      },
      data,
    );
    Object.defineProperties(e, { target: { value: at }, timeStamp: { value: ms } });
    win.dispatchEvent(e);
    return e;
  };
  const click = (ms: number, x = 0, data = {}) => {
    point('pointerdown', ms, x, data);
    point('pointerup', ms + 15, x, data);
  };
  return {
    emit,
    canvas,
    close,
    cancel,
    dispatch,
    click,
    point,
    outside,
    start: () => {
      box.current = focus;
    },
    dispose: binding.dispose,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  loadInputs();
});

it('records physical keys and modifiers, ignoring modifier-only strokes and key repeats', () => {
  const r = recorder();
  try {
    r.start();
    r.dispatch('keydown', { code: 'ShiftLeft', shiftKey: true });
    expect(r.emit).not.toHaveBeenCalled();
    expect(r.dispatch('keydown', { key: '?', code: 'Slash', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(
      true,
    );
    r.dispatch('keydown', { code: 'Slash', repeat: true, ctrlKey: true, shiftKey: true });
    expect(r.emit).not.toHaveBeenCalled();
    r.dispatch('keyup', { code: 'Slash' });
    expect(r.emit).toHaveBeenCalledExactlyOnceWith(key('Slash', { ctrl: true, shift: true }));
    expect(r.canvas).not.toHaveBeenCalled();
  } finally {
    r.dispose();
  }
});

it('records single and double clicks and snapshots modifiers from pointer down', () => {
  vi.useFakeTimers();
  const r = recorder();
  try {
    r.start();
    r.point('pointerdown', 0, 5, { button: 2, ctrlKey: true, altKey: true });
    r.point('pointerup', 10, 10, { button: 2 });
    expect(r.emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(r.emit).toHaveBeenLastCalledWith({ ...pointer, button: 'right', gesture: 'click', ctrl: true, alt: true });
    r.click(400);
    vi.advanceTimersByTime(90);
    r.click(490);
    expect(r.emit).toHaveBeenLastCalledWith({ ...pointer, gesture: 'double' });
    vi.advanceTimersByTime(300);
    expect(r.emit).toHaveBeenCalledTimes(2);
    expect(r.dispatch('contextmenu').defaultPrevented).toBe(true);
    expect(r.canvas).not.toHaveBeenCalled();
  } finally {
    r.dispose();
  }
});

it('records Space + drag and a modified wheel without adding hold to the wheel', () => {
  const r = recorder();
  try {
    r.start();
    r.dispatch('keydown', { key: ' ', code: 'Space' });
    r.point('pointerdown', 0, 0, { metaKey: true });
    r.point('pointermove', 40, 6);
    r.point('pointerup', 50, 1);
    expect(r.emit).toHaveBeenLastCalledWith({ ...pointer, gesture: 'drag', hold: 'Space', meta: true });
    r.dispatch('wheel', { ctrlKey: true, altKey: true });
    expect(r.emit).toHaveBeenLastCalledWith({ ...wheel, ctrl: true, alt: true });
    expect(r.canvas).not.toHaveBeenCalled();
  } finally {
    r.dispose();
  }
});

it('Esc cancels recording only, clears pending clicks, and does not leak captured repeats to canvas', () => {
  vi.useFakeTimers();
  const r = recorder();
  try {
    r.start();
    r.click(0);
    r.dispatch('keydown', { key: 'Escape', code: 'Escape' });
    r.dispatch('blur', {}, r.outside); // Focusing the launcher after Esc must not clear captured presses.
    r.dispatch('keydown', { key: 'Escape', code: 'Escape', repeat: true });
    r.dispatch('keyup', { key: 'Escape', code: 'Escape' });
    vi.runAllTimers();
    expect(r.cancel).toHaveBeenCalledOnce();
    expect(r.emit).not.toHaveBeenCalled();
    expect(r.canvas).not.toHaveBeenCalled();
    r.dispatch('keydown', { key: 'd', code: 'KeyD' });
    expect(r.canvas).toHaveBeenCalledOnce();
  } finally {
    r.dispose();
  }
});

it('blocks canvas wheel and consumes the whole outside press that closes an active recorder', () => {
  const r = recorder();
  try {
    r.start();
    r.dispatch('wheel', {}, r.outside);
    r.point('pointerdown', 0, 10, {}, r.outside);
    r.point('pointermove', 10, 50, {}, r.outside);
    r.point('pointerup', 20, 50, {}, r.outside);
    r.dispatch('click', { detail: 1 }, r.outside);
    expect(r.cancel).not.toHaveBeenCalled();
    expect(r.close).toHaveBeenCalledOnce();
    expect(r.emit).not.toHaveBeenCalled();
    expect(r.canvas).not.toHaveBeenCalled();
  } finally {
    r.dispose();
  }
});

it('reports wrong kinds, browser-reserved keys and fixed conflicts instead of proposing a change', () => {
  expect(propose('panBlank', wheel, defaultBindings)).toEqual({ hint: '這個操作只能用 拖曳' });
  expect(propose('duplicate', key('KeyW', { ctrl: true }), defaultBindings)).toEqual({
    hint: '瀏覽器不讓網頁使用這個按鍵',
  });
  expect(propose('duplicate', key('Enter'), defaultBindings)).toEqual({
    hint: '「Enter」是固定的「送出」用的，不能用在這裡',
  });
  expect(propose('duplicate', key('KeyQ', { meta: true }), resolveBindings(undefined, 'mac'), 'mac')).toEqual({
    hint: '瀏覽器不讓網頁使用這個按鍵',
  });
});

it('prepares a single transfer without changing the live store, preserving other known overrides', () => {
  loadInputs({ redo: [], future: [wheel] });
  const before = useInputs.getState();
  const binding = key('KeyD', { ctrl: true });
  expect(propose('undo', binding, before.bindings)).toEqual({ binding, conflicts: ['duplicate'] });
  expect(assignInput('undo', binding, ['duplicate'])).toEqual({
    undo: [...before.bindings.undo, binding],
    redo: [],
    duplicate: [],
  });
  expect(useInputs.getState()).toBe(before);
  expect(knownOverrides(before.inputs)).toEqual({ redo: [] });
  expect(assignInput('duplicate', binding, [])).toBeUndefined();
});
