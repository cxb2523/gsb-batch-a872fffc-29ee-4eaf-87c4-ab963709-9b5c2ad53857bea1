import type { InputBinding } from '@sakkan/shared';
import { inputDebugEnabled, inputResult, type InputResult } from '../debugReport';
import { actionName, platformOf, type ActionId, type Gesture } from './actions';
import { keyBinding, label, readModifiers, mouseButton, type MouseInput } from './match';

export type Match = { id: ActionId; binding: InputBinding };
export const inputName = ({ id, binding }: Match, platform = platformOf()) =>
  `${label(binding, platform)} ${actionName(id, platform)}`;
export function traceInput(match: Match | null) {
  if (inputDebugEnabled && match) return inputResult(inputName(match));
}
export function traceMouse(id: ActionId, gesture: Gesture, e?: Partial<MouseInput>) {
  if (!inputDebugEnabled) return;
  const button = mouseButton(e?.button ?? 0) ?? 'left';
  return traceInput({
    id,
    binding: {
      type: 'mouse',
      gesture,
      button,
      ...readModifiers({ ctrlKey: !!e?.ctrlKey, altKey: !!e?.altKey, metaKey: !!e?.metaKey, shiftKey: !!e?.shiftKey }),
    },
  });
}
const claimed = new WeakSet<KeyboardEvent>();
export function traceKey(id: ActionId, e: KeyboardEvent) {
  if (!inputDebugEnabled || claimed.has(e)) return;
  claimed.add(e);
  return traceInput({ id, binding: keyBinding(e) });
}
export const keyWasHandled = (e: KeyboardEvent) => claimed.has(e);
// Keep only the reporting callback during a drag; never format or enqueue intermediate frames.
export function dragTrace(result?: InputResult) {
  if (!result) return;
  let started = false,
    ended = false;
  return {
    start() {
      if (!started && !ended) {
        started = true;
        result('開始');
      }
    },
    end(reason?: string | void) {
      if (!started || ended) return;
      ended = true;
      result(reason ? `結束：${reason}` : '結束：完成');
    },
  };
}
export type DragTrace = ReturnType<typeof dragTrace>;
export type ActionOutcome = void | string;
export type InputAction = () => ActionOutcome | Promise<ActionOutcome>;
// Preserve the normal error capsule and notice log; associate that same failure with this input as well.
export function observeInput(action: InputAction, result?: InputResult) {
  try {
    const value = action();
    if (!result) return value;
    if (value instanceof Promise)
      return value.then(result, (e: unknown) => {
        result(errorReason(e));
        throw e;
      });
    result(value);
  } catch (e) {
    result?.(errorReason(e));
    throw e;
  }
}
const errorReason = (e: unknown) => (e instanceof Error ? e.message : '操作失敗');
