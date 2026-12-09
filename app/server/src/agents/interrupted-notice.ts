import { SAKKAN_AUTHOR } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';

export const unfinishedPrefix = '這則留言沒有完成：';
export const unfinishedTurnPrefix = '這個對話的上一輪沒有完成：';

// Recovery can be repeated if the notice was saved but releasing the lease failed. Several
// queued messages in the same thread may predate that notice: use the claim event, not their creation time.
export function hasRecoveryNotice(h: WorkHandle, thread: string, id?: string) {
  if (!id)
    return h.db
      .prepare(`SELECT 1 FROM messages WHERE thread_id=? AND role='agent' AND author=? AND instr(text,?)=1`)
      .get(thread, SAKKAN_AUTHOR, unfinishedTurnPrefix);
  if (!h.db.prepare('SELECT 1 FROM interrupted_messages WHERE input_id=?').get(id)) return false;
  return h.db
    .prepare(
      `SELECT 1 FROM events WHERE type='message.created' AND seq > COALESCE((
        SELECT MIN(seq) FROM events WHERE type='message.status' AND json_extract(payload_json,'$.id')=?
        AND json_extract(payload_json,'$.status')='claimed'), 0)
      AND json_extract(payload_json,'$.thread_id')=? AND json_extract(payload_json,'$.author')=?
      AND (instr(json_extract(payload_json,'$.text'),?)=1 OR instr(json_extract(payload_json,'$.text'),?)=1) LIMIT 1`,
    )
    .get(id, thread, SAKKAN_AUTHOR, unfinishedPrefix, `留言 ${id} 沒有完成：`);
}
