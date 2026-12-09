import { useMemo } from 'react';
import { useThreadList } from './useThreadList';
import type { Scene, View } from '../canvas/geometry';
import { useDisplay } from '../api/agentView';
import { itemToWorld } from '@sakkan/shared';
import { bubbleIntersects } from './bubbleVisibility';
import { screen } from './model';
import { Avatar } from './AgentMenu';
import type { Size } from './model';

export function PermissionAlert({ scene, view, size }: { scene: Scene; view: View; size: Size }) {
  const scale = useDisplay((s) => s.bubble_scale / 100);
  const pending = scene.permissions.filter((request) => request.status === 'pending');
  const { choose } = useThreadList();
  const targets = useMemo(
    () =>
      pending
        .flatMap((request) => {
          const thread = scene.threads.find((row) => row.session_id === request.session_id);
          const agent = scene.agents.find(
            (row) => row.id === scene.sessions.find((s) => s.id === request.session_id)?.agent_id,
          );
          if (!thread || !agent) return [];
          const tile = thread.anchor_item_id && scene.items.find((t) => t.id === thread.anchor_item_id);
          const point = screen(
            tile && thread.anchor_u != null && thread.anchor_v != null
              ? itemToWorld(tile, { u: thread.anchor_u, v: thread.anchor_v })
              : { x: thread.anchor_x, y: thread.anchor_y },
            view,
          );
          const visible = !thread.hidden && bubbleIntersects(point, { w: 38, h: 38 }, scale, size);
          return [{ request, thread, agent, visible }];
        })
        .sort(
          (a, b) =>
            a.request.created_at.localeCompare(b.request.created_at) || a.request.id.localeCompare(b.request.id),
        ),
    [pending, scene.threads, scene.agents, scene.sessions, scene.items, scale, view, size.width, size.height],
  );
  const hidden = targets.filter((target) => !target.visible);
  if (!hidden.length) return null;
  const first = hidden[0];
  return (
    <div className="permission-alert glass" style={{ left: '50%' }}>
      <button onClick={() => choose(first.thread)} aria-label="跳到等待中的權限詢問">
        <Avatar agent={first.agent} />
        {hidden.length === 1 ? `${first.agent.name} 在等你允許 →` : `有 ${hidden.length} 個詢問在等你`}
      </button>
    </div>
  );
}
