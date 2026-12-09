import type { RequestOf } from '@sakkan/shared';
import { api } from './api/client';

type Source = RequestOf<'postDebugLog'>['body']['source'];
export let inputDebugEnabled = false;
const maxMessage = 8192;
let generation = 0;
const lines: string[] = [];
let batchTimer: ReturnType<typeof setTimeout> | undefined;
let wheelTimer: ReturnType<typeof setTimeout> | undefined;
const wheels = new Map<string, Map<string, number>>();

const debugListeners = new Set<() => void>();
// Debug-only listeners (notably key capture) do no work at all during normal input.
export function whileInputDebugEnabled(attach: () => () => void) {
  let detach: (() => void) | undefined;
  const update = () => {
    detach?.();
    detach = inputDebugEnabled ? attach() : undefined;
  };
  debugListeners.add(update);
  update();
  return () => {
    debugListeners.delete(update);
    detach?.();
  };
}

export function setDebugReports(debug: boolean) {
  if (inputDebugEnabled === debug) return;
  inputDebugEnabled = debug;
  generation++;
  for (const update of debugListeners) update();
  if (!debug) {
    clearTimeout(batchTimer);
    clearTimeout(wheelTimer);
    batchTimer = wheelTimer = undefined;
    lines.length = 0;
    wheels.clear();
  }
}
function report(source: Source, message: string) {
  if (!inputDebugEnabled || !message) return;
  // Do not use workspace.run: reporting failure must not create another failure capsule.
  void api('postDebugLog', { body: { source, message: message.slice(0, maxMessage) } }, true).catch(() => {});
}
function flushInputs() {
  let length = 0,
    count = 0;
  for (const line of lines) {
    if (length + line.length > maxMessage) break;
    length += line.length + 1;
    count++;
  }
  report('input', lines.splice(0, count).join('\n'));
  batchTimer = lines.length ? setTimeout(flushInputs, 300) : undefined;
}
export function reportInput(line: string) {
  if (!inputDebugEnabled) return;
  lines.push(line.replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, maxMessage));
  batchTimer ??= setTimeout(flushInputs, 300);
}
export type InputResult = (reason?: string | void) => void;
export function inputResult(prefix: string): InputResult {
  const session = generation;
  return (reason) => {
    if (session === generation && inputDebugEnabled) reportInput(`${prefix}：${reason || '完成'}`);
  };
}
export function reportWheel(prefix: string, outcome: string) {
  if (!inputDebugEnabled) return;
  const counts = wheels.get(prefix) ?? new Map<string, number>();
  wheels.set(prefix, counts);
  counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => {
    for (const [name, counts] of wheels)
      reportInput(`${name}：${Array.from(counts, ([what, n]) => `${what} ${n} 次`).join('、')}`);
    wheels.clear();
  }, 500);
}
export function reportFailure(message: string) {
  report('notice', message);
}
export function bindDebugReports(target: EventTarget) {
  const onError = (e: Event) => {
    const { error, message, filename, lineno, colno } = e as ErrorEvent;
    report(
      'error',
      error instanceof Error
        ? error.stack || error.message
        : [message, filename && `${filename}:${lineno}:${colno}`].filter(Boolean).join(' '),
    );
  };
  const onRejection = (e: Event) => {
    const { reason } = e as PromiseRejectionEvent;
    report(
      'unhandledrejection',
      reason instanceof Error
        ? reason.stack || reason.message
        : typeof reason === 'string'
          ? reason
          : 'Promise 被拒絕，未提供錯誤訊息',
    );
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
