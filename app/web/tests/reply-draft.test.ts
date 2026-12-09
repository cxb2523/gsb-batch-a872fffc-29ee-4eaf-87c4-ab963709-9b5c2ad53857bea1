import { expect, it, vi } from 'vitest';
import type { ThreadSummary } from '@sakkan/shared';
import { postMessage } from '../src/api/discussion';
vi.mock('../src/api/discussion', () => ({ postMessage: vi.fn() }));
import * as state from '../src/comments/state';
import { useReplies, setReplyText, sendReply, replyKey } from '../src/comments/replyDraft';
const thread = (session_id: string, work_id = 'work') => ({ session_id, work_id }) as ThreadSummary;
const draft = (t: ThreadSummary) => useReplies.getState()[replyKey(t)];
it('keeps unsent replies per work and session through close, Escape and work changes', () => {
  const a = thread('a'),
    b = thread('b'),
    copy = thread('a', 'another');
  setReplyText(a, '第一串');
  setReplyText(b, '第二串');
  state.viewThread('one');
  state.viewThread(null);
  state.viewThread('two');
  state.escapeComments();
  state.switchCommentWork('another');
  expect(draft(copy)).toBeUndefined();
  expect(draft(a).text).toBe('第一串');
  expect(draft(b).text).toBe('第二串');
});
it('sends a card reply asking the server to keep its current anchor and binding', async () => {
  const t = { ...thread('positioned'), anchor_x: 80, anchor_y: -20, anchor_item_id: 'item' };
  setReplyText(t, '回覆');
  await sendReply(t);
  expect(postMessage).toHaveBeenLastCalledWith(
    t.work_id,
    expect.objectContaining({
      keep_anchor: true,
      anchor_x: t.anchor_x,
      anchor_y: t.anchor_y,
      anchor_item_id: t.anchor_item_id,
      session_id: t.session_id,
      selections: [],
    }),
  );
  vi.mocked(postMessage).mockClear();
});
it('clears only the acknowledged reply, including after the card closes, and keeps later typing on retry', async () => {
  const t = thread('s'),
    other = thread('other');
  setReplyText(other, '其他串');
  setReplyText(t, '回覆');
  vi.mocked(postMessage).mockRejectedValueOnce(Error('offline'));
  await expect(sendReply(t)).rejects.toThrow('offline');
  expect(draft(t).text).toBe('回覆');
  const wait = Promise.withResolvers<void>();
  vi.mocked(postMessage).mockReturnValueOnce(wait.promise);
  const send = sendReply(t);
  state.viewThread(null);
  setReplyText(t, '回覆後記');
  wait.resolve();
  await send;
  expect(vi.mocked(postMessage).mock.calls[1]).toEqual(vi.mocked(postMessage).mock.calls[0]);
  expect(draft(t).text).toBe('後記');
  await sendReply(t);
  expect(draft(t)).toBeUndefined();
  expect(draft(other).text).toBe('其他串');
});
