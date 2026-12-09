import { ulid } from 'ulid';
import {
  AGENT_INFO,
  DEFAULT_SESSION_TITLE,
  MESSAGE_PREVIEW_LENGTH,
  titleOf,
  messageSchema,
  selectionSchema,
  threadSchema,
  threadSummarySchema,
  type Actor,
  type Message,
  type RequestOf,
  type Thread,
  type TransferSessionBody,
  type TransferSessionResult,
} from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { authorize } from './permissions.js';
import { sessionPermissions } from './permissions-ask.js';
import { getAgent, getOrCreateAgent, getSession, insertSession } from './agents.js';
import { defaultHandoffNote, handoffSource, readHandoff } from './handoff-summary.js';
import { withMessageFiles } from './message-files.js';
import { mutation, type Notify } from './events.js';
import { decode, getItem, insert, now, update } from './records.js';
import { absoluteRefs, prepareScreenshots, saveSelections } from './selections.js';
import { itemAnchor } from './thread-anchors.js';

export function getThread(h: WorkHandle, id: string) {
  const row = h.db.prepare('SELECT * FROM threads WHERE id=?').get(id) ?? fail(404, '找不到留言串');
  return threadSchema.parse({ ...decode(row), work_id: h.id });
}
const anchorFields = threadSchema.pick({
  anchor_x: true,
  anchor_y: true,
  anchor_item_id: true,
  anchor_u: true,
  anchor_v: true,
});
export function messageAnchor(h: WorkHandle, thread: Thread, messageId: string) {
  const snapshot = h.db
    .prepare('SELECT anchor_x,anchor_y,anchor_item_id,anchor_u,anchor_v FROM message_anchors WHERE message_id=?')
    .get(messageId);
  // Old messages have no snapshot: retain their live thread anchor and item binding.
  return snapshot ? { ...thread, ...anchorFields.parse(snapshot) } : thread;
}
export function claimedThread(h: WorkHandle, agentId: string, sessionId: string) {
  const row = h.db
    .prepare(
      `SELECT t.id, m.id message_id FROM threads t JOIN sessions s ON s.id=t.session_id JOIN messages m ON m.thread_id=t.id
      WHERE s.id=? AND s.agent_id=? AND m.role='user' AND m.status='claimed'
      ORDER BY m.claimed_at DESC, m.id DESC LIMIT 1`,
    )
    .get(sessionId, agentId);
  return row ? messageAnchor(h, getThread(h, String(row.id)), String(row.message_id)) : undefined;
}
export function threadDetail(h: WorkHandle, id: string, messageId?: string) {
  const thread = getThread(h, id);
  const selections = h.db
    .prepare(
      `SELECT s.*,v.num version_num FROM selections s LEFT JOIN versions v ON v.id=s.version_id JOIN messages m ON m.id=s.message_id WHERE m.thread_id=? ${messageId ? 'AND m.id=?' : ''} ORDER BY s.rowid`,
    )
    .all(id, ...(messageId ? [messageId] : []));
  const byMessage = new Map<string, ReturnType<typeof selectionSchema.parse>[]>();
  for (const row of selections) {
    const fields = decode(row);
    if (fields.item_id && fields.item_title === null)
      fields.item_title = titleOf(getItem(h.db, h.id, String(fields.item_id)));
    const selection = absoluteRefs(h, selectionSchema.parse(fields));
    const group = byMessage.get(selection.message_id) ?? [];
    group.push(selection);
    byMessage.set(selection.message_id, group);
  }
  const messages = h.db
    .prepare(
      `SELECT m.*, EXISTS(SELECT 1 FROM interrupted_messages i WHERE i.input_id=m.id AND i.retry_id IS NULL AND m.status='claimed') retryable FROM messages m WHERE thread_id=? ${messageId ? 'AND id=?' : ''} ORDER BY m.rowid`,
    )
    .all(id, ...(messageId ? [messageId] : []))
    .map((row) => {
      const { retryable, ...fields } = row;
      const message = messageSchema.parse(fields);
      return {
        message,
        selections: byMessage.get(message.id) ?? [],
        ...(retryable ? { can_retry: true as const } : {}),
      };
    });
  const archived_items = h.db
    .prepare(
      `SELECT DISTINCT i.id,i.x,i.y,i.w,i.h,i.rotation
    FROM messages m JOIN selections s ON s.message_id=m.id JOIN items i ON i.id=s.item_id
    WHERE m.thread_id=? AND i.archived_at IS NOT NULL`,
    )
    .all(id);
  return {
    thread,
    messages,
    archived_items,
    permissions: sessionPermissions(h, thread.session_id),
    handoff: readHandoff(h, thread.session_id, messageId),
  };
}
export function threadSummaries(h: WorkHandle, id?: string) {
  return h.db
    .prepare(
      `SELECT t.*,s.agent_id,
        json_object('role',m.role,'text',substr(m.text,1,${MESSAGE_PREVIEW_LENGTH}),'created_at',m.created_at) last_message_json,
        (SELECT MAX(created_at) FROM messages WHERE thread_id=t.id AND role='user') last_user_message_at,
        CASE WHEN EXISTS(SELECT 1 FROM permission_requests p WHERE p.session_id=t.session_id AND p.status='pending') THEN 'asking'
             WHEN m.role='agent' THEN 'replied' WHEN m.status='resolved' THEN 'resolved'
             WHEN m.status='claimed' THEN 'working' WHEN m.status='skipped' THEN 'skipped' ELSE 'waiting' END state,
        m.claimed_at
    FROM threads t JOIN sessions s ON s.id=t.session_id JOIN messages m ON m.rowid=(
      SELECT rowid FROM messages WHERE thread_id=t.id ORDER BY rowid DESC LIMIT 1) ${id ? 'WHERE t.id=?' : ''} ORDER BY t.rowid`,
    )
    .all(...(id ? [id] : []))
    .map((row) => {
      const { last_message_json: last_message, claimed_at, ...fields } = decode(row);
      return threadSummarySchema.parse({
        ...fields,
        work_id: h.id,
        last_message,
        working_since: fields.state === 'working' ? claimed_at : null,
      });
    });
}
export function patchThread(h: WorkHandle, id: string, fields: RequestOf<'patchThread'>['body']) {
  return mutation(h, (notify) => {
    const previous = getThread(h, id);
    const { seen_reply_id, ...changes } = fields;
    if (changes.unread === false) {
      const latestReply = h.db
        .prepare("SELECT id FROM messages WHERE thread_id=? AND role='agent' ORDER BY rowid DESC LIMIT 1")
        .get(id);
      if (!seen_reply_id || seen_reply_id !== latestReply?.id || !previous.unread) delete changes.unread;
      if (Object.keys(changes).length === 0) return previous;
    }
    const binding =
      changes.anchor_x === undefined && changes.anchor_y === undefined
        ? null
        : itemAnchor(h, { ...previous, ...changes }, previous.anchor_item_id);
    update(h.db, 'threads', id, { ...changes, ...binding, updated_at: now() });
    const thread = getThread(h, id);
    notify({ type: 'thread.updated', payload: threadSummaries(h, id)[0] });
    return thread;
  });
}
const sessionTitle = (title: string) => Array.from(title.trim()).slice(0, 16).join('');
function recordMessage(
  h: WorkHandle,
  thread: Thread,
  message: Message,
  notify: Notify,
  rename = false,
  anchor = thread,
) {
  insert(h.db, 'messages', message);
  if (message.role === 'user') {
    const { anchor_x, anchor_y, anchor_item_id, anchor_u, anchor_v } = anchor;
    insert(h.db, 'message_anchors', { message_id: message.id, anchor_x, anchor_y, anchor_item_id, anchor_u, anchor_v });
  }
  update(h.db, 'sessions', thread.session_id, {
    updated_at: message.created_at,
    ...(rename ? { title: sessionTitle(message.text) } : {}),
  });
  notify({ type: 'session.updated', payload: getSession(h, thread.session_id) });
  notify({ type: 'thread.updated', payload: threadSummaries(h, thread.id)[0] });
  notify({ type: 'message.created', payload: message });
}
function previousMessage(h: WorkHandle, key: string) {
  const row = h.db
    .prepare('SELECT m.thread_id,m.id FROM message_keys k JOIN messages m ON m.id=k.message_id WHERE k.client_key=?')
    .get(key);
  if (!row) return;
  const { thread, messages } = threadDetail(h, String(row.thread_id), String(row.id));
  return { thread, ...messages[0] };
}
type NewMessage = RequestOf<'createMessage'>['body'];
function enqueueMessage(h: WorkHandle, body: Omit<NewMessage, 'selections'>, notify: Notify) {
  const session = getSession(h, body.session_id);
  const existing = h.db.prepare('SELECT id FROM threads WHERE session_id=?').get(session.id);
  const time = now();
  const id = existing ? String(existing.id) : ulid();
  const changes = { hidden: false, updated_at: time };
  if (body.keep_anchor) {
    if (!existing) fail(404, '找不到要回覆的留言串');
    update(h.db, 'threads', id, changes);
  } else {
    const binding = itemAnchor(h, body, body.anchor_item_id);
    const position = {
      anchor_x: body.anchor_x,
      anchor_y: body.anchor_y,
      ...(binding ?? { anchor_item_id: null, anchor_u: null, anchor_v: null }),
      ...changes,
    };
    if (existing) update(h.db, 'threads', id, position);
    else insert(h.db, 'threads', { id, session_id: session.id, unread: false, created_at: time, ...position });
  }
  const thread = getThread(h, id);
  const message: Message = {
    id: ulid(),
    thread_id: id,
    role: 'user',
    author: null,
    text: body.text,
    status: 'queued',
    claimed_at: null,
    created_at: time,
  };
  recordMessage(h, thread, message, notify, !existing && session.title === DEFAULT_SESSION_TITLE);
  insert(h.db, 'message_keys', { client_key: body.client_key, message_id: message.id });
  return { thread, message };
}
export async function createMessage(h: WorkHandle, body: NewMessage) {
  const previous = previousMessage(h, body.client_key);
  if (previous) return previous;
  getSession(h, body.session_id);
  const shots = await prepareScreenshots(body.selections);
  return withMessageFiles(h, (notify, pending) => {
    const prior = previousMessage(h, body.client_key);
    if (prior) return prior;
    const { thread, message } = enqueueMessage(h, body, notify);
    const selections = saveSelections(h, message.id, shots, pending);
    return { thread, message, selections };
  });
}

