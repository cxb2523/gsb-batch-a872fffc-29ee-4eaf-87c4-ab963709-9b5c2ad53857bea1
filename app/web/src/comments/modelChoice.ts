import { defaultModelChoice, type ModelChoice } from '@sakkan/shared';
import { api } from '../api/client';
import type { Scene } from '../canvas/geometry';
import type { Target } from './model';
import { editDraft, useComments } from './state';

const pending = new Map<string, Promise<unknown>>();
const sessionKey = (id: string, sessionId: string) => `${id}:${sessionId}`;
export function waitForModelSave(id: string, sessionId: string) {
  return pending.get(sessionKey(id, sessionId));
}

export function modelChoice(scene: Scene, target: Target, draftChoice?: ModelChoice): ModelChoice {
  if (!target.sessionId) return draftChoice ?? defaultModelChoice;
  const session = scene.sessions?.find((s) => s.id === target.sessionId && s.agent_id === target.agentId);
  return { model: session?.model ?? null, effort: session?.effort ?? null };
}
export async function saveDraftModelChoice(id: string, target: Target, choice: ModelChoice) {
  const { draft, sending } = useComments.getState();
  if (
    sending ||
    target.sessionId !== null ||
    draft?.workId !== id ||
    draft.target.agentId !== target.agentId ||
    draft.target.sessionId !== null
  )
    return;
  editDraft({ modelChoice: choice });
}
export async function saveSessionModelChoice(id: string, sessionId: string, choice: ModelChoice) {
  const key = sessionKey(id, sessionId);
  const saving = api('patchSessionModel', { params: { id, session_id: sessionId }, body: choice });
  pending.set(key, saving);
  try {
    await saving;
  } finally {
    if (pending.get(key) === saving) pending.delete(key);
  }
}
export async function saveModelChoice(id: string, target: Target, choice: ModelChoice) {
  if (!target.sessionId) return saveDraftModelChoice(id, target, choice);
  return saveSessionModelChoice(id, target.sessionId, choice);
}
