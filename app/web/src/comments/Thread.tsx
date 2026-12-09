import { replyKey, sendReply, setReplyText, useReplies } from './replyDraft';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { run } from '../api/workspace';
import type { Agent, ResponseOf, Session, ThreadSummary } from '@sakkan/shared';
import { ArrowRightLeft } from 'lucide-react';
import { useThread } from './useThread';
import { TransferDialog } from './TransferDialog';
import { HandoffBanner } from './HandoffBanner';
import type { Scene, Tile, View } from '../canvas/geometry';
import { Avatar } from './AgentMenu';
import { ModelPicker } from './ModelPicker';
import { SelectionMark } from './SelectionMark';
import { MessageText } from './MessageText';
import { Handoff } from './Handoff';
import { CopySession } from './CopySession';
import { useThreadProgress } from './progress';
import { ThreadProgress } from './ThreadProgress';
import { ThreadFrame } from './ThreadFrame';
import { ThreadStatus } from './ThreadStatus';
import { PermissionResult } from './PermissionResult';
import { CommentInput } from './Input';
import { selectionLabel, type Rect, type Size } from './model';
type ThreadCardProps = {
  t: ThreadSummary;
  agent: Agent;
  scene: Scene;
  view: View;
  size: Size;
  bubble: Rect;
  tiles?: Map<string, Tile>;
};
function RetryMessage({ work, message }: { work: string; message: string }) {
  const [state, setState] = useState<'ready' | 'sending' | 'sent'>('ready');
  return state === 'sent' ? null : (
    <div className="thread-interrupted">
      這則沒有完成
      <button
        type="button"
        disabled={state === 'sending'}
        onClick={() => {
          setState('sending');
          run(async () => {
            try {
              await api('retryMessage', { params: { id: work, message_id: message } });
              setState('sent');
            } catch (error) {
              setState('ready');
              throw error;
            }
          });
        }}
      >
        再送一次
      </button>
    </div>
  );
}
function ThreadTitle({
  agent,
  session,
  t,
  canTransfer,
  open,
  transfer,
}: {
  agent: Agent;
  session?: Session;
  t: ThreadSummary;
  canTransfer: boolean;
  open: boolean;
  transfer: () => void;
}) {
  return (
    <>
      <Avatar agent={agent} />
      <span>
        {agent.name} · {session?.title}
      </span>
      <div className="thread-header-actions">
        {agent.kind !== 'external' && (
          <>
            <CopySession
              kind={agent.kind}
              work={t.work_id}
              session={t.session_id}
              hasNative={!!session?.native_session_id}
            />
            <Handoff
              kind={agent.kind}
              work={t.work_id}
              session={t.session_id}
              busy={
                session?.writer_mode === 'managed' || (session?.writer_mode === 'attached' && t.state === 'working')
              }
            />
          </>
        )}
        <button
          type="button"
          className="thread-transfer"
          title="換 Agent 接手"
          aria-label="換 Agent 接手"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={!canTransfer}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={transfer}
        >
          <ArrowRightLeft size={14} />
        </button>
      </div>
    </>
  );
}
function timeline(detail?: ResponseOf<'getThread'>) {
  if (!detail) return [];
  return [
    ...detail.messages.map(({ message, selections, can_retry }, index) => ({
      index,
      can_retry,
      at: message.created_at,
      id: message.id,
      message,
      selections,
    })),
    ...detail.permissions
      .filter((request) => request.status !== 'pending' && request.answered_at)
      .map((request) => ({
        at: request.answered_at!,
        index: detail.messages.length,
        id: request.id,
        permission: request,
      })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.index - b.index || a.id.localeCompare(b.id));
}
function TimelineRows({
  rows,
  selectionNumbers,
  t,
  scene,
  agent,
}: Pick<ThreadCardProps, 't' | 'scene' | 'agent'> & {
  rows: ReturnType<typeof timeline>;
  selectionNumbers: Map<string, number>;
}) {
  return rows.map((row) =>
    'permission' in row ? (
      <PermissionResult key={row.permission.id} request={row.permission} />
    ) : (
      <article key={row.message.id}>
        <MessageText message={row.message} agent={agent} />
        {row.selections.length > 0 && (
          <div className="comment-tags">
            {row.selections.map((mark) => {
              const tile = scene.items.find((t) => t.id === mark.item_id);
              return (
                <span key={mark.id}>
                  {selectionLabel(
                    selectionNumbers.get(mark.id)!,
                    mark.kind,
                    mark.item_title ?? tile,
                    mark.version_num ?? undefined,
                  )}
                </span>
              );
            })}
          </div>
        )}
        {row.can_retry && <RetryMessage key={`${t.work_id}:${row.id}`} work={t.work_id} message={row.id} />}
      </article>
    ),
  );
}
export function ThreadCard({ t, agent, scene, view, size, bubble, tiles }: ThreadCardProps) {
  const loaded = useThread(t),
    detail = loaded?.thread.work_id === t.work_id && loaded.thread.id === t.id ? loaded : undefined,
    reply = useReplies((s) => s[replyKey(t)]);
  const [transferOpen, setTransferOpen] = useState(false);
  const progress = useThreadProgress(t.id);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [detail, t.state]);
  useLayoutEffect(() => {
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [progress]);
  const session = scene.sessions?.find((s) => s.id === t.session_id);
  const { rows, selections, selectionNumbers } = useMemo(() => {
    const rows = timeline(detail);
    const selections = rows.flatMap((row) => ('selections' in row ? row.selections : []));
    const selectionNumbers = new Map(selections.map(({ id }, i) => [id, i + 1]));
    return { rows, selections, selectionNumbers };
  }, [detail]);
  return (
    <>
      {selections.map((m) => (
        <SelectionMark
          key={m.id}
          n={selectionNumbers.get(m.id)!}
          selection={m}
          tile={m.item_id ? tiles?.get(m.item_id) : undefined}
          archived={detail?.archived_items.find((item) => item.id === m.item_id)}
          view={view}
        />
      ))}
      <ThreadFrame
        session={t.session_id}
        bubble={bubble}
        size={size}
        title={
          <ThreadTitle
            {...{ agent, session, t }}
            canTransfer={!!detail?.messages.length}
            open={transferOpen}
            transfer={() => setTransferOpen(true)}
          />
        }
      >
        {session?.writer_mode === 'attached' && (
          <div className="terminal-notice">正在終端使用中，畫布的留言會在它回完下一句時交給它</div>
        )}
        <div
          className="thread-messages"
          ref={list}
          onScroll={({ currentTarget: el }) => {
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
          }}
        >
          {detail?.handoff && <HandoffBanner handoff={detail.handoff} scene={scene} />}
          <TimelineRows {...{ rows, selectionNumbers, t, scene, agent }} />
          {progress && <ThreadProgress progress={progress} agent={agent} />}
          {(!progress?.active || t.state !== 'working') && (
            <ThreadStatus state={t.state} working_since={t.working_since} />
          )}
        </div>
        <div className="thread-reply">
          <div className="thread-reply-model">
            <ModelPicker
              key={`${t.work_id}:${agent.id}:${t.session_id}`}
              scene={scene}
              target={{ agentId: agent.id, sessionId: t.session_id }}
              menuId={`thread:${t.id}`}
              disabled={session?.writer_mode === 'attached'}
              disabledTitle="正在終端使用中，回到畫布後才能換"
            />
          </div>
          <CommentInput
            value={reply?.text ?? ''}
            onChange={(text) => setReplyText(t, text)}
            onSend={() => sendReply(t)}
            disabledReason={reply?.busy ? '回覆正在送出' : undefined}
            placeholder="回覆…"
            slashContext={
              session?.writer_mode === 'attached'
                ? undefined
                : {
                    workId: t.work_id,
                    sessionId: t.session_id,
                    agentId: agent.id,
                    agentKind: agent.kind,
                    agentName: agent.name,
                  }
            }
          />
        </div>
      </ThreadFrame>
      {transferOpen && (
        <TransferDialog scene={scene} source={agent} session={t.session_id} close={() => setTransferOpen(false)} />
      )}
    </>
  );
}
