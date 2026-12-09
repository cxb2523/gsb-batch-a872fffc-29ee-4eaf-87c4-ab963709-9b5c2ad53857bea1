import { afterEach, expect, it, vi } from 'vitest';
import type { InputBinding, InputOverrides } from '@sakkan/shared';
import { actionIds, actions, modifiers, type KeyBinding, type MouseBinding } from '../src/input/actions';
import {
  browserReservedKeys,
  findConflicts,
  isBrowserReserved,
  isRecordableKey,
  placesOverlap,
} from '../src/input/conflicts';
import {
  bindingHint,
  clickSequence,
  label,
  matchKey,
  matchPointer,
  matchWheel,
  trackPointer,
} from '../src/input/match';
import { loadInputs, resolveBindings, useInputs } from '../src/input/store';
import { bindCanvasKeys, isPanHeld } from '../src/canvas/shortcuts';
import { wheelView } from '../src/canvas/pointer';

const key = (key: string, mods?: Partial<KeyBinding>): KeyBinding => ({ type: 'key', key, ...modifiers, ...mods });
const mouse = (
  button: MouseBinding['button'],
  gesture: MouseBinding['gesture'],
  mods?: Partial<MouseBinding>,
): MouseBinding => ({ type: 'mouse', button, gesture, ...modifiers, ...mods });
const wheel: InputBinding = { type: 'wheel', ...modifiers };
const event = (b: InputBinding) => ({ ctrlKey: b.ctrl, shiftKey: b.shift, altKey: b.alt, metaKey: b.meta });
const mouseEvent = (b: MouseBinding) => ({ ...event(b), button: ['left', 'middle', 'right'].indexOf(b.button) });
afterEach(() => {
  vi.unstubAllGlobals();
  loadInputs();
  useInputs.setState({ held: [] });
});

it.each(['other', 'mac'] as const)(
  'matches every default on %s, including index and scope for fixed actions',
  (platform) => {
    const bindings = resolveBindings(undefined, platform);
    expect(actionIds).toHaveLength(34);
    for (const id of actionIds) {
      const action = actions[id];
      for (const b of action.defaults(platform)) {
        const opts = { bindings, platform, fixed: action.fixed };
        const description = `${id}: ${label(b, platform)}`;
        if (!action.fixed) expect(findConflicts(id, b, bindings, platform), description).toEqual([]);
        if (b.type === 'key') expect(matchKey({ code: b.key, ...event(b) }, opts), description).toBe(id);
        if (b.type === 'wheel') expect(matchWheel(event(b), opts), description).toBe(id);
        if (b.type === 'mouse') {
          // Konva owns the fixed bindings with identical presses (handles vs item, video vs page).
          if (action.fixed) {
            expect(b.button, description).toBe('left');
            expect(b.gesture, description).toBe(
              ['moveItem', 'resizeItem', 'pauseSnap'].includes(id) ? 'drag' : 'double',
            );
            continue;
          }
          const held = b.hold ? [b.hold] : [];
          for (const place of ['blank', 'item'] as const) {
            const found = matchPointer(mouseEvent(b), place, b.gesture, { ...opts, held });
            if (action.place === 'any' || action.place === place) expect(found, description).toBe(id);
            else expect(found, description).not.toBe(id);
          }
        }
      }
    }
    expect(bindings.scrollVertical).toEqual([]);
    expect(bindings.scrollHorizontal).toEqual([]);
  },
);

it.each(['other', 'mac'] as const)('matches toggle clicks without conflicting with pauseSnap on %s', (platform) => {
  const bindings = resolveBindings(undefined, platform),
    options = { bindings, platform },
    primary = platform === 'mac' ? { meta: true } : { ctrl: true };
  for (const mods of [{ shift: true }, primary]) {
    const click = mouse('left', 'click', mods);
    expect(matchPointer(mouseEvent(click), 'item', 'click', options)).toBe('toggleSelection');
    expect(matchPointer(mouseEvent(click), 'blank', 'click', options)).toBeNull();
    expect(findConflicts('toggleSelection', click, bindings, platform)).toEqual([]);
  }
  const drag = mouse('left', 'drag', primary);
  expect(matchPointer(mouseEvent(drag), 'item', 'drag', { ...options, fixed: true })).toBe('pauseSnap');
  expect(findConflicts('pauseSnap', drag, bindings, platform)).toEqual([]);
  if (platform === 'mac') {
    const controlClick = mouseEvent(mouse('left', 'click', { ctrl: true }));
    expect(matchPointer(controlClick, 'item', 'click', options)).toBe('comment');
  }
});

