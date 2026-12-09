import type { InputBinding } from '@sakkan/shared';
import {
  actionPlace,
  actions,
  isComment,
  platformOf,
  type ActionId,
  type Gesture,
  type Modifiers,
  type MouseBinding,
  type Platform,
} from './actions';
import { matchOrder, resolveBindings, useInputs, type Bindings } from './store';

export type KeyEvent = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'> &
  Partial<Pick<KeyboardEvent, 'target' | 'defaultPrevented' | 'isComposing'>>;
export type MouseInput = Pick<MouseEvent, 'button' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>;
export type Location = 'blank' | 'item';
type Options = { bindings?: Bindings; platform?: Platform; held?: readonly string[]; fixed?: boolean };
export const readModifiers = (e: Pick<MouseInput, 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>): Modifiers => ({
  ctrl: e.ctrlKey,
  shift: e.shiftKey,
  alt: e.altKey,
  meta: e.metaKey,
});
// Some macOS devices report the secondary button for a Control-left press. Keep Control and all other modifiers.
export function canonicalMouse(binding: MouseBinding, platform = platformOf()): MouseBinding {
  return platform === 'mac' && binding.ctrl && binding.button === 'right' ? { ...binding, button: 'left' } : binding;
}
export function sameBinding(a: InputBinding, b: InputBinding, platform = platformOf()): boolean {
  if (a.ctrl !== b.ctrl || a.shift !== b.shift || a.alt !== b.alt || a.meta !== b.meta) return false;
  if (a.type === 'mouse' && b.type === 'mouse')
    return (
      canonicalMouse(a, platform).button === canonicalMouse(b, platform).button &&
      a.gesture === b.gesture &&
      a.hold === b.hold
    );
  if (a.type === 'key' && b.type === 'key') return a.key === b.key;
  return a.type === 'wheel' && b.type === 'wheel';
}
const bindingsOf = (o: Options) =>
  o.bindings ?? (o.platform ? resolveBindings(useInputs.getState().inputs, o.platform) : useInputs.getState().bindings);
export function editable(target?: EventTarget | null): boolean {
  return (
    typeof Element !== 'undefined' &&
    target instanceof Element &&
    (!!target.closest('input,textarea,select') || ('isContentEditable' in target && target.isContentEditable === true))
  );
}
export function availableKey(e: KeyEvent, platform = platformOf()) {
  if (!e.code || e.defaultPrevented || e.isComposing) return false;
  if (!editable(e.target)) return true;
  // Reserve the physical keystroke for text editing even if it was rebound to a different action.
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return false;
  if (e.code === 'Delete' || e.code === 'Backspace' || e.code === 'Space') return false;
  const primary = platform === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!primary || e.altKey) return true;
  if (e.code === 'KeyZ') return false;
  if (platform !== 'mac') {
    if (e.code === 'KeyV' && e.shiftKey) return false; // Paste as plain text.
    if (!e.shiftKey && (e.code === 'KeyY' || e.code === 'Insert')) return false;
  }
  return e.shiftKey || !['KeyA', 'KeyC', 'KeyV', 'KeyX'].includes(e.code);
}
function lookup<T extends InputBinding>(
  event: T,
  options: Options,
  place?: Location,
): { id: ActionId; binding: T } | null {
  const bindings = bindingsOf(options);
  const platform = options.platform ?? platformOf();
  for (const id of matchOrder(bindings)) {
    if (Boolean(actions[id].fixed) !== Boolean(options.fixed)) continue;
    const scope = actionPlace(id, event.type === 'mouse' ? event.gesture : event.type);
    if (place && scope !== 'any' && scope !== place) continue;
    const binding = bindings[id].find((binding) => sameBinding(binding, event, platform)) as T | undefined;
    if (binding) return { id, binding };
  }
  return null;
}
export const keyBinding = (e: KeyEvent) => ({ type: 'key' as const, key: e.code, ...readModifiers(e) });
export const assignedKey = (e: KeyEvent, options: Options = {}) => lookup(keyBinding(e), options)?.id ?? null;
export function matchKey(e: KeyEvent, options: Options = {}): ActionId | null {
  return availableKey(e, options.platform) ? assignedKey(e, options) : null;
}
export const mouseButton = (button: number): MouseBinding['button'] | undefined =>
  (['left', 'middle', 'right'] as const)[button];
