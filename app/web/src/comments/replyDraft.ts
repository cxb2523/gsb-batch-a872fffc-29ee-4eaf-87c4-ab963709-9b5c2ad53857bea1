import { create } from 'zustand';
import { ulid } from 'ulid';
import type { ThreadSummary } from '@sakkan/shared';
import { postMessage } from '../api/discussion';
import { waitForModelSave } from './modelChoice';
import { remainingText } from './model';

type Reply = { text: string; busy: boolean; pending?: { key: string; text: string } };
type Recipient = Pick<ThreadSummary, 'work_id' | 'session_id'>;
export const replyKey = (t: Recipient) => `${t.work_id}:${t.session_id}`;
const empty: Reply = { text: '', busy: false };
export const useReplies = create<Record<string, Reply>>(() => ({}));
function update(id: string, fields: Partial<Reply>) {
  useReplies.setState((state) => ({ [id]: { ...empty, ...state[id], ...fields } }));
}
export function setReplyText(t: Recipient, text: string) {
  update(replyKey(t), { text });
}
export async function sendReply(t: ThreadSummary) {
  const id = replyKey(t),
    current = useReplies.getState()[id];
  if (!current?.text.trim()) return '留言是空的';
  if (current.busy) return '回覆正在送出';
  const pending = current.pending ?? { key: ulid(), text: current.text };
  update(id, { busy: true, pending });
  try {
    await waitForModelSave(t.work_id, t.session_id)?.catch(() => undefined);
    await postMessage(t.work_id, {
      client_key: pending.key,
      text: pending.text,
      selections: [],
      session_id: t.session_id,
      keep_anchor: true,
      anchor_x: t.anchor_x,
      anchor_y: t.anchor_y,
      ...(t.anchor_item_id ? { anchor_item_id: t.anchor_item_id } : {}),
    });
    const rest = remainingText(useReplies.getState()[id].text, pending.text);
    if (rest) update(id, { text: rest, pending: undefined });
    else {
      const next = { ...useReplies.getState() };
      delete next[id];
      useReplies.setState(next, true);
    }
  } finally {
    if (useReplies.getState()[id]) update(id, { busy: false });
  }
}
