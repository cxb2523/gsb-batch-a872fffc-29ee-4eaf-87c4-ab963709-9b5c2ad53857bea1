import { threadHandoffSchema, titleOf, type HandoffOptions, type HandoffPreview } from '@sakkan/shared';
import { storedPath } from '../blobs/store.js';
import type { WorkHandle } from '../works/catalog.js';
import { directPath, fail } from '../works/paths.js';
import { getSettings } from '../works/settings.js';
import { settingsName } from '../works/storage-migration.js';
import { getAgent, getSession } from './agents.js';
import { getItem } from './records.js';

export const defaultHandoffNote = '請接手這段工作，先閱讀交班單確認目前進度後繼續處理。';
const footer = '需要查看完整畫布或原圖細節時，請使用 Sakkan MCP 的 `list_canvas`、`get_item` 或 `view_image`。';

export function handoffSource(h: WorkHandle, sessionId: string) {
  const session = getSession(h, sessionId);
  const thread = h.db
    .prepare(
      `SELECT id FROM threads WHERE session_id=? AND EXISTS
    (SELECT 1 FROM messages WHERE thread_id=threads.id)`,
    )
    .get(sessionId);
  if (!thread) fail(409, '這段對話還沒有任何留言，無法交接');
  return { session, agent: getAgent(h, session.agent_id), threadId: String(thread.id) };
}

// The card shows the snapshot for the whole thread. A single input (runner or MCP) sees it
// only if walking backwards over actual retry links reaches the original handoff message.
export function readHandoff(h: WorkHandle, sessionId: string, messageId?: string) {
  const filter = ` AND first_message_id IN (
    WITH RECURSIVE inputs(id) AS (SELECT ? UNION SELECT i.input_id FROM interrupted_messages i JOIN inputs ON i.retry_id=inputs.id)
    SELECT id FROM inputs)`;
  const row = h.db
    .prepare(
      `SELECT from_session_id,from_thread_id,from_agent_id,from_agent_name,from_agent_kind,
    from_title,summary,created_at FROM session_handoffs WHERE session_id=?${messageId ? filter : ''}`,
    )
    .get(sessionId, ...(messageId ? [messageId] : []));
  return row ? threadHandoffSchema.parse(row) : null;
}

function excerpt(value: string, max: number) {
  const chars = Array.from(value.replace(/\s+/gu, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}
// Read only the snapshot that was actually sent (including user edits), never older threads.
function previousBrief(summary: string) {
  const parts = new Map<string, string[]>();
  let title = '';
  for (const raw of summary.split('\n')) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) title = heading[1];
    else if (line && line !== '（無）' && line !== footer) {
      if (!parts.has(title)) parts.set(title, []);
      parts.get(title)!.push(line.replace(/^-\s+/, ''));
    }
  }
  let goal = parts.get('原始目標')?.join(' ');
  // The title can survive a complete rewrite of the body. Don't promote the generated metadata or
  // the optional progress/assets/notes sections to a goal if the user deliberately removed it.
  if (!goal)
    goal = parts
      .get('交接摘要')
      ?.filter((line) => !/^(作品|原 Agent|原對話)：/.test(line))
      .join(' ');
  // A hand-edited, free-form brief need not have Sakkan's headings.
  if (!goal && !/^#\s+交接摘要\s*$/m.test(summary)) {
    const [first, ...rest] = [...parts.values()].flat();
    goal = first ?? summary;
    parts.set('近期對話進度', rest);
  }
  return { goal: excerpt(goal || '（交班單未列出原始目標）', 480), parts };
}
type PriorSections = Map<string, string[]>;
const inheritedPrefix = '前次交接：';
function section(title: string, lines: string[], prior?: PriorSections, limit = Infinity) {
  // Keep up to two short historical excerpts per enabled section; do not nest a brief or its labels.
  const previous = (prior?.get(title) ?? []).map((s) =>
    s.startsWith(inheritedPrefix) ? s.slice(inheritedPrefix.length) : s,
  );
  const unique = [...new Set(previous)].filter((s) => !lines.includes(s));
  const count = Math.min(2, Math.max(0, limit - lines.length));
  const candidates = title === '近期對話進度' ? unique.reverse() : unique;
  const selected = candidates.slice(0, count);
  const combined = [...lines, ...selected.map((s) => inheritedPrefix + excerpt(s, 240))];
  return `## ${title}\n${combined.length ? combined.map((line) => '- ' + line).join('\n') : '（無）'}`;
}
const recentLimit = 8,
  pendingLimit = 8,
  assetLimit = 12,
  noteLimit = 8;
