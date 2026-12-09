import { create } from 'zustand';
import { workSchema, type Background, type Work } from '@sakkan/shared';
import { api } from './client';
import { run, useSpace } from './workspace';

type ImageSetting = Extract<Background, { kind: 'image' }>;
type Draft = { id: string; setting: Background };
export const useBackgroundDraft = create<{ draft: Draft | null }>(() => ({ draft: null }));
const remembered = new Map<string, ImageSetting>();
export function lastImage(id: string) {
  const cached = remembered.get(id);
  if (cached || import.meta.env.VITE_CANVAS_MOCK === '1') return cached;
  try {
    const raw = localStorage.getItem(`sakkan:last-image:${id}`);
    if (!raw) return;
    const b = workSchema.shape.background_json.parse(JSON.parse(raw));
    if (b.kind === 'image') {
      remembered.set(id, b);
      return b;
    }
  } catch {
    /* Storage may be unavailable. */
  }
}
export function rememberImage(id: string, b: ImageSetting) {
  remembered.set(id, b);
  if (import.meta.env.VITE_CANVAS_MOCK === '1') return;
  try {
    localStorage.setItem(`sakkan:last-image:${id}`, JSON.stringify(b));
  } catch {
    /* In-memory fallback. */
  }
}
let queue = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: Draft | undefined;
function enqueue(save: () => Promise<Work>, draft: Draft | null) {
  const task = queue.then(async () => {
    try {
      const work = await save();
      const scene = useSpace.getState().scene;
      if (scene?.work.id === work.id && scene.work.rev <= work.rev) useSpace.setState({ scene: { ...scene, work } });
      if (work.background_json.kind === 'image') rememberImage(work.id, work.background_json);
    } finally {
      if (useBackgroundDraft.getState().draft === draft) useBackgroundDraft.setState({ draft: null });
    }
  });
  queue = task.catch(() => {});
  return task;
}
export function flushBackground() {
  clearTimeout(timer);
  const draft = pending;
  pending = undefined;
  if (!draft) return queue;
  return enqueue(
    () => api('patchWork', { params: { id: draft.id }, body: { background_json: draft.setting } }, true),
    draft,
  );
}
export function previewBackground(id: string, setting: Background) {
  clearTimeout(timer);
  pending = { id, setting };
  useBackgroundDraft.setState({ draft: pending });
}
export function releaseBackground() {
  clearTimeout(timer);
  if (pending) timer = setTimeout(() => run(flushBackground), 400);
}
export async function uploadBackground(id: string, file: File) {
  await flushBackground();
  await enqueue(
    async () => api('putBackground', { params: { id }, body: new Uint8Array(await file.arrayBuffer()) }),
    null,
  );
}
