import { ulid } from 'ulid';
import { recentSession } from '../api/discussion';
import { create } from 'zustand';
import type { RequestOf, ResponseOf, ModelChoice } from '@sakkan/shared';
import { type Point, type Scene } from '../canvas/geometry';
import { clearProgress } from './progress';
import { defaultTarget, remainingText, type Mark, type Rect, type Target } from './model';

type Draft = {
  pending?: { text: string; body: RequestOf<'createMessage'>['body'] };
  id: string;
  workId: string;
  point: Point;
  release: Point;
  frame?: Rect;
  outlines: Rect[];
  panel?: Point;
  marks: Mark[];
  target: Target;
  modelChoice?: ModelChoice;
  text: string;
};
type State = {
  draft: Draft | null;
  hidden: boolean;
  drawing: Rect | null;
  picking: boolean;
  menu: boolean;
  modelMenu: string | null;
  threadId: string | null;
  detail: ResponseOf<'getThread'> | null;
  revision: number;
  sending: boolean;
};
const initial: State = {
  draft: null,
  hidden: false,
  drawing: null,
  menu: false,
  modelMenu: null,
  picking: false,
  threadId: null,
  detail: null,
  revision: 0,
  sending: false,
};
export const useComments = create<State>(() => initial);
type DraftSlot = Pick<State, 'draft' | 'sending'>;
const workDrafts = new Map<string, DraftSlot>();
// The list, bubbles and permission alert all navigate the same canvas.
let threadSelection = 0;
let cancelThreadPan: (() => void) | undefined;
export function nextThreadSelection(cancel?: () => void) {
  cancelThreadPan?.();
  cancelThreadPan = cancel;
  const selected = ++threadSelection;
  return () => selected === threadSelection;
}
export function resetComments() {
  clearProgress();
  nextThreadSelection();
  workDrafts.clear();
  useComments.setState(initial);
}
// Async results belong to the same draft even while its work is put away.
export function updateOwnedDraft(owner: Draft, change: (current: Draft) => Partial<DraftSlot>) {
  const active = useComments.getState();
  const slot = active.draft?.workId === owner.workId ? active : workDrafts.get(owner.workId);
  if (slot?.draft?.id !== owner.id) return;
  const patch = change(slot.draft);
  if (slot === active) useComments.setState(patch);
  else if (patch.draft === null) workDrafts.delete(owner.workId);
  else workDrafts.set(owner.workId, { draft: slot.draft, sending: slot.sending, ...patch });
}
export function finishDraft(sent: Draft, text: string) {
  updateOwnedDraft(sent, (current) => {
    const rest = remainingText(current.text, text);
    return {
      sending: false,
      draft: rest
        ? {
            ...current,
            id: ulid(),
            text: rest,
            marks: [],
            outlines: [],
            frame: undefined,
            panel: undefined,
            pending: undefined,
          }
        : null,
    };
  });
}
export function switchCommentWork(id: string) {
  clearProgress();
  nextThreadSelection();
  const { draft, picking, sending } = useComments.getState();
  if (draft && !picking) workDrafts.set(draft.workId, { draft, sending });
  const restored = workDrafts.get(id);
  workDrafts.delete(id);
  useComments.setState({ ...initial, ...restored, hidden: !!restored?.draft });
}
function sameMark(a: Mark, b: Mark) {
  const r = a.world_rect_json,
    s = b.world_rect_json;
  return (
    a.kind === b.kind &&
    a.item_id === b.item_id &&
    a.group?.id === b.group?.id &&
    a.group?.name === b.group?.name &&
    r.x === s.x &&
    r.y === s.y &&
    r.w === s.w &&
    r.h === s.h
  );
}
export function beginDraft(
  scene: Scene,
  point: Point,
  incoming: Mark[],
  add: boolean,
  frame?: Rect,
  release: Point = point,
  keepPanel = false,
) {
  const { draft, sending, hidden } = useComments.getState();
  if (sending) return '留言正在送出';
  const marks = add && draft ? [...draft.marks] : [];
  for (const mark of incoming)
    if (mark.kind !== 'element' || !marks.some((m) => m.kind === 'element' && m.item_id === mark.item_id))
      marks.push(mark);
  const outlines = add && draft ? [...draft.outlines] : [];
  if (
    frame &&
    (incoming.length > 1 ||
      incoming.some(
        ({ world_rect_json: r }) => r.x !== frame.x || r.y !== frame.y || r.w !== frame.w || r.h !== frame.h,
      ))
  )
    outlines.push(frame);
  const target =
    draft?.target ?? defaultTarget(scene.agents, scene.sessions, scene.threads, recentSession(scene.work.id));
  const resume =
    hidden &&
    draft?.workId === scene.work.id &&
    draft.marks.length === marks.length &&
    marks.every((m, i) => sameMark(m, draft.marks[i])) &&
    (marks.length > 0 || (point.x === draft.point.x && point.y === draft.point.y));
  useComments.setState({
    draft: {
      id: resume ? draft.id : ulid(),
      pending: resume ? draft.pending : undefined,
      workId: scene.work.id,
      point,
      release,
      frame,
      outlines,
      panel: !hidden || keepPanel ? draft?.panel : undefined,
      marks,
      target,
      modelChoice: draft?.modelChoice,
      text: draft?.text ?? '',
    },
    picking: !draft,
    menu: false,
    modelMenu: null,
    hidden: false,
    drawing: null,
  });
}
export function editDraft(
  fields: Partial<Pick<Draft, 'text' | 'target' | 'marks' | 'pending' | 'panel' | 'modelChoice'>>,
) {
  const { draft } = useComments.getState();
  if (!draft) return;
  const changed =
    fields.target &&
    (fields.target.agentId !== draft.target.agentId || fields.target.sessionId !== draft.target.sessionId);
  useComments.setState({
    draft: { ...draft, ...fields, ...(changed ? { id: ulid(), pending: undefined, modelChoice: undefined } : {}) },
    ...(changed ? { modelMenu: null, sending: false } : {}),
  });
}
export function viewThread(threadId: string | null) {
  nextThreadSelection();
  useComments.setState({ threadId, hidden: true, menu: false, modelMenu: null, detail: null });
}
export function closeThread(threadId: string) {
  const s = useComments.getState();
  if (s.threadId === threadId)
    useComments.setState({
      threadId: null,
      detail: null,
      ...(s.modelMenu === `thread:${threadId}` ? { modelMenu: null } : {}),
    });
}
export function escapeComments() {
  const s = useComments.getState();
  if (s.picking) {
    useComments.setState({ picking: false, draft: null });
    return 'draft';
  }
  if (s.modelMenu) useComments.setState({ modelMenu: null });
  else if (s.menu) useComments.setState({ menu: false });
  else if ((!s.hidden && s.draft) || s.drawing) {
    if (!s.sending) useComments.setState({ draft: s.hidden ? s.draft : null, drawing: null });
    else return 'sending';
    return 'draft';
  } else if (s.threadId) useComments.setState({ threadId: null, detail: null });
  else return false;
  return true;
}