function messageSections(
  h: WorkHandle,
  sessionId: string,
  threadId: string,
  goalId: string | null,
  prior?: PriorSections,
) {
  const { user_name } = getSettings(directPath(h.root, settingsName));
  const recent = h.db
    .prepare(`SELECT role,author,text FROM messages WHERE thread_id=? AND id IS NOT ? ORDER BY rowid DESC LIMIT ?`)
    .all(threadId, goalId, recentLimit)
    .reverse();
  const pending = h.db
    .prepare(
      `SELECT m.id,m.status,m.text,i.input_id interrupted FROM messages m
    LEFT JOIN interrupted_messages i ON i.input_id=m.id
    WHERE m.thread_id=? AND m.role='user' AND (m.status IN ('queued','skipped') OR
      (m.status='claimed' AND i.retry_id IS NULL AND (i.input_id IS NOT NULL OR NOT EXISTS
        (SELECT 1 FROM message_answers a WHERE a.input_id=m.id)))) ORDER BY m.rowid DESC LIMIT ?`,
    )
    .all(threadId, pendingLimit + 1);
  const lines = pending
    .slice(0, pendingLimit)
    .reverse()
    .map((row) => {
      const state = row.interrupted
        ? '可重試'
        : row.status === 'queued'
          ? '排隊中'
          : row.status === 'skipped'
            ? '已略過'
            : '已認領、未回覆';
      return `${state}：${row.id === goalId ? '上方的原始目標' : excerpt(String(row.text), 180)}`;
    });
  if (pending.length > pendingLimit) lines.unshift(`僅列最近 ${pendingLimit} 則未完成指點。`);
  if (h.db.prepare("SELECT 1 FROM permission_requests WHERE session_id=? AND status='pending' LIMIT 1").get(sessionId))
    lines.push('原對話還有等待回答的權限詢問。');
  return {
    messages: recent.length,
    pending: Math.min(pending.length, pendingLimit),
    sections: [
      section(
        '近期對話進度',
        recent.map(
          (row) =>
            `${row.role === 'user' ? user_name : row.author ? excerpt(String(row.author), 40) : '原 Agent'}：${excerpt(String(row.text), 240)}`,
        ),
        prior,
        recentLimit,
      ),
      section('尚未完成的指點', lines, prior, pendingLimit),
    ],
  };
}

