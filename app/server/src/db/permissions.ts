import { PERMISSIONS, itemSchema, type Actor, type Agent } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { getAgent } from './agents.js';
import { fail } from '../works/paths.js';
const required = {
  discussion: 'view',
  note: 'view',
  mark: 'view',
  place: 'edit',
  edit: 'edit',
  version: 'edit',
  group: 'edit',
  arrange: 'edit',
  duplicate: 'edit',
  order: 'edit',
  archive: 'full',
  copyUserStroke: 'user',
  lock: 'user',
  history: 'user',
} as const;
export type Action = keyof typeof required;
export function authorize(h: WorkHandle, actor: Actor, action: Action): Agent | undefined {
  if (actor === 'user') return;
  if (!itemSchema.shape.owner.safeParse(actor).success) fail(403, 'agent 身分無效');
  const agent = getAgent(h, actor.split(':')[1]!);
  const level = required[action];
  if (level === 'user') fail(403, '只有使用者能做這個操作');
  if (PERMISSIONS.indexOf(agent.permission) < PERMISSIONS.indexOf(level))
    fail(403, agent.permission === 'view' ? '這個 agent 的權限是只能看' : '這個 agent 的權限不能封存物件');
  return agent;
}
