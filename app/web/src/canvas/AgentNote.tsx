import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { Circle, Image as KonvaImage, Line, Text } from 'react-konva';
import { AGENT_COLORS, AGENT_INFO, agentAvatar, type Agent } from '@sakkan/shared';
import { NoteMarkdown, type NotePictureProps } from './NoteMarkdown';
import { screenPoint, localPoint } from './pen/geometry';
import { initialView, type Point } from './geometry';
import { actorAgent, avatarUrl, useProfile } from '../api/agentView';
import { useImage } from './layerAssets';
import { connector } from '../comments/model';
import { token } from '../ui/components';
import type { Tile } from './geometry';
export function AgentNote({ t, agent, ...picture }: { t: Tile; agent: Agent } & NotePictureProps) {
  const info = AGENT_INFO[agent.kind];
  const external = agent.kind === 'external';
  const font = token('font-family');
  const url = useProfile((s) => avatarUrl(s.avatars[agent.kind]));
  const image = useImage(url);
  const side = image && Math.min(image.naturalWidth, image.naturalHeight);
  return (
    <>
      {image && side ? (
        <KonvaImage
          listening={false}
          image={image}
          x={10}
          y={6}
          width={18}
          height={18}
          cornerRadius={9}
          crop={{ x: (image.naturalWidth - side) / 2, y: (image.naturalHeight - side) / 2, width: side, height: side }}
        />
      ) : (
        <>
          <Circle listening={false} x={19} y={15} radius={9} fill={external ? token('text-faint') : info.color} />
          <Text
            listening={false}
            x={10}
            y={6}
            width={18}
            height={18}
            align="center"
            verticalAlign="middle"
            text={agentAvatar(agent.kind, agent.external_connected_at ? agent.name : undefined)}
            fill={!external && 'avatarStyle' in info ? info.avatarStyle.color : token('send-ink')}
            fontFamily={font}
            fontSize={12}
          />
        </>
      )}
      <NoteMarkdown t={t} agent {...picture} />
    </>
  );
}
function edge(t: Tile, to: Point) {
  const p = connector(localPoint(to, t), { x: 0, y: 0, w: t.w, h: t.h });
  return screenPoint({ x: p.x / t.w, y: p.y / t.h }, t, initialView);
}
function linkPoints(t: Tile, target: Tile) {
  const center = { x: 0.5, y: 0.5 };
  const start = edge(t, screenPoint(center, target, initialView)),
    end = edge(target, screenPoint(center, t, initialView));
  return [start.x, start.y, end.x, end.y];
}
function NoteLink({ t, target, color }: { t: Tile; target: Tile; color: string }) {
  const line = useRef<Konva.Line>(null);
  useEffect(() => {
    const stage = line.current?.getStage();
    if (!stage) return;
    function move(e: Konva.KonvaEventObject<DragEvent>) {
      const id = e.target.id();
      if (id !== t.id && id !== target.id) return;
      const live = (tile: Tile) => (tile.id === id ? { ...tile, ...e.target.position() } : tile);
      line.current?.points(linkPoints(live(t), live(target)));
    }
    stage.on('dragmove', move);
    return () => {
      stage.off('dragmove', move);
    };
  }, [t, target]);
  return (
    <Line
      ref={line}
      listening={false}
      points={linkPoints(t, target)}
      stroke={color}
      opacity={0.7}
      strokeWidth={1}
      dash={[4, 4]}
    />
  );
}
export function NoteLinks({ tiles, agents }: { tiles: Tile[]; agents: Agent[] }) {
  return (
    <>
      {tiles.map((t) => {
        if (t.kind !== 'note' || !t.data_json.target_item_id) return null;
        const agent = actorAgent(t.owner, agents),
          target = tiles.find((other) => other.id === t.data_json.target_item_id);
        if (!agent || !target) return null;
        return <NoteLink key={t.id} t={t} target={target} color={AGENT_COLORS[agent.kind]} />;
      })}
    </>
  );
}
