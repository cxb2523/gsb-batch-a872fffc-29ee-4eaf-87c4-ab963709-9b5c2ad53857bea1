import { rest } from '@sakkan/shared';
import { createStore } from 'zustand/vanilla';

export const restarting = createStore<'restart' | 'move' | null>(() => null);

// A fast in-process restart need not miss a single health poll. Distinguish the
// replacement from the old listener, including a rollback to the same paths.
async function generation() {
  const response = await fetch(rest.health.path, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
  const value = response.ok && response.headers.get('X-Sakkan-Generation');
  if (!value) throw new Error('無法確認 Sakkan 的啟動狀態');
  return value;
}
export async function restartFolders(move: boolean, change: () => Promise<unknown>) {
  const before = await generation();
  restarting.setState(move ? 'move' : 'restart');
  try {
    await change();
  } catch (error) {
    restarting.setState(null);
    throw error;
  }
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const current = await generation().catch(() => null);
    if (current && current !== before) break;
  }
  window.location.reload();
}

export const disconnected = createStore<boolean>(() => false);
let pending: Promise<boolean> | undefined;
let polling: ReturnType<typeof setInterval> | undefined;

async function probe() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  let offline = false;
  try {
    // A development proxy can still answer with 5xx after the Sakkan process is gone.
    const response = await fetch(rest.health.path, { cache: 'no-store', signal: controller.signal });
    offline = response.status >= 500;
  } catch {
    offline = true;
  } finally {
    clearTimeout(timeout);
  }
  if (restarting.getState()) return false;
  if (offline && !polling) polling = setInterval(() => void check(), 2000);
  if (!offline) {
    clearInterval(polling);
    polling = undefined;
  }
  disconnected.setState(offline);
  return offline;
}
function check() {
  return (pending ??= probe().finally(() => {
    pending = undefined;
  }));
}
export function checkConnection() {
  // Both streams and multiple simultaneous failed requests share one probe and one retry clock.
  if (restarting.getState()) return Promise.resolve(false);
  return disconnected.getState() ? Promise.resolve(true) : check();
}
