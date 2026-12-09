import type { ResponseOf } from '@sakkan/shared';
export function watchNewMark(
  mode: ResponseOf<'getSettings'>['new_mark'] | null,
  selected: boolean,
  visible: boolean,
  seen: () => void,
) {
  if (mode === 'click') {
    if (selected) seen();
    return;
  }
  if (mode !== 'seen' || !visible) return;
  let timer: ReturnType<typeof setTimeout>;
  const cancel = () => clearTimeout(timer);
  const foreground = () => !document.hidden && document.hasFocus();
  const start = () => {
    cancel();
    if (foreground())
      timer = setTimeout(() => {
        if (foreground()) seen();
      }, 1500);
  };
  start();
  document.addEventListener('visibilitychange', start);
  window.addEventListener('focus', start);
  window.addEventListener('blur', cancel);
  return () => {
    cancel();
    document.removeEventListener('visibilitychange', start);
    window.removeEventListener('focus', start);
    window.removeEventListener('blur', cancel);
  };
}
