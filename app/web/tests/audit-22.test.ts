import { afterEach, expect, it, vi } from 'vitest';
import type { InputBinding } from '@sakkan/shared';
import { CommentInput } from '../src/comments/Input';
import { modifiers, type KeyBinding, type MouseBinding } from '../src/input/actions';
import { matchKey, matchPointer } from '../src/input/match';
import { loadInputs, resolveBindings, useInputs } from '../src/input/store';
import { traceKey } from '../src/input/trace';
import { planInputEdit, propose } from '../src/ui/inputEdits';
import { bindInputRecorder } from '../src/ui/useInputRecorder';

vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useRef: <T>(current: T) => ({ current }),
  useLayoutEffect: () => {},
}));
vi.mock('../src/api/workspace', () => ({ run: (f: () => unknown) => f() }));
vi.mock('../src/input/trace', { spy: true });

const plain = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
const key = (key: string, mods = {}): KeyBinding => ({ type: 'key', key, ...modifiers, ...mods });
const ctrlLeft: MouseBinding = { type: 'mouse', button: 'left', gesture: 'click', ...modifiers, ctrl: true };
const ctrlRight = { ...ctrlLeft, button: 'right' } as const;
function textarea() {
  class Textarea extends EventTarget {
    closest() {
      return this;
    }
  }
  vi.stubGlobal('Element', Textarea);
  return new Textarea();
}
function draft() {
  const target = textarea();
  const onSend = vi.fn();
  const el = CommentInput({ value: '草稿', placeholder: '留言', onChange: vi.fn(), onSend });
  const enter = (fields = {}) => {
    const event = Object.assign(
      new Event('keydown', { cancelable: true }),
      plain,
      { key: 'Enter', code: 'Enter' },
      fields,
    );
    Object.defineProperty(event, 'target', { value: target });
    el.props.children[0].props.onKeyDown({
      key: event.key,
      nativeEvent: event,
      preventDefault: () => event.preventDefault(),
    });
    return event;
  };
  return { onSend, enter };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  loadInputs();
});

it('168: only bare Enter sends, only Shift+Enter claims a newline, and IME confirmation stays native', () => {
  const { enter, onSend } = draft();
  for (const ctrlKey of [false, true])
    for (const altKey of [false, true])
      for (const metaKey of [false, true]) {
        if (!ctrlKey && !altKey && !metaKey) continue;
        for (const shiftKey of [false, true])
          expect(enter({ ctrlKey, altKey, metaKey, shiftKey }).defaultPrevented).toBe(false);
      }
  for (const fields of [{ isComposing: true }, { keyCode: 229 }]) expect(enter(fields).defaultPrevented).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
  expect(traceKey).not.toHaveBeenCalled();
  expect(enter({ shiftKey: true }).defaultPrevented).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
  expect(enter().defaultPrevented).toBe(true);
  expect(onSend).toHaveBeenCalledOnce();
  expect(vi.mocked(traceKey).mock.calls.map(([id]) => id)).toEqual(['newline', 'send']);
});

it('202: Ctrl+Enter can be assigned to Zoom and remains available after the comment handler', () => {
  const zoom = key('Enter', { ctrl: true });
  const bindings = useInputs.getState().bindings;
  expect(propose('zoomIn', key('Enter'), bindings)).toHaveProperty('hint', expect.stringContaining('送出'));
  expect(propose('zoomIn', key('Enter', { shift: true }), bindings)).toHaveProperty(
    'hint',
    expect.stringContaining('換行'),
  );
  expect(propose('zoomIn', zoom, bindings)).toEqual({ binding: zoom, conflicts: [] });
  loadInputs({ zoomIn: [zoom] });
  const { enter, onSend } = draft();
  const event = enter({ ctrlKey: true });
  expect(onSend).not.toHaveBeenCalled();
  expect(traceKey).not.toHaveBeenCalled();
  expect(matchKey(event)).toBe('zoomIn');
});

it('197: resetting Undo offers no savable edit until the owner of Ctrl+Z is confirmed', () => {
  const undo = key('KeyZ', { ctrl: true });
  const keep = key('Delete');
  loadInputs({ undo: [], delete: [keep, undo] });
  const before = useInputs.getState();
  const reset = planInputEdit('undo');
  expect(reset).toEqual({ base: before.bindings, transfers: [{ binding: undo, conflicts: ['delete'] }] });
  expect(useInputs.getState()).toBe(before); // Dismissal just drops the proposal.
  expect(matchKey({ ...plain, code: 'KeyZ', ctrlKey: true })).toBe('delete');
  const confirmed = planInputEdit('undo', undefined, before.bindings);
  expect(confirmed).toEqual({ next: { delete: [keep] } });
  if (!('next' in confirmed)) throw new Error('missing confirmed reset');
  loadInputs(confirmed.next);
  expect(matchKey({ ...plain, code: 'KeyZ', ctrlKey: true })).toBe('undo');
});

it('197: checks every restored default, removes only those bindings, and rechecks a stale confirmation', () => {
  const [del, back, middle] = resolveBindings(undefined, 'other').delete;
  const keep = key('KeyJ');
  loadInputs({ delete: [keep], duplicate: [keep, del, back], comment: [middle] });
  const before = useInputs.getState().bindings;
  expect(planInputEdit('delete')).toEqual({
    base: before,
    transfers: [
      { binding: del, conflicts: ['duplicate'] },
      { binding: back, conflicts: ['duplicate'] },
      { binding: middle, conflicts: ['comment'] },
    ],
  });
  expect(planInputEdit('delete', undefined, before)).toEqual({ next: { duplicate: [keep], comment: [] } });
  loadInputs({ delete: [], download: [del] });
  expect(planInputEdit('delete', undefined, before)).toEqual({
    base: useInputs.getState().bindings,
    transfers: [{ binding: del, conflicts: ['download'] }],
  });
  loadInputs({ delete: [], undo: [] });
  expect(planInputEdit('delete')).toEqual({ next: { undo: [] } });
});

