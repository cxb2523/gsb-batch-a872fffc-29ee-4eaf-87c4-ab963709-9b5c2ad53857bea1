import { assertMessageFits } from '@sakkan/shared';
import { ulid } from 'ulid';
import { newSession, postMessage } from '../api/discussion';
import { select, toast, useSpace } from '../api/workspace';
import type { Drawing } from '../canvas/pen/drawing';
import type { MediaSession } from '../canvas/media/session';
import { captureSelections } from './capture';
import { deletedMark, type Mark } from './model';
import { waitForModelSave } from './modelChoice';
import { editDraft, finishDraft, updateOwnedDraft, useComments } from './state';

export async function sendDraft(marks: Mark[], drawing: Drawing, media?: MediaSession | null) {
  const { draft, sending } = useComments.getState();
  if (!draft) return '沒有留言草稿';
  if (!draft.target.agentId) return '沒有選擇 agent';
  if (!draft.text.trim()) return '留言是空的';
  if (sending) return '留言正在送出';
  const id = draft.workId,
    agent_id = draft.target.agentId;
  const active = () => useSpace.getState().scene?.work.id === id && useComments.getState().draft?.id === draft.id;
  if (!active()) return '作品或草稿已切換';
  const live = marks.filter((m) => !deletedMark(m, useSpace.getState().scene!.items));
  if (live.length !== marks.length) {
    editDraft({ marks: live, pending: undefined });
    const reason = '這張圖已刪除，已移除選區。請確認後再送出。';
    toast(reason);
    return reason;
  }
  useComments.setState({ sending: true, menu: false, modelMenu: null });
  try {
    const modelSave = draft.target.sessionId && waitForModelSave(id, draft.target.sessionId);
    if (modelSave) await modelSave;
    if (!active()) return '作品或草稿已切換';
    // A suffix typed during the first send remains a separate, unsent draft.
    let request =
      draft.pending &&
      draft.pending.body.session_id === draft.target.sessionId &&
      draft.text.startsWith(draft.pending.text)
        ? draft.pending
        : undefined;
    if (!request) {
      const selections = await captureSelections(id, marks, drawing, media);
      if (!active()) return '作品或草稿已切換';
      let session_id = draft.target.sessionId;
      if (!session_id) {
        const session = await newSession(id, agent_id, draft.modelChoice);
        session_id = session.id;
        updateOwnedDraft(draft, (current) => ({
          draft: { ...current, target: { agentId: agent_id, sessionId: session.id }, modelChoice: undefined },
        }));
        if (!active()) return '作品或草稿已切換';
      }
      const first = marks[0];
      const rect = first?.world_rect_json;
      request = {
        text: draft.text,
        body: {
          client_key: ulid(),
          session_id,
          text: draft.text,
          selections,
          anchor_x: rect ? rect.x + rect.w : draft.point.x,
          anchor_y: rect?.y ?? draft.point.y,
          ...(first?.item_id ? { anchor_item_id: first.item_id } : {}),
        },
      };
    }
    try {
      assertMessageFits(request.body);
    } catch (error) {
      updateOwnedDraft(draft, (current) => ({ draft: { ...current, pending: undefined } }));
      throw error;
    }
    if (request !== draft.pending) editDraft({ pending: request });
    await postMessage(id, request.body);
    if (active()) select(null);
    finishDraft(draft, request.text);
  } finally {
    updateOwnedDraft(draft, () => ({ sending: false }));
  }
}