it.each(['other', 'mac'] as const)('prioritizes saved bindings over later defaults on %s', (platform) => {
  const primary = platform === 'mac' ? { meta: true } : { ctrl: true },
    click = mouse('left', 'click', primary),
    copy = key('KeyD', primary);
  const options = {
    platform,
    bindings: resolveBindings({ comment: [click], download: [copy], scrollHorizontal: [wheel] }, platform),
  };
  expect(matchPointer(mouseEvent(click), 'item', 'click', options)).toBe('comment');
  expect(matchKey({ code: copy.key, ...event(copy) }, options)).toBe('download');
  expect(matchWheel(event(wheel), options)).toBe('scrollHorizontal');
  // No change to other gestures, and no priority leaks to a separate defaults-only snapshot.
  expect(matchPointer(mouseEvent(click), 'item', 'drag', { ...options, fixed: true })).toBe('pauseSnap');
  expect(matchPointer(mouseEvent(click), 'item', 'click', { platform })).toBe('toggleSelection');
});

it('replaces keyboard, drag and wheel defaults; supports scroll on both axes without scaling', () => {
  const bindings = resolveBindings(
    {
      duplicate: [key('KeyJ', { ctrl: true })],
      panBlank: [mouse('middle', 'drag')],
      spacePan: [],
      wheelZoom: [{ ...wheel, ctrl: true }],
      scrollVertical: [wheel],
      scrollHorizontal: [{ ...wheel, shift: true }],
      escape: [],
      future_action: [key('KeyJ', { ctrl: true })],
    },
    'other',
  );
  const options = { bindings, platform: 'other' as const };
  expect(matchKey({ code: 'KeyJ', ...event(key('KeyJ', { ctrl: true })) }, options)).toBe('duplicate');
  expect(matchKey({ code: 'KeyD', ...event(key('KeyD', { ctrl: true })) }, options)).toBeNull();
  expect(matchPointer(mouseEvent(mouse('middle', 'drag')), 'blank', 'drag', options)).toBe('panBlank');
  expect(matchPointer(mouseEvent(mouse('left', 'drag')), 'blank', 'drag', options)).toBeNull();
  expect(matchPointer(mouseEvent(mouse('left', 'drag')), 'item', 'drag', { ...options, held: ['Space'] })).toBeNull();
  expect(bindings.escape).toEqual([key('Escape')]);
  expect(Object.keys(bindings)).not.toContain('future_action');
  const at = { x: 30, y: 40 },
    view = { x: 10, y: 20, scale: 1 };
  const delta = { deltaX: 5, deltaY: -15 };
  expect(wheelView(matchWheel(event(wheel), options), at, view, delta)).toEqual({ x: 10, y: 35, scale: 1 });
  const horizontal = matchWheel(event({ ...wheel, shift: true }), options);
  expect(wheelView(horizontal, at, view, delta)).toEqual({ x: 5, y: 20, scale: 1 });
  expect(wheelView(horizontal, at, view, { ...delta, deltaX: 0 })).toEqual({ x: 25, y: 20, scale: 1 });
  expect(wheelView(matchWheel(event({ ...wheel, ctrl: true }), options), at, view, delta)!.scale).toBeGreaterThan(1);
});

it.each(['other', 'mac'] as const)('leaves plain, Shift and native text combinations in an input on %s', (platform) => {
  class Input extends EventTarget {
    closest() {
      return this;
    }
  }
  vi.stubGlobal('Element', Input);
  const target = new Input();
  const primary = platform === 'mac' ? { meta: true } : { ctrl: true };
  for (const b of [
    key('KeyJ'),
    key('KeyJ', { shift: true }),
    key('Space'),
    key('Backspace'),
    key('Delete'),
    ...['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyZ'].map((code) => key(code, primary)),
    key('KeyZ', { ...primary, shift: true }),
    ...(platform === 'mac' ? [] : [key('KeyY', primary)]),
  ]) {
    const bindings = resolveBindings({ duplicate: [b] }, platform);
    const opts = { bindings, platform };
    expect(matchKey({ code: b.key, ...event(b) }, opts)).toBe('duplicate');
    expect(matchKey({ code: b.key, ...event(b), target }, opts), label(b, platform)).toBeNull();
  }
  const b = key('KeyJ', primary),
    opts = { platform, bindings: resolveBindings({ duplicate: [b] }, platform) };
  expect(matchKey({ code: b.key, ...event(b), target }, opts)).toBe('duplicate');
  expect(matchKey({ code: b.key, ...event(b), target, isComposing: true }, opts)).toBeNull();
  expect(matchKey({ code: b.key, ...event(b), target, defaultPrevented: true }, opts)).toBeNull();
});

