import type { Agent, Session } from '@sakkan/shared';
import { getAgent, getSession } from './db/agents.js';
import { currentDebugLog } from './debug-log.js';
import type { WorkHandle } from './works/catalog.js';

function lookup<T>(read: () => T) {
  try {
    return read();
  } catch {
    // A diagnostic lookup must not replace the error that triggered the log.
  }
}

const named = (kind: string, id: string, name?: string) => `${kind}「${name ?? '名稱不明'}」(${id.slice(-6)})`;

export function debugSubject(h: WorkHandle, agent?: Agent, session?: Session | string) {
  if (!currentDebugLog()) return '';
  const entry = typeof session === 'string' ? lookup(() => getSession(h, session)) : session;
  agent ??= entry && lookup(() => getAgent(h, entry.agent_id));
  const sessionId = entry?.id ?? (typeof session === 'string' ? session : undefined);
  const agentId = agent?.id ?? entry?.agent_id;
  return [
    named(
      '作品',
      h.id,
      lookup(() => h.work.title),
    ),
    sessionId && named('session', sessionId, entry?.title),
    agentId && named('agent', agentId, agent?.name),
  ]
    .filter(Boolean)
    .join(' ');
}
