import { SAKKAN_AUTHOR, type RequestOf } from '@sakkan/shared';
import { getSession } from '../db/agents.js';
import { agentReply, hasMessageAnswer } from '../db/discussion.js';
import { claimMessages, resolveMessages, retainClaim } from '../db/feedback.js';
import type { WorkHandle } from '../works/catalog.js';
import type { AgentInput } from './adapter.js';
import { turnInput } from './input.js';
import { unfinishedPrefix } from './interrupted-notice.js';

type TurnEnd = Pick<RequestOf<'piSettled'>['body'], 'cursor' | 'text' | 'delivery'>;
type Receipt = { cursor: string; batch_id: string; delivered: boolean; previous?: string };
type Part = { id: string; input: AgentInput };
const receiptPrefix = 'pi-batch:';
const readState = (h: WorkHandle, id: string) =>
  h.db.prepare('SELECT * FROM terminal_state WHERE session_id=?').get(id);
function readReceipt(cursor: unknown): Receipt | undefined {
  if (typeof cursor === 'string' && cursor.startsWith(receiptPrefix))
    return JSON.parse(cursor.slice(receiptPrefix.length));
}
function readBatch(state: ReturnType<typeof readState>) {
  if (!state?.message_ids_json) return;
  const message_ids = JSON.parse(String(state.message_ids_json)) as string[];
  const receipt = readReceipt(state.cursor);
  // A message is claimed only once. A manual resend gets a new message id.
  return { batch_id: receipt?.batch_id ?? message_ids[0], message_ids, delivered: receipt?.delivered ?? true, receipt };
}
export function getTerminalBatch(h: WorkHandle, id: string) {
  return readBatch(readState(h, id));
}
function threadOf(h: WorkHandle, id: string) {
  const thread = h.db.prepare('SELECT id FROM threads WHERE session_id=?').get(id);
  if (!thread) return;
  const agent = getSession(h, id).agent_id;
  return {
    thread: String(thread.id),
    actor: `agent:${agent}` as const,
    author: `subagent:${agent}:${SAKKAN_AUTHOR}` as const,
  };
}
type Target = NonNullable<ReturnType<typeof threadOf>>;
function interrupted(h: WorkHandle, target: Target, ids: string[], reason: string) {
  for (const message of ids) {
    retainClaim(h, target.actor, message);
    agentReply(h, target.author, target.thread, unfinishedPrefix + reason, { interrupted: message });
  }
}
function clearBatch(h: WorkHandle, id: string, cursor: string | null) {
  h.db
    .prepare('UPDATE terminal_state SET message_ids_json=NULL,reply_count=NULL,cursor=? WHERE session_id=?')
    .run(cursor, id);
}
export function interruptTerminalBatch(h: WorkHandle, id: string, reason: string) {
  const batch = getTerminalBatch(h, id),
    target = threadOf(h, id);
  if (batch && target) {
    interrupted(h, target, batch.message_ids, reason);
    clearBatch(h, id, null);
  }
}
function combine(batch_id: string, parts: Part[], pi: boolean) {
  const images: AgentInput['images'] = [];
  const text = parts
    .map(({ input }, index) => {
      if (!pi) return input.text;
      // turnInput's first paragraph is generated JSON. Never replace numbers or split newlines in the user's text.
      const split = input.text.indexOf('\n\n');
      const context = JSON.parse(input.text.slice(0, split));
      if (index === 0) context.batch_id = batch_id;
      for (const selection of context.selections) selection.screenshot += images.length;
      images.push(...input.images);
      return JSON.stringify(context) + input.text.slice(split);
    })
    .join('\n\n');
  return { batch_id, images, text };
}
const maxParts = 20;
const maxBytes = 16 * 1024 * 1024;
function* queuedIds(h: WorkHandle, thread: string) {
  let after = 0;
  for (;;) {
    const rows = h.db
      .prepare(
        "SELECT rowid,id FROM messages WHERE thread_id=? AND role='user' AND status='queued' AND rowid>? ORDER BY rowid LIMIT ?",
      )
      .all(thread, after, maxParts);
    for (const row of rows) {
      after = Number(row.rowid);
      yield String(row.id);
    }
    if (rows.length < maxParts) return;
  }
}
async function prepare(h: WorkHandle, target: Target, ids: Iterable<string>, pi: boolean, replay: boolean) {
  const parts: Part[] = [],
    failed: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    try {
      const shots = replay
        ? 0
        : Number(
            h.db
              .prepare(
                `SELECT SUM(f.bytes) AS bytes FROM selections s JOIN files f ON f.sha=s.screenshot_blob WHERE s.message_id=?`,
              )
              .get(id)?.bytes ?? 0,
          );
      if (!replay && parts.length && bytes + shots > maxBytes) break;
      const input = await turnInput(h, target.thread, id, pi, false);
      if (!replay) {
        const payload =
          Buffer.byteLength(input.text) +
          (pi ? input.images.reduce((sum, image) => sum + image.base64.length, 0) : shots);
        if (parts.length && bytes + payload > maxBytes) break;
        bytes += payload;
      }
      parts.push({ id, input });
      if (!replay && (parts.length >= maxParts || bytes >= maxBytes)) break;
    } catch {
      failed.push(id);
    }
  }
  return { parts, failed };
}
function finish(h: WorkHandle, target: Target, ids: string[], end: TurnEnd) {
  if (end.delivery?.status === 'aborted') return interrupted(h, target, ids, '終端中止了這一輪。');
  const missing = ids.filter((id) => !hasMessageAnswer(h, id));
  if (!missing.length) return void resolveMessages(h, target.actor, ids);
  const answered = ids.filter((id) => !missing.includes(id));
  if (answered.length) resolveMessages(h, target.actor, answered);
  if (!end.text.trim()) return interrupted(h, target, missing, '終端結束這一輪時沒有回覆。');
  agentReply(h, target.actor, target.thread, end.text, { answers: missing });
  resolveMessages(h, target.actor, missing);
}
async function offer(
  h: WorkHandle,
  id: string,
  target: Target,
  end: TurnEnd | undefined,
  pi: boolean,
  replay?: Receipt,
) {
  const before = readState(h, id);
  if (!before) return;
  const rows = replay ? readBatch(before)!.message_ids : queuedIds(h, target.thread);
  const { parts, failed } = await prepare(h, target, rows, pi, !!replay);
  // Reading files yields to the runner, reclaim, and work archival. Do not touch another owner's claims.
  const current = readState(h, id);
  if (
    !current ||
    h.work.archived_at ||
    getSession(h, id).writer_mode !== 'attached' ||
    current.cursor !== before.cursor ||
    current.message_ids_json !== before.message_ids_json
  )
    return;
  const bad = !failed.length || replay ? failed : claimMessages(h, target.actor, failed);
  interrupted(h, target, bad, '無法讀取這則留言的選區或截圖。');
  const prepared = parts.map((part) => part.id);
  const claimed = !prepared.length || replay ? prepared : claimMessages(h, target.actor, prepared);
  if (!claimed.length) {
    clearBatch(h, id, end?.cursor ?? null);
    return;
  }
  const batch_id = replay?.batch_id ?? claimed[0];
  const result = combine(
    batch_id,
    parts.filter((p) => claimed.includes(p.id)),
    pi,
  );
  const cursor = end?.cursor ?? null;
  const receipt: Receipt | undefined =
    replay ??
    (pi && end ? { cursor: end.cursor, batch_id, delivered: false, previous: end.delivery?.batch_id } : undefined);
  h.db
    .prepare('UPDATE terminal_state SET message_ids_json=?,reply_count=NULL,cursor=? WHERE session_id=?')
    .run(JSON.stringify(claimed), receipt ? receiptPrefix + JSON.stringify(receipt) : cursor, id);
  return result;
}
async function finishAndOffer(h: WorkHandle, id: string, target: Target, end: TurnEnd, pi: boolean, ids: string[]) {
  finish(h, target, ids, end);
  clearBatch(h, id, end.cursor);
  return offer(h, id, target, end, pi);
}
// Claude has a Stop cursor but no receipt. With no trustworthy cursor it may fetch work, never settle a claim.
export async function terminalFeedback(h: WorkHandle, id: string, end: TurnEnd | undefined, pi: boolean) {
  const state = readState(h, id),
    target = threadOf(h, id);
  if (!state || !target || getSession(h, id).writer_mode !== 'attached') return;
  const batch = readBatch(state);
  if (!batch) {
    if (end?.delivery || (end && end.cursor === state.cursor)) return;
    return offer(h, id, target, end, pi);
  }
  if (!pi) {
    if (!end || end.cursor === state.cursor) return;
    if (!end.text.trim() && !batch.message_ids.every((input) => hasMessageAnswer(h, input))) return;
    return finishAndOffer(h, id, target, end, pi, batch.message_ids);
  }
  if (!end) return;
  const { receipt } = batch,
    { delivery } = end;
  if (!receipt) {
    // A pre-receipt pi claim cannot be proved to belong to this turn and may have run already.
    interruptTerminalBatch(h, id, 'Sakkan 無法確認原本的終端有沒有收到留言。');
    return offer(h, id, target, end, pi);
  }
  if (delivery?.batch_id !== batch.batch_id) {
    // If finishing batch A also offered B, a lost response to that finish must replay B, not finish it.
    if (!receipt.delivered && (!delivery || (delivery.batch_id === receipt.previous && end.cursor === receipt.cursor)))
      return offer(h, id, target, end, pi, receipt);
    return;
  }
  if (delivery.status === 'accepted') {
    if (!receipt.delivered)
      h.db
        .prepare('UPDATE terminal_state SET cursor=? WHERE session_id=?')
        .run(receiptPrefix + JSON.stringify({ ...receipt, delivered: true }), id);
    return;
  }
  if (!batch.delivered && delivery.status !== 'aborted') return;
  return finishAndOffer(h, id, target, end, pi, batch.message_ids);
}