it('classifies under 6px as click, repeated under 300ms as double, and retains a drag that returns to its start', () => {
  const p = { pointerId: 1, button: 0, buttons: 0, clientX: 0, clientY: 0, timeStamp: 0 };
  const track = trackPointer({ ...p, buttons: 1 });
  expect(track.release({ ...p, clientX: 5.99, timeStamp: 100 })).toBe('click');
  expect(track.release({ ...p, pointerId: 2 })).toBeNull();
  expect(track.move({ ...p, clientX: 6 })).toBe(true);
  expect(track.release(p)).toBe('drag');
  expect(trackPointer(p).release({ ...p, timeStamp: 199 }, true)).toBe('click');
  expect(trackPointer(p).release({ ...p, timeStamp: 200 }, true)).toBe('drag');
  expect(trackPointer(p).release({ ...p, timeStamp: 201 })).toBe('click');
  const sequence = clickSequence(),
    b = mouse('left', 'double');
  expect(sequence.click(b, 'blank', p)).toBe('click');
  expect(sequence.click(b, 'blank', { ...p, clientX: 4, timeStamp: 300 })).toBe('double');
  expect(sequence.click(b, 'blank', { ...p, timeStamp: 500 })).toBe('click');
  expect(sequence.click(b, 'blank', { ...p, timeStamp: 801 })).toBe('click');
  expect(sequence.click(b, 'item', { ...p, timeStamp: 850 })).toBe('click');
  expect(sequence.click({ ...b, shift: true }, 'item', { ...p, timeStamp: 851 })).toBe('click');
  expect(sequence.click({ ...b, shift: true }, 'item', { ...p, clientY: 6, timeStamp: 852 })).toBe('click');
});

it('detects exact bindings in overlapping places, without mixing clicks, doubles, drags, wheel or holds', () => {
  const blank = mouse('left', 'double'),
    item = mouse('middle', 'click'),
    common = mouse('right', 'click');
  const current = resolveBindings({ delete: [item, common], addComment: [common, item], comment: [common] }, 'other');
  expect(placesOverlap('blank', 'item')).toBe(false);
  expect(placesOverlap('any', 'blank')).toBe(true);
  expect(placesOverlap('item', 'any')).toBe(true);
  expect(placesOverlap('blank', 'blank')).toBe(true);
  expect(findConflicts('threadList', blank, current)).toEqual([]); // Same binding on item media only.
  expect(findConflicts('threadList', blank, { ...current, openPage: [], playVideo: [], comment: [blank] })).toEqual([
    'comment',
  ]);
  expect(findConflicts('comment', common, current)).toEqual(['delete', 'addComment']);
  expect(findConflicts('addComment', item, current)).toEqual(['delete']);
  expect(findConflicts('area', { ...common, gesture: 'drag' }, current)).toEqual([]);
  expect(findConflicts('threadList', { ...common, gesture: 'double' }, current)).toEqual([]);
  expect(findConflicts('panBlank', mouse('left', 'drag', { hold: 'Space' }), current)).toEqual(['spacePan']);
  expect(findConflicts('scrollHorizontal', wheel, current)).toEqual(['wheelZoom']);
  expect(findConflicts('scrollHorizontal', { ...wheel, ctrl: true }, current)).toEqual(['wheelZoom']);
  expect(findConflicts('scrollHorizontal', { ...wheel, alt: true }, current)).toEqual([]);
});