// Dismissal/primary UI presses stay fixed; remapped comment clicks also count as secondary presses.
export function outsideClick(e: MouseInput): 'primary' | 'secondary' | null {
  if (isComment(matchPointer(e, 'blank', 'click'))) return 'secondary';
  return fixedOutsideClick(e);
}
export function fixedOutsideClick(e: Pick<MouseInput, 'button'>): 'primary' | 'secondary' | null {
  const button = mouseButton(e.button);
  return button === 'left' ? 'primary' : button === 'right' ? 'secondary' : null;
}
export function pointerBinding(e: MouseInput, place: Location, gesture: Gesture, options: Options = {}) {
  const button = mouseButton(e.button);
  if (!button) return null;
  const held = options.held ?? useInputs.getState().held;
  const input: MouseBinding = { type: 'mouse', button, gesture, ...readModifiers(e) };
  // An explicit hold wins over a binding with the same button and modifiers that has no hold.
  for (const hold of [...held, undefined]) {
    const found = lookup({ ...input, hold }, options, place);
    if (found) return found;
  }
  return null;
}
export function matchPointer(e: MouseInput, place: Location, gesture: Gesture, options: Options = {}): ActionId | null {
  return pointerBinding(e, place, gesture, options)?.id ?? null;
}
export function matchWheel(e: Pick<WheelEvent, 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>, options: Options = {}) {
  return lookup({ type: 'wheel', ...readModifiers(e) }, options)?.id ?? null;
}

export const clickDistance = 6;
export const doubleClickTime = 300;
export const areaHoldTime = 200;
export type PointerSample = Pick<
  PointerEvent,
  'pointerId' | 'button' | 'buttons' | 'clientX' | 'clientY' | 'timeStamp'
>;
export const movedEnough = (from: { x: number; y: number }, e: { clientX: number; clientY: number }) =>
  Math.max(Math.abs(e.clientX - from.x), Math.abs(e.clientY - from.y)) >= clickDistance;
export function trackPointer(start: PointerSample) {
  const from = { x: start.clientX, y: start.clientY };
  let dragged = false;
  const move = (e: PointerSample) => {
    if (e.pointerId === start.pointerId) dragged ||= movedEnough(from, e);
    return dragged;
  };
  return {
    move,
    release(e: PointerSample, longPress = false): 'click' | 'drag' | null {
      if (e.pointerId !== start.pointerId || (e.button !== start.button && e.buttons)) return null;
      return move(e) || (longPress && e.timeStamp - start.timeStamp >= areaHoldTime) ? 'drag' : 'click';
    },
  };
}
export function clickSequence() {
  let last: { binding: MouseBinding; place: Location; e: PointerSample } | null = null;
  return {
    click(binding: MouseBinding, place: Location, e: PointerSample): 'click' | 'double' {
      if (
        last &&
        last.place === place &&
        sameBinding(last.binding, binding) &&
        e.timeStamp - last.e.timeStamp <= doubleClickTime &&
        !movedEnough({ x: last.e.clientX, y: last.e.clientY }, e)
      ) {
        last = null;
        return 'double';
      }
      last = { binding, place, e };
      return 'click';
    },
    clear() {
      last = null;
    },
  };
}

const keyLabels: Record<string, string> = {
  Equal: '=',
  Minus: '−',
  NumpadAdd: '+',
  NumpadSubtract: '−',
  Space: '空白鍵',
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};
function keyLabel(code: string, mac: boolean) {
  if (mac && code === 'Backspace') return '⌫';
  if (mac && code === 'Delete') return '⌦';
  const numpad = 'Numpad';
  if (code.startsWith(numpad)) return `數字鍵盤 ${keyLabels[code] ?? code.slice(numpad.length)}`;
  return keyLabels[code] ?? code.replace(/^(?:Key|Digit)(?=[A-Z0-9]$)/, '');
}
export function label(binding: InputBinding, platform = platformOf(), detail: 'full' | 'compact' = 'full'): string {
  const { ctrl, shift, alt, meta } = binding;
  const mac = platform === 'mac';
  if (binding.type === 'key') {
    const mods = mac
      ? [ctrl && '⌃', alt && '⌥', meta && '⌘', shift && '⇧']
      : [ctrl && 'Ctrl', shift && 'Shift', alt && 'Alt', meta && 'Win'];
    return [...mods.filter(Boolean), keyLabel(binding.key, mac)].join(mac ? '' : '+');
  }
  const mods = [
    ctrl && (mac ? 'Control' : 'Ctrl'),
    shift && 'Shift',
    alt && (mac ? 'Option' : 'Alt'),
    meta && (mac ? '⌘' : 'Win'),
  ];
  if (binding.type === 'wheel') return [...mods.filter(Boolean), '滾輪'].join('＋');
  const button = { left: '左鍵', middle: '中鍵', right: '右鍵' }[binding.button];
  const gesture = { click: detail === 'compact' ? '' : '點一下', double: '雙擊', drag: '拖' }[binding.gesture];
  return [...mods, binding.hold && `按住${keyLabel(binding.hold, mac)}`, button + gesture].filter(Boolean).join('＋');
}
export function bindingHint(id: ActionId, bindings: Bindings, platform = platformOf()) {
  return [...new Set(bindings[id].map((binding) => label(binding, platform)))].join('／');
}
