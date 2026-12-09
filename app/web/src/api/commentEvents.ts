import type { CanvasEvent } from '@sakkan/shared';
import type { Scene } from '../canvas/geometry';
import { closeThread, useComments } from '../comments/state';

function upsert<T extends { id: string }>(rows: T[], next: T) {
  return rows.some((r) => r.id === next.id) ? rows.map((r) => (r.id === next.id ? next : r)) : [...rows, next];
}
export function invalidateOpenThread(threadId?: string) {
  const state = useComments.getState();
  if (state.threadId && (threadId === undefined || threadId === state.threadId))
    useComments.setState({ revision: state.revision + 1 });
}
export function commentEvent(scene: Scene, e: CanvasEvent): Scene | null {
  switch (e.type) {
    case 'agent.updated':
      return { ...scene, agents: upsert(scene.agents, e.payload) };
    case 'session.updated':
      return { ...scene, sessions: upsert(scene.sessions, e.payload) };
    case 'thread.updated':
      if (e.payload.hidden) closeThread(e.payload.id);
      return { ...scene, threads: upsert(scene.threads, e.payload) };
    case 'permission.created':
    case 'permission.updated':
      if (scene.sessions.some((session) => session.id === e.payload.session_id)) invalidateOpenThread();
      return { ...scene, permissions: upsert(scene.permissions, e.payload) };
    case 'message.created':
      invalidateOpenThread(e.payload.thread_id);
      return scene;
    default:
      return null;
  }
}