function assetLines(h: WorkHandle, threadId: string, agentId: string) {
  // Selections on multiple images can have no item_id; only their captured file refs are
  // retained. For a bound selection prefer the precise ID, not other copies of the same blob.
  // History retains edits even after the user clears new_by or switches the current version.
  const rows = h.db
    .prepare(
      `WITH captures AS (
      SELECT s.item_id,s.image_refs_json,s.rowid ord FROM selections s JOIN messages m ON m.id=s.message_id WHERE m.thread_id=?
    ), refs AS (
      SELECT c.item_id,c.ord,f.sha,f.rel_path FROM captures c JOIN json_each(c.image_refs_json) r JOIN files f ON f.rel_path=r.value
    ), unbound AS (
      SELECT r.sha,r.rel_path,MAX(r.ord) ord,CASE WHEN COUNT(DISTINCT i.id)=1 THEN MIN(i.id) END id
      FROM refs r LEFT JOIN versions v ON v.blob_sha=r.sha LEFT JOIN items i ON i.id=v.item_id AND i.archived_at IS NULL
      WHERE r.item_id IS NULL GROUP BY r.sha
    ), selected(id,ord) AS (
      SELECT item_id,ord FROM captures WHERE item_id IS NOT NULL UNION ALL
      SELECT id,ord FROM unbound WHERE id IS NOT NULL
    ), edits(id, stamp) AS (
      SELECT id,updated_at FROM items WHERE owner=$actor OR owner GLOB $sub OR new_by=$actor OR new_by GLOB $sub UNION ALL
      SELECT item_id,created_at FROM versions WHERE created_by=$actor OR created_by GLOB $sub UNION ALL
      SELECT j.value,h.created_at FROM history h JOIN json_each(h.item_ids_json) j WHERE h.applied=1 AND (h.actor=$actor OR h.actor GLOB $sub)
    ), candidates AS (
      SELECT id,ord,NULL stamp FROM selected UNION ALL SELECT id,NULL ord,stamp FROM edits
    ), files_only(rel_path,ord) AS (
      SELECT rel_path,ord FROM unbound WHERE id IS NULL UNION ALL
      SELECT r.rel_path,r.ord FROM refs r WHERE r.item_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM versions v WHERE v.item_id=r.item_id AND v.blob_sha=r.sha)
    ), materials AS (
    SELECT i.id,MAX(c.ord) selection_order,v.num,f.rel_path,g.id group_id,MAX(c.stamp) stamp,i.rowid ord FROM candidates c JOIN items i ON i.id=c.id
    LEFT JOIN versions v ON v.id=i.current_version_id LEFT JOIN files f ON f.sha=v.blob_sha
    LEFT JOIN items g ON g.id=i.parent_id AND g.kind='group' AND g.archived_at IS NULL
    WHERE i.archived_at IS NULL GROUP BY i.id
    UNION ALL
    SELECT NULL,MAX(ord),NULL,rel_path,NULL,NULL,NULL FROM files_only GROUP BY rel_path
    ) SELECT * FROM materials ORDER BY selection_order DESC,id IS NULL,stamp DESC,ord DESC,rel_path LIMIT ${assetLimit}`,
    )
    .all({ $actor: `agent:${agentId}`, $sub: `subagent:${agentId}:*` }, threadId);
  return rows.map((row) => {
    // A selected note/stroke can cover other media; the captured file identifies no particular copy.
    if (row.id === null) return `來自選區 · 原檔：${storedPath(h, String(row.rel_path))}`;
    const item = getItem(h.db, h.id, String(row.id));
    // A note's body is a separate opt-in section, even when the note is itself selected.
    const title = item.kind === 'note' && !item.data_json.name ? '備註' : titleOf(item);
    const group = row.group_id && titleOf(getItem(h.db, h.id, String(row.group_id)));
    return [
      `${excerpt(title, 80)}（${item.kind}，${row.num ? `v${row.num}` : '無版本'}）`,
      `ID：${item.id}`,
      group && `分組：${excerpt(String(group), 60)}`,
      row.selection_order !== null && '來自選區',
      row.rel_path && `原檔：${storedPath(h, String(row.rel_path))}`,
    ]
      .filter(Boolean)
      .join(' · ');
  });
}
function noteLines(h: WorkHandle) {
  return h.db
    .prepare(
      `SELECT json_extract(data_json,'$.name') name, json_extract(data_json,'$.text') body FROM items
    WHERE kind='note' AND archived_at IS NULL ORDER BY updated_at DESC,rowid DESC LIMIT ?`,
    )
    .all(noteLimit)
    .map(
      (row) =>
        `${row.name ? excerpt(String(row.name), 60) + '：' : ''}${excerpt(String(row.body ?? ''), 200) || '（空白備註）'}`,
    );
}
export function handoffSummary(
  h: WorkHandle,
  sessionId: string,
  options: Partial<HandoffOptions> = {},
): HandoffPreview {
  const { session, threadId, agent } = handoffSource(h, sessionId);
  const goal = h.db
    .prepare("SELECT id,text FROM messages WHERE thread_id=? AND role='user' ORDER BY rowid LIMIT 1")
    .get(threadId);
  const inbound = (!goal || String(goal.text).trim() === defaultHandoffNote) && readHandoff(h, sessionId);
  const prior = inbound ? previousBrief(inbound.summary) : undefined;
  const sections = [
    '# 交接摘要',
    `作品：${excerpt(h.work.title, 100)}\n原 Agent：${excerpt(agent.name, 80)}\n原對話：${excerpt(session.title, 100)}`,
    `## 原始目標\n${prior?.goal ?? (goal ? excerpt(String(goal.text), 480) : '（沒有使用者留言）')}`,
  ];
  const stats = { messages: 0, pending: 0, assets: 0, notes: 0 };
  if (options.include_messages !== false) {
    const result = messageSections(h, sessionId, threadId, goal ? String(goal.id) : null, prior?.parts);
    sections.push(...result.sections);
    stats.messages = result.messages;
    stats.pending = result.pending;
  }
  if (options.include_assets !== false) {
    const lines = assetLines(h, threadId, agent.id);
    sections.push(section('相關畫布素材', lines, prior?.parts, assetLimit));
    stats.assets = lines.length;
  }
  if (options.include_notes !== false) {
    const lines = noteLines(h);
    sections.push(section('畫布備註', lines, prior?.parts, noteLimit));
    stats.notes = lines.length;
  }
  sections.push(footer);
  return {
    summary: sections.join('\n\n'),
    source_session_id: session.id,
    source_thread_id: threadId,
    source_agent_id: agent.id,
    source_agent_name: agent.name,
    source_agent_kind: agent.kind,
    source_title: session.title,
    stats,
  };
}