function record() {
  vi.useFakeTimers();
  const win = new EventTarget();
  vi.stubGlobal('window', win);
  const box = {
    current: { contains: (target: unknown) => target === win, setPointerCapture: vi.fn() } as unknown as HTMLDivElement,
  };
  const emit = vi.fn<(binding: InputBinding) => void>();
  const recorder = bindInputRecorder(() => ({ area: box, box, emit, cancel: recorder.reset, close: recorder.reset }));
  const dispatch = (type: string, fields = {}) =>
    win.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), plain, fields));
  const h = (type: 'keydown' | 'keyup', fields = {}) => dispatch(type, { key: 'h', code: 'KeyH', ...fields });
  const pointer = (type: 'pointerdown' | 'pointerup', fields = {}) =>
    dispatch(type, {
      isPrimary: true,
      pointerId: 1,
      clientX: 1,
      clientY: 1,
      button: 0,
      buttons: type === 'pointerdown' ? 1 : 0,
      ...fields,
    });
  return { emit, dispatch, h, pointer, ...recorder };
}

it('200: a key alone commits once on release with its keydown modifiers; blur and reset drop it', () => {
  const r = record();
  try {
    r.h('keydown', { shiftKey: true });
    r.h('keydown', { repeat: true, shiftKey: true });
    expect(r.emit).not.toHaveBeenCalled();
    r.h('keyup');
    expect(r.emit).toHaveBeenCalledExactlyOnceWith(key('KeyH', { shift: true }));
    r.h('keydown');
    r.dispatch('blur');
    r.h('keyup');
    r.h('keydown');
    r.reset();
    r.h('keyup');
    expect(r.emit).toHaveBeenCalledTimes(1);
  } finally {
    r.dispose();
  }
});

it('200: H held on pointerdown records H + click for Delete, never a standalone H', () => {
  const r = record();
  try {
    r.h('keydown');
    r.pointer('pointerdown');
    r.h('keyup'); // Even when the key is released before the button and the double-click timer.
    r.pointer('pointerup');
    expect(r.emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    const combo = { type: 'mouse', ...modifiers, button: 'left', gesture: 'click', hold: 'KeyH' } as const;
    expect(r.emit).toHaveBeenCalledExactlyOnceWith(combo);
    expect(propose('delete', combo, useInputs.getState().bindings)).toEqual({ binding: combo, conflicts: [] });
    loadInputs({ delete: [combo] });
    expect(matchKey({ ...plain, code: 'KeyH' })).toBeNull();
    expect(matchPointer({ ...plain, button: 0 }, 'item', 'click', { held: ['KeyH'] })).toBe('delete');
  } finally {
    r.dispose();
  }
});

it.each([
  ['KeyV', true],
  ['Insert', false],
] as const)('201: Ctrl+%s (Shift=%s) remains native only inside editable fields', (code, shiftKey) => {
  const target = textarea();
  const event = { ...plain, ctrlKey: true, shiftKey, code };
  const binding = key(code, { ctrl: true, shift: shiftKey });
  loadInputs({ delete: [binding, { ...binding, alt: true }] });
  expect(matchKey(event)).toBe('delete');
  expect(matchKey({ ...event, target })).toBeNull();
  expect(matchKey({ ...event, altKey: true, target })).toBe('delete');
});

it.each(['mac', 'other'] as const)(
  '203: recording, conflict checks, transfer and pointer matching use the same Control-click rule on %s',
  (platform) => {
    vi.stubGlobal('navigator', { platform: platform === 'mac' ? 'MacIntel' : 'Win32' });
    loadInputs({ comment: [ctrlLeft], addComment: [], delete: [] });
    const r = record();
    try {
      for (const type of ['pointerdown', 'pointerup'] as const) r.pointer(type, { ctrlKey: true, button: 2 });
      vi.advanceTimersByTime(300);
      const recorded = platform === 'mac' ? ctrlLeft : ctrlRight;
      expect(r.emit).toHaveBeenCalledExactlyOnceWith(recorded);
      const before = useInputs.getState().bindings;
      expect(propose('delete', ctrlRight, before, platform)).toEqual({
        binding: ctrlRight,
        conflicts: platform === 'mac' ? ['comment'] : [],
      });
      // Other modifiers, middle buttons, holds and gestures must remain distinct.
      for (const different of [
        { ...ctrlRight, meta: true },
        { ...ctrlRight, button: 'middle' as const },
        { ...ctrlRight, hold: 'KeyH' },
      ]) {
        expect(propose('delete', different, before, platform)).toEqual({ binding: different, conflicts: [] });
      }
      const accepted = planInputEdit('delete', ctrlRight, before);
      expect(accepted).toEqual({
        next: { comment: platform === 'mac' ? [] : [ctrlLeft], addComment: [], delete: [ctrlRight] },
      });
      if (!('next' in accepted)) throw new Error('missing confirmed assignment');
      loadInputs(accepted.next); // A pre-existing literal Control-right also matches Control-left on macOS.
      expect(matchPointer({ ...plain, button: 2, ctrlKey: true }, 'item', 'click')).toBe('delete');
      expect(matchPointer({ ...plain, button: 0, ctrlKey: true }, 'item', 'click')).toBe(
        platform === 'mac' ? 'delete' : 'comment',
      );
      expect(matchPointer({ ...plain, button: 0, ctrlKey: true }, 'item', 'drag')).not.toBe('delete');
    } finally {
      r.dispose();
    }
  },
);
