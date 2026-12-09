import { create } from 'zustand';
import { patch, run, toast, useSpace } from '../../api/workspace';
import { maskLimits, maskOf, type SoftMaskStroke } from './softMask';
import type { Tile } from '../geometry';

// One PATCH per gesture (possibly several clipped segments), with a separate history step for the next gesture.
type Edit = { add: SoftMaskStroke[] | null; sent?: { rev: number; strokes: SoftMaskStroke[] } };
type Draft = { queue: Edit[]; active: SoftMaskStroke[] };
export const useMaskDrafts = create<ReadonlyMap<string, Draft>>(() => new Map());
const initial: Draft = { queue: [], active: [] };
function update(id: string, f: (d: Draft) => Draft) {
  useMaskDrafts.setState((m) => {
    const next = new Map(m),
      d = f(m.get(id) ?? initial);
    if (d.queue.length || d.active.length) next.set(id, d);
    else next.delete(id);
    return next;
  }, true);
}
export const previewGesture = (id: string, active: SoftMaskStroke[]) => update(id, (d) => ({ ...d, active }));
export function previewStrokes(t: Tile, draft?: Draft) {
  const mask = maskOf(t);
  if (!draft) return mask.disabled ? [] : mask.strokes;
  let strokes = mask.strokes;
  for (const edit of draft.queue) {
    // SSE can install our own PATCH before the HTTP response. Do not paint that gesture twice.
    if (
      edit.sent &&
      t.rev > edit.sent.rev &&
      strokes.length === edit.sent.strokes.length &&
      strokes.every(
        (s, i) =>
          s.mode === edit.sent!.strokes[i].mode &&
          s.size === edit.sent!.strokes[i].size &&
          s.softness === edit.sent!.strokes[i].softness &&
          s.points.length === edit.sent!.strokes[i].points.length &&
          s.points.every((v, j) => v === edit.sent!.strokes[i].points[j]),
      )
    )
      continue;
    strokes = edit.add ? [...strokes, ...edit.add] : [];
  }
  return [...strokes, ...draft.active];
}
async function drain(work: string, id: string) {
  let edit: Edit | undefined;
  while ((edit = useMaskDrafts.getState().get(id)?.queue[0])) {
    try {
      const scene = useSpace.getState().scene,
        live = scene?.items.find((t) => t.id === id);
      if (scene?.work.id !== work || !live || live.locked) throw Error('圖卡已切換、鎖定或刪除，無法保存遮罩');
      const strokes = edit.add ? [...maskOf(live).strokes, ...edit.add] : [];
      if (strokes.length > maskLimits.strokes || strokes.reduce((n, s) => n + s.points.length, 0) > maskLimits.coords)
        throw Error('遮罩筆畫已達上限');
      edit.sent = { rev: live.rev, strokes };
      await patch(work, id, { rev: live.rev, data_json: { ...live.data_json, soft_mask: { strokes } } });
    } catch (e) {
      toast(e instanceof Error ? e.message : '無法保存遮罩');
    } finally {
      update(id, (d) => ({ ...d, queue: d.queue.slice(1) }));
    }
  }
}
export function commitGesture(work: string, id: string, add: SoftMaskStroke[] | null) {
  const busy = !!useMaskDrafts.getState().get(id)?.queue.length;
  update(id, (d) => ({ active: [], queue: [...d.queue, { add }] }));
  if (!busy) run(() => drain(work, id));
}
