import type { ModelChoice, RequestOf } from '@sakkan/shared';
import { api } from './client';

const recentKey = (id: string) => `sakkan.lastSession:${id}`;
export function recentSession(id: string) {
  try {
    return localStorage.getItem(recentKey(id));
  } catch {
    return null;
  }
}
export const newSession = (id: string, agent_id: string, body?: ModelChoice) =>
  api('createSession', { params: { id, agent_id }, ...(body ? { body } : {}) });
export async function postMessage(id: string, body: RequestOf<'createMessage'>['body']) {
  await api('createMessage', { params: { id }, body });
  try {
    localStorage.setItem(recentKey(id), body.session_id);
  } catch {
    /* The server has already committed. */
  }
}
