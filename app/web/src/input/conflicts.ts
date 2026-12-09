import type { InputBinding } from '@sakkan/shared';
import {
  actionIds,
  actionPlace,
  bindingKind,
  platformOf,
  type ActionId,
  type KeyBinding,
  type Place,
  type Platform,
} from './actions';
import { sameBinding } from './match';
import type { Bindings } from './store';

export const placesOverlap = (a: Place, b: Place) => a === 'any' || b === 'any' || a === b;
export function findConflicts(id: ActionId, binding: InputBinding, bindings: Bindings, platform = platformOf()) {
  const kind = bindingKind(binding);
  return actionIds.filter(
    (other) =>
      id !== other &&
      placesOverlap(actionPlace(id, kind), actionPlace(other, kind)) &&
      bindings[other].some((assigned) => sameBinding(binding, assigned, platform)),
  );
}

// Browser/OS shortcuts that cannot be captured reliably by a page. Esc is fixed and cancels recording.
export const browserReservedKeys = {
  ctrl: ['KeyW', 'KeyT', 'KeyN', 'Tab'],
  ctrlShift: ['KeyN', 'KeyT', 'Tab'],
  alt: ['F4'],
  macMeta: ['KeyW', 'KeyT', 'KeyN', 'KeyQ'],
} as const;
export function isBrowserReserved(binding: InputBinding, platform: Platform): boolean {
  if (binding.type !== 'key') return false;
  const { key, ctrl, alt, shift, meta } = binding;
  const has = (keys: readonly KeyBinding['key'][]) => keys.includes(key);
  return (
    (ctrl && !alt && !meta && has(shift ? browserReservedKeys.ctrlShift : browserReservedKeys.ctrl)) ||
    (alt && !ctrl && !shift && !meta && has(browserReservedKeys.alt)) ||
    (platform === 'mac' && meta && !ctrl && !shift && !alt && has(browserReservedKeys.macMeta))
  );
}
export function isRecordableKey(binding: KeyBinding, platform: Platform) {
  return binding.key !== 'Escape' && !isBrowserReserved(binding, platform);
}
