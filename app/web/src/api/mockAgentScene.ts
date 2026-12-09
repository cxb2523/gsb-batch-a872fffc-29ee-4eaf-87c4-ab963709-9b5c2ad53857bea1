import { AGENT_COLORS, titleOf, type Agent, type Item } from '@sakkan/shared';
import { item } from './fixtures';
import type { MockHistory } from './mockHistory';
export function seedAgentScene(target: Item, agent: Agent, items: Map<string, Item>, history: MockHistory) {
  const id = target.work_id,
    actor = `agent:${agent.id}` as const;
  history.record(id, 'user', `放了「${titleOf(target)}」`, [], [target]);
  const old = structuredClone(target);
  Object.assign(target, { x: 155, y: 150, w: 465, h: 300, new_by: actor, new_at: new Date().toISOString() });
  history.record(id, actor, `調整了「${titleOf(target)}」的位置與大小`, [old], [target]);
  const note = Object.assign(item(id, 'c0'), {
    owner: actor,
    kind: 'note' as const,
    x: 672,
    y: 205,
    w: 210,
    h: 50,
    data_json: { text: '可以保留遠山的冷色，讓山脊輪廓更清楚。', target_item_id: target.id },
  });
  const stroke = Object.assign(item(id, 'b0'), {
    owner: actor,
    kind: 'stroke' as const,
    parent_id: target.id,
    data_json: { tool: 'ellipse', color: AGENT_COLORS[agent.kind], width: 2, points: [0.29, 0.27, 0.62, 0.55] },
  });
  for (const t of [note, stroke]) items.set(t.id, t);
  history.record(id, actor, `在「${titleOf(target)}」旁加了備註`, [], [note, stroke]);
}