function previousTransfer(h: WorkHandle, sourceId: string, key: string): TransferSessionResult | undefined {
  const row = h.db
    .prepare(
      `SELECT k.message_id,s.from_session_id,s.session_id FROM message_keys k
    LEFT JOIN session_handoffs s ON s.first_message_id=k.message_id WHERE k.client_key=?`,
    )
    .get(key);
  if (!row) return;
  if (row.from_session_id !== sourceId) fail(409, '這個送出識別碼已用於其他留言或交接');
  const session = getSession(h, String(row.session_id));
  const message = messageSchema.parse(h.db.prepare('SELECT * FROM messages WHERE id=?').get(row.message_id));
  return { session, message, agent: getAgent(h, session.agent_id), thread: getThread(h, message.thread_id) };
}
export function transferSession(h: WorkHandle, sourceId: string, body: TransferSessionBody): TransferSessionResult {
  return mutation(h, (notify) => {
    const prior = previousTransfer(h, sourceId, body.client_key);
    if (prior) return prior;
    const source = handoffSource(h, sourceId);
    const anchor = getThread(h, source.threadId);
    const agent = body.target_agent_id
      ? getAgent(h, body.target_agent_id)
      : getOrCreateAgent(h, { kind: body.target_agent_kind!, name: AGENT_INFO[body.target_agent_kind!].name }, notify);
    const choice = agent.kind === 'external' ? undefined : { model: body.model ?? null, effort: body.effort ?? null };
    const session = insertSession(
      h,
      agent,
      sessionTitle(`接手：${source.session.title.replace(/^(?:接手：)+/u, '')}`),
      choice,
    );
    const { thread, message } = enqueueMessage(
      h,
      {
        session_id: session.id,
        client_key: body.client_key,
        text: body.note?.trim() || defaultHandoffNote,
        anchor_item_id: anchor.anchor_item_id ?? undefined,
        anchor_x: anchor.anchor_x + 44,
        anchor_y: anchor.anchor_y + 44,
      },
      notify,
    );
    insert(h.db, 'session_handoffs', {
      session_id: session.id,
      from_session_id: source.session.id,
      from_thread_id: source.threadId,
      from_agent_id: source.agent.id,
      from_agent_name: source.agent.name,
      from_agent_kind: source.agent.kind,
      from_title: source.session.title,
      summary: body.summary,
      first_message_id: message.id,
      created_at: message.created_at,
    });
    return { agent, session: getSession(h, session.id), thread, message };
  });
}
export function replyActor(h: WorkHandle, id: string, author?: string): Actor {
  const agentId = getSession(h, getThread(h, id).session_id).agent_id;
  return author ? `subagent:${agentId}:${author}` : `agent:${agentId}`;
}
export function retryMessage(h: WorkHandle, id: string) {
  return mutation(h, (notify) => {
    const row =
      h.db
        .prepare('SELECT m.*, i.retry_id FROM interrupted_messages i JOIN messages m ON m.id=i.input_id WHERE m.id=?')
        .get(id) ?? fail(409, '這則留言沒有中斷');
    const { retry_id, ...fields } = row;
    if (retry_id) return messageSchema.parse(h.db.prepare('SELECT * FROM messages WHERE id=?').get(retry_id));
    if (fields.role !== 'user' || fields.status !== 'claimed') fail(409, '這則留言不能重新送出');
    const thread = getThread(h, String(fields.thread_id));
    const message = messageSchema.parse({
      ...fields,
      id: ulid(),
      status: 'queued',
      claimed_at: null,
      created_at: now(),
    });
    update(h.db, 'threads', thread.id, { hidden: false, updated_at: message.created_at });
    recordMessage(h, thread, message, notify, false, messageAnchor(h, thread, id));
    for (const selection of h.db.prepare('SELECT * FROM selections WHERE message_id=? ORDER BY rowid').all(id))
      insert(h.db, 'selections', { ...decode(selection), id: ulid(), message_id: message.id });
    h.db.prepare('UPDATE interrupted_messages SET retry_id=? WHERE input_id=?').run(message.id, id);
    return message;
  });
}
export function hasMessageAnswer(h: WorkHandle, id: string) {
  return !!h.db.prepare('SELECT 1 FROM message_answers WHERE input_id=? LIMIT 1').get(id);
}
export function agentReply(
  h: WorkHandle,
  actor: Actor,
  id: string,
  text: string,
  link: { answers?: string[]; interrupted?: string } = {},
) {
  const agent = authorize(h, actor, 'discussion');
  const author = actor.startsWith('subagent:') ? actor.split(':').slice(2).join(':') : null;
  if (!agent || agent.id !== getSession(h, getThread(h, id).session_id).agent_id) fail(403, '這個留言串屬於其他 agent');
  if (!text.trim()) fail(400, '回覆不能空白');
  return mutation(h, (notify) => {
    const time = now();
    const thread = { ...getThread(h, id), unread: true, hidden: false, updated_at: time };
    update(h.db, 'threads', id, { unread: true, hidden: false, updated_at: time });
    const message = messageSchema.parse({
      id: ulid(),
      thread_id: id,
      role: 'agent',
      status: null,
      claimed_at: null,
      author,
      text,
      created_at: time,
    });
    recordMessage(h, thread, message, notify);
    for (const input of new Set(link.answers)) {
      if (
        !h.db
          .prepare(
            "SELECT 1 FROM messages WHERE id=? AND thread_id=? AND role='user' AND claimed_at IS NOT NULL AND status IN ('claimed','resolved')",
          )
          .get(input, id)
      )
        fail(400, '回覆對象必須是這串已認領的留言');
      insert(h.db, 'message_answers', { input_id: input, reply_id: message.id });
    }
    if (link.interrupted)
      h.db.prepare('INSERT OR IGNORE INTO interrupted_messages(input_id) VALUES(?)').run(link.interrupted);
    return message;
  });
}
