import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDisplay } from '../api/agentView';
import { Clock, SquareTerminal } from 'lucide-react';
import type { Agent, ThreadSummary } from '@sakkan/shared';
import { select } from '../api/workspace';
import { PermissionPrompt } from './PermissionPrompt';
import type { Scene, Tile, View } from '../canvas/geometry';
import { useTilePosition } from '../canvas/media/session';
import { ThreadCard } from './Thread';
import { useBubbleDrag } from './useBubbleDrag';
import { bubbleIntersects } from './bubbleVisibility';
import { type Size } from './model';
import { Avatar } from './AgentMenu';
import { useComments, viewThread } from './state';
import { useThreadProgress } from './progress';
import { CollapseButton } from './CollapseButton';
import { useDelayedHover } from './useDelayedHover';

const collapseLeaveDelay = 150;
const BubbleFaces = memo(function BubbleFaces({
  thread: t,
  agent,
  attached,
}: {
  thread: ThreadSummary;
  agent: Agent;
  attached: boolean;
}) {
  const paired = t.state === 'replied' || t.state === 'asking';
  return (
    <>
      <Avatar agent={paired ? undefined : agent} />
      {t.state === 'working' && <span className="spinner" />}
      {(attached || t.state === 'waiting') && (
        <span className="clock">
          {attached ? <SquareTerminal size={10} aria-label="正在終端使用中" /> : <Clock size={8} />}
        </span>
      )}
      {paired && (
        <span className="bubble-agent-face">
          <Avatar agent={agent} />
          {t.state === 'asking' && <b className="permission-mark">!</b>}
        </span>
      )}
      {t.unread && t.state === 'replied' && <i className="reply-dot" />}
    </>
  );
});
export function Bubble({
  thread: t,
  agent,
  view,
  scene,
  size,
  tiles,
}: {
  thread: ThreadSummary;
  agent: Agent;
  view: View;
  scene: Scene;
  size: Size;
  tiles?: Map<string, Tile>;
}) {
  const labels = {
    skipped: '未送出',
    waiting: '排隊中，等 agent 來拿',
    working: '處理中',
    asking: '等你允許',
    resolved: '已處理、無回覆',
    replied: t.unread ? '有未讀回覆' : '已回覆',
  };
  const button = useRef<HTMLButtonElement>(null),
    [dimensions, setDimensions] = useState({ w: 38, h: 38 });
  const opened = useComments((s) => s.threadId === t.id);
  const progress = useThreadProgress(t.id);
  const permissions = useMemo(
    () =>
      (scene.permissions ?? [])
        .filter((request) => request.session_id === t.session_id && request.status === 'pending')
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)),
    [scene.permissions, t.session_id],
  );
  useLayoutEffect(() => {
    if (button.current) setDimensions({ w: button.current.offsetWidth, h: button.current.offsetHeight });
  }, [t.state, t.unread]);
  const tile = useTilePosition(t.anchor_item_id ? tiles?.get(t.anchor_item_id) : undefined);
  const { anchor, handlers, dragging } = useBubbleDrag(t, view, toggle, tile);
  const { hovered, handlers: hover } = useDelayedHover(collapseLeaveDelay);
  const scale = useDisplay((s) => s.bubble_scale / 100);
  const bubble = { x: anchor.x, y: anchor.y - dimensions.h * scale, w: dimensions.w * scale, h: dimensions.h * scale };
  const bubbleVisible = bubbleIntersects(anchor, dimensions, scale, size);
  function toggle() {
    const s = useComments.getState();
    if (s.sending) return;
    select(null);
    viewThread(s.threadId === t.id ? null : t.id);
  }
  return (
    <>
      <div
        className="bubble-anchor"
        style={{ transform: `translate3d(${anchor.x}px, ${anchor.y}px, 0) scale(${scale})` }}
        {...hover}
      >
        <button
          ref={button}
          data-thread={t.id}
          className={'comment-bubble ' + t.state}
          aria-label={`${agent.name}：${labels[t.state]}`}
          title={labels[t.state]}
          onClick={(e) => {
            if (e.detail === 0) toggle();
          }}
          {...handlers}
        >
          <BubbleFaces
            thread={t}
            agent={agent}
            attached={!!scene.sessions?.some((s) => s.id === t.session_id && s.writer_mode === 'attached')}
          />
        </button>
        {t.state === 'working' && !opened && progress?.active && progress.summary && (
          <button
            type="button"
            className="bubble-progress-pill"
            style={{ left: dimensions.w + 8, top: -dimensions.h / 2 }}
            title={progress.summary}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={toggle}
          >
            <span className="dot-spin" aria-hidden="true" />
            <span>{progress.summary}</span>
          </button>
        )}
        {hovered && !dragging && <CollapseButton thread={t} height={dimensions.h} />}
      </div>
      {permissions.length > 0 && bubbleVisible && (
        <PermissionPrompt
          requests={permissions}
          workId={t.work_id}
          agent={agent.kind}
          agentName={agent.name}
          sessionTitle={scene.sessions?.find((s) => s.id === t.session_id)?.title ?? ''}
          bubble={bubble}
          threadOpen={opened}
          size={size}
        />
      )}
      {opened && <ThreadCard scene={scene} size={size} t={t} agent={agent} view={view} bubble={bubble} tiles={tiles} />}
    </>
  );
}
