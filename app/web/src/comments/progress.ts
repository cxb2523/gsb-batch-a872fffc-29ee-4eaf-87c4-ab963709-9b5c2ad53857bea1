import { create } from 'zustand';
import type { ThreadProgress } from '@sakkan/shared';

type Display = { expanded: boolean; endedAt?: number };
export const useProgress = create<{
  byThread: Record<string, ThreadProgress>;
  display: Record<string, Display>;
}>(() => ({ byThread: {}, display: {} }));

export function applyProgress(progress: ThreadProgress) {
  const id = progress.thread_id;
  useProgress.setState((state) => {
    const previous = state.byThread[id];
    const sameTurn = previous?.started_at === progress.started_at;
    const byThread = { ...state.byThread, [id]: progress };
    if (sameTurn && previous.active === progress.active) return { byThread };
    // A completed snapshot replayed on reconnect has no end timestamp. Only time a finish we witnessed.
    const endedAt = sameTurn && previous.active && !progress.active ? Date.now() : undefined;
    return { byThread, display: { ...state.display, [id]: { expanded: progress.active, endedAt } } };
  });
}
export function toggleProgress(id: string) {
  useProgress.setState(({ display }) => {
    const current = display[id];
    return current ? { display: { ...display, [id]: { ...current, expanded: !current.expanded } } } : {};
  });
}
export function clearProgress() {
  useProgress.setState({ byThread: {}, display: {} });
}
export const useThreadProgress = (threadId: string) => useProgress((state) => state.byThread[threadId]);