it('rejects browser-reserved bindings without classifying record-cancel Esc as browser-reserved', () => {
  for (const code of browserReservedKeys.ctrl) expect(isBrowserReserved(key(code, { ctrl: true }), 'other')).toBe(true);
  for (const code of browserReservedKeys.ctrlShift)
    expect(isBrowserReserved(key(code, { ctrl: true, shift: true }), 'other')).toBe(true);
  for (const code of browserReservedKeys.macMeta) {
    expect(isBrowserReserved(key(code, { meta: true }), 'mac')).toBe(true);
    expect(isBrowserReserved(key(code, { meta: true }), 'other')).toBe(false);
  }
  expect(isBrowserReserved(key('F4', { alt: true }), 'other')).toBe(true);
  expect(isRecordableKey(key('Escape'), 'mac')).toBe(false);
  expect(isBrowserReserved(key('Escape'), 'other')).toBe(false);
  expect(isRecordableKey(key('KeyD', { ctrl: true }), 'other')).toBe(true);
});

it.each([
  ['other', 'Ctrl+D', 'Shift+Alt+R', 'Ctrl＋右鍵點一下', 'Ctrl＋滾輪'],
  ['mac', '⌘D', '⌥⌘R', '⌘＋右鍵點一下', '⌘＋滾輪'],
] as const)('labels physical keys and mouse bindings on %s', (platform, duplicate, reveal, add, wheelLabel) => {
  const bindings = resolveBindings(undefined, platform);
  expect(bindingHint('duplicate', bindings, platform)).toBe(duplicate);
  expect(bindingHint('reveal', bindings, platform)).toBe(reveal);
  expect(label(bindings.addComment[0], platform)).toBe(add);
  expect(label(bindings.addComment[0], platform, 'compact')).toBe(platform === 'mac' ? '⌘＋右鍵' : 'Ctrl＋右鍵');
  expect(label(bindings.delete[2], platform)).toBe('中鍵點一下');
  expect(label(bindings.spacePan[0], platform)).toBe('按住空白鍵＋左鍵拖');
  expect(label({ ...wheel, ctrl: platform === 'other', meta: platform === 'mac' }, platform)).toBe(wheelLabel);
});

it.each([
  ['other', 'Ctrl+'],
  ['mac', '⌘'],
] as const)('distinguishes numpad labels from main keyboard labels on %s', (platform, prefix) => {
  const bindings = resolveBindings(undefined, platform);
  const mods = platform === 'mac' ? { meta: true } : { ctrl: true };
  expect(label(key('Equal', mods), platform)).toBe(`${prefix}=`);
  expect(label(key('NumpadAdd', mods), platform)).toBe(`${prefix}數字鍵盤 +`);
  expect(bindingHint('zoomOut', bindings, platform)).toBe(`${prefix}−／${prefix}數字鍵盤 −`);
  expect(bindingHint('zoomReset', bindings, platform)).toBe(`${prefix}0／${prefix}數字鍵盤 0`);
  expect(label(key('Numpad7'), platform)).toBe('數字鍵盤 7');
  expect(label(key('NumpadEnter'), platform)).toBe('數字鍵盤 Enter');
});

it('tracks a configured held key until release/blur and dispatches current shortcuts without rebinding listeners', () => {
  const doc = new EventTarget(),
    win = new EventTarget(),
    action = vi.fn();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { platform: 'Win32' });
  const overrides: InputOverrides = {
    spacePan: [mouse('middle', 'drag', { hold: 'KeyH' })],
    duplicate: [key('KeyJ', { ctrl: true })],
  };
  const unbind = bindCanvasKeys({ action, escape: vi.fn() });
  const send = (type: string, b: KeyBinding) =>
    doc.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), { code: b.key, repeat: false, ...event(b) }),
    );
  try {
    loadInputs(overrides);
    expect(send('keydown', key('Space'))).toBe(true);
    expect(send('keydown', key('KeyH'))).toBe(false);
    expect(isPanHeld(useInputs.getState())).toBe(true);
    expect(matchPointer(mouseEvent(mouse('middle', 'drag')), 'item', 'drag')).toBe('spacePan');
    send('keyup', key('KeyH'));
    expect(isPanHeld(useInputs.getState())).toBe(false);
    send('keydown', key('KeyH'));
    win.dispatchEvent(new Event('blur'));
    expect(isPanHeld(useInputs.getState())).toBe(false);
    expect(send('keydown', key('KeyD', { ctrl: true }))).toBe(true);
    expect(send('keydown', key('KeyJ', { ctrl: true }))).toBe(false);
    expect(action).toHaveBeenCalledExactlyOnceWith('duplicate', false);
  } finally {
    unbind();
  }
});
