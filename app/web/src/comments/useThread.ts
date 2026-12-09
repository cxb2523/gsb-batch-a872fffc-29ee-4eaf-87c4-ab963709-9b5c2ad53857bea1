import { useEffect, useRef } from 'react';
import type { ThreadSummary } from '@sakkan/shared';
import { api } from '../api/client';
import { run } from '../api/workspace';
import { useComments } from './state';
export function useThread(t: ThreadSummary) {
  const { work_id: id, id: thread_id } = t;
  const revision = useComments((s) => s.revision),
    detail = useComments((s) => s.detail);
  const loaded = useRef(-1);
  useEffect(() => {
    let live = true;
    loaded.current = -1;
    run(async () => {
      const next = await api('getThread', { params: { id, thread_id } });
      if (live) {
        loaded.current = revision;
        useComments.setState({ detail: next });
      }
    });
    return () => {
      live = false;
    };
  }, [id, thread_id, revision, t.unread]);
  useEffect(() => {
    if (
      !t.unread ||
      detail?.thread.work_id !== id ||
      detail.thread.id !== thread_id ||
      !detail.thread.unread ||
      loaded.current !== revision
    )
      return;
    // A later user message is not a reply; acknowledge the last agent reply in the rendered detail.
    for (let i = detail.messages.length - 1; i >= 0; i--) {
      const { message } = detail.messages[i];
      if (message.role !== 'agent') continue;
      run(() => api('patchThread', { params: { id, thread_id }, body: { unread: false, seen_reply_id: message.id } }));
      break;
    }
  }, [detail, revision, id, thread_id, t.unread]);
  return detail;
}
