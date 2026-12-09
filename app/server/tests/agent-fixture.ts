import { conversation } from './discussion-fixture.js';
import { dropThreadAnchors } from './migration-fixture.js';
import type { TestEnv } from './fixture.js';
import type { CanvasEvent, Version } from '@sakkan/shared';
import { onTestFinished } from 'vitest';
import type { WorkHandle } from '../src/works/catalog.js';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Subscribe before the action that emits the event. Vitest supplies the only deadline.
export function nextWorkEvent<T>(h: WorkHandle, select: (event: CanvasEvent) => T | undefined) {
  const next = deferred<T>();
  const unsubscribe = h.observe((event) => {
    const value = select(event);
    if (value === undefined) return;
    unsubscribe();
    next.resolve(value);
  });
  onTestFinished(() => {
    unsubscribe();
  });
  return next.promise;
}
export async function scene(f: TestEnv) {
  const context = await conversation(f),
    { id, agent } = context;
  return {
    ...context,
    h: f.works.get(id),
    actor: `agent:${agent.id}` as const,
    sub: `subagent:${agent.id}:小助手` as const,
    permission: (permission: 'view' | 'edit' | 'full') =>
      f.success('patchAgent', { id, agent_id: agent.id }, { permission }),
  };
}
export function versionFields(v: Version) {
  const { id, item_id, created_by, created_at, num, poster_sha, ...fields } = v;
  return { ...fields, parent_version_id: id };
}
export const dropAgentColumns = `${dropThreadAnchors} DROP TABLE permission_requests;
  DROP INDEX layers_by_version;
  ALTER TABLE image_layers DROP COLUMN archived_at;
  ALTER TABLE messages DROP COLUMN claimed_at;
  DELETE FROM schema_version WHERE version>=7;
  ALTER TABLE history DROP COLUMN item_ids_json;
  ALTER TABLE history DROP COLUMN summary;
  ALTER TABLE items DROP COLUMN new_by;
  ALTER TABLE items DROP COLUMN new_at;`;
