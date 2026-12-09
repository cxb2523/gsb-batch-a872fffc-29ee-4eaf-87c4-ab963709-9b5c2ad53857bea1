import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { Group, Rect, Text } from 'react-konva';
import { AGENT_COLORS, type Agent } from '@sakkan/shared';
import { api } from '../api/client';
import { useAgentView, actorAgent } from '../api/agentView';
import { run } from '../api/workspace';
import type { Tile } from './geometry';
import { token } from '../ui/components';

import { watchNewMark } from './watchNewMark';
export function AgentBadge({
  id,
  t,
  marks,
  agents,
  selected,
  visible,
  scale,
}: {
  id: string;
  t: Tile;
  marks: Tile[];
  agents: Agent[];
  selected: boolean;
  visible: boolean;
  scale: number;
}) {
  const mode = useAgentView((s) => s.mode),
    group = useRef<Konva.Group>(null);
  const key = marks.map((m) => `${m.id}:${m.new_at}`).join(','),
    ids = marks.map((m) => m.id).join(',');
  const agent = actorAgent(marks.at(-1)?.new_by ?? null, agents),
    color = agent ? AGENT_COLORS[agent.kind] : token('accent');
  useEffect(
    () =>
      watchNewMark(mode, selected, visible, () =>
        run(() => api('markSeen', { params: { id }, body: { item_ids: ids.split(',') } })),
      ),
    [id, key, ids, mode, selected, visible],
  );
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const g = group.current;
    if (!g) return;
    const anim = new Animation(g);
    return () => anim.stop();
  }, [key]);
  return (
    <Group ref={group} listening={false} name="agent-badge">
      <Rect
        width={t.w}
        height={t.h}
        stroke={color}
        strokeWidth={2 / scale}
        shadowColor={color}
        shadowBlur={4 / scale}
        cornerRadius={10}
      />
      <Group x={t.w} scaleX={1 / scale} scaleY={1 / scale}>
        <Rect x={-18} y={-10} width={27} height={20} fill={color} cornerRadius={10} />
        <Text
          x={-18}
          y={-10}
          width={27}
          height={20}
          text="新"
          align="center"
          verticalAlign="middle"
          fontSize={12}
          fontStyle="bold"
          fontFamily={token('font-family')}
          fill={token('send-ink')}
        />
      </Group>
    </Group>
  );
}
class Animation {
  private frame = 0;
  constructor(private group: Konva.Group) {
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 900);
      group.opacity(0.6 + 0.4 * Math.cos(progress * Math.PI * 4));
      if (progress < 1) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
  stop() {
    cancelAnimationFrame(this.frame);
    this.group.opacity(1);
  }
}
