import { AGENT_COLORS, strokeDataSchema, type Agent, type ImageLayer, type StrokeData } from '@sakkan/shared';
import { versionLayers } from '../layerAssets';
import { byZ, isShown, type Tile } from '../geometry';

import { noteBox, noteContentKey, noteLayout, type NoteMeasurements } from '../noteLayout';
import { actorAgent } from '../../api/agentView';
export type Stroke = { id: string; data: StrokeData };
export type Drawing = ReturnType<typeof arrangeDrawing>;
export function arrangeDrawing(
  items: Tile[],
  show: boolean,
  agents: Agent[] = [],
  showNotes = true,
  layers: ImageLayer[] = [],
  noteMeasurements?: NoteMeasurements,
) {
  const index = new Map(items.map((t) => [t.id, t]));
  const groups = items.filter((t) => t.kind === 'group' && isShown(t, index)).sort(byZ);
  const tiles: Tile[] = [],
    strokes = new Map<string, Stroke[]>();
  const badges = new Map<string, Tile[]>();
  for (const t of items.filter((t) => t.kind !== 'group' && isShown(t, index)).sort(byZ)) {
    const agent = actorAgent(t.owner, agents);
    if (!showNotes && t.owner !== 'user' && (t.kind === 'note' || t.kind === 'stroke')) continue;
    if (t.kind === 'stroke' && (!t.parent_id || (!show && t.owner === 'user'))) continue;
    if (t.new_by) {
      const id = t.kind === 'stroke' ? t.parent_id! : t.id;
      badges.set(id, [...(badges.get(id) ?? []), t]);
    }
    if (t.kind !== 'stroke') {
      if (agent && t.kind === 'note') {
        const measured = noteMeasurements?.get(t.id);
        const height = measured?.key === noteContentKey(noteBox(t, true)) ? measured.height : undefined;
        tiles.push(noteLayout(t, height));
      } else tiles.push(t);
      continue;
    }
    if (!t.parent_id) continue;
    const data = strokeDataSchema.safeParse(t.data_json);
    if (!data.success || !data.data.points.length) continue;
    const siblings = strokes.get(t.parent_id) ?? [];
    siblings.push({ id: t.id, data: agent ? { ...data.data, color: AGENT_COLORS[agent.kind], width: 2 } : data.data });
    strokes.set(t.parent_id, siblings);
  }
  const stacks = new Map<string, ImageLayer[]>();
  for (const l of layers) {
    const stack = stacks.get(l.item_id) ?? [];
    stack.push(l);
    stacks.set(l.item_id, stack);
  }
  for (const [id, stack] of stacks) stacks.set(id, versionLayers(stack, index.get(id)?.current_version_id ?? null));
  return { groups, tiles, strokes, agents, badges, stacks };
}
