import { isPan, type ActionId } from '../input/actions';
import { inputDebugEnabled, inputResult, whileInputDebugEnabled } from '../debugReport';
import { run } from '../api/workspace';
import { observeInput, traceInput, traceKey, keyWasHandled, type InputAction } from '../input/trace';
import { assignedKey, availableKey, editable, keyBinding, label } from '../input/match';
import { useInputs } from '../input/store';

export type ItemAction = 'clipboard' | 'download' | 'reveal' | 'duplicate' | 'delete';
export type ZoomAction = 'zoomIn' | 'zoomOut' | 'zoomReset';
export type GroupAction = 'createGroup' | 'ungroup' | 'arrangeGroup';
export type KeyboardAction = ItemAction | ZoomAction | GroupAction | 'undo' | 'redo' | 'toggleGridSnap';
export function bindCanvasKeys({
  action,
  escape,
}: {
  action: (action: KeyboardAction, repeat: boolean) => ReturnType<InputAction>;
  escape: (event: KeyboardEvent) => void | string;
}) {
  // Capture the binding at keydown (the recorder itself can change it). A task, unlike a
  // microtask, runs after *all* native and React listeners, including ones that stop propagation.
  const capture = (e: KeyboardEvent) => {
    if (!e.code) return;
    if (typeof HTMLInputElement !== 'undefined' && e.target instanceof HTMLInputElement && e.target.type === 'password')
      return;
    const id = assignedKey(e) ?? assignedKey(e, { fixed: true });
    if (!id) {
      if (
        (e.ctrlKey || e.altKey || e.metaKey || /^F(?:[1-9]|1[0-2])$/.test(e.code)) &&
        !/^(?:Control|Alt|Meta|Shift)(Left|Right)$/.test(e.code)
      ) {
        const result = inputResult(label(keyBinding(e)));
        setTimeout(() => {
          if (!keyWasHandled(e)) result('沒有對應的操作');
        }, 0);
      }
      return;
    }
    const result = traceInput({ id, binding: keyBinding(e) });
    setTimeout(() => {
      if (keyWasHandled(e)) return;
      if (e.isComposing || e.keyCode === 229) result?.('正在使用輸入法選字');
      else if (id === 'escape' && e.defaultPrevented) result?.();
      else if (editable(e.target))
        result?.(
          (e.target as Element).matches('.comment-input')
            ? '留言框有焦點，這個鍵交給輸入框'
            : '輸入框有焦點，這個鍵交給輸入框',
        );
      else if ((id === 'send' || id === 'newline') && !e.defaultPrevented) result?.('留言框沒有焦點');
      else result?.('這個鍵已交給其他控制項');
    }, 0);
  };
  const down = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!e.defaultPrevented && !e.isComposing) {
        const reason = escape(e);
        if (inputDebugEnabled) traceKey('escape', e)?.(reason);
      }
      return;
    }
    if (!availableKey(e)) return;
    const shortcut = assignedKey(e);
    if (shortcut) {
      e.preventDefault();
      const execute = () => action(shortcut as KeyboardAction, e.repeat);
      const pending = inputDebugEnabled ? observeInput(execute, traceKey(shortcut, e)) : execute();
      if (pending instanceof Promise) run(() => pending);
    }
    const { bindings, held } = useInputs.getState();
    if (Object.values(bindings).some((list) => list.some((b) => b.type === 'mouse' && b.hold === e.code))) {
      e.preventDefault();
      if (!e.repeat && !held.includes(e.code)) useInputs.setState({ held: [...held, e.code] });
    }
  };
  const up = (e: KeyboardEvent) => {
    const { held } = useInputs.getState();
    if (held.includes(e.code)) useInputs.setState({ held: held.filter((code) => code !== e.code) });
  };
  const blur = () => useInputs.setState({ held: [] });
  const unbindTrace = whileInputDebugEnabled(() => {
    window.addEventListener('keydown', capture, true);
    return () => window.removeEventListener('keydown', capture, true);
  });
  document.addEventListener('keydown', down);
  document.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  return () => {
    unbindTrace();
    document.removeEventListener('keydown', down);
    document.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
    blur();
  };
}
export function isPanHeld({ bindings, held }: ReturnType<typeof useInputs.getState>): boolean {
  return (Object.keys(bindings) as ActionId[]).some(
    (id) => isPan(id) && bindings[id].some((b) => b.type === 'mouse' && b.hold && held.includes(b.hold)),
  );
}
