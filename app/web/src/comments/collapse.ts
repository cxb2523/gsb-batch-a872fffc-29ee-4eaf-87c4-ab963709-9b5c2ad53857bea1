import type { ThreadSummary } from '@sakkan/shared';
import { api } from '../api/client';
import { applyThread, run, toast, useSpace } from '../api/workspace';
import { closeThread } from './state';

const bubbleWaitFrames = 10;
async function setHidden(t: ThreadSummary, hidden: boolean) {
  applyThread(await api('patchThread', { params: { id: t.work_id, thread_id: t.id }, body: { hidden } }));
}
export async function collapseThread(t: ThreadSummary) {
  closeThread(t.id);
  await setHidden(t, true);
  toast(
    '已收起氣泡',
    () => {
      useSpace.setState({ notice: null });
      run(() => setHidden(t, false));
    },
    '復原',
  );
}
function bubbleElement(id: string) {
  return new Promise<HTMLElement | null>((resolve) => {
    let frames = 0;
    const look = () => {
      const bubble = document.querySelector<HTMLElement>(`[data-thread="${id}"]`);
      if (bubble || ++frames > bubbleWaitFrames) resolve(bubble);
      else requestAnimationFrame(look);
    };
    look();
  });
}
// A collapsed thread has no bubble on the canvas, so it is put back before anything can jump to it.
export async function revealThread(t: ThreadSummary) {
  if (t.hidden) await setHidden(t, false);
  return bubbleElement(t.id);
}
