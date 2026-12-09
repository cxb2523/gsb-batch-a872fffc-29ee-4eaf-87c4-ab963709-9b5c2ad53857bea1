import { beforeEach, expect, it } from 'vitest';
import type { Agent, Session } from '@sakkan/shared';
import type { Scene } from '../src/canvas/geometry';
import { work } from '../src/api/fixtures';
import { beginDraft, editDraft, escapeComments, resetComments, useComments } from '../src/comments/state';
import { agentSessions, popupPosition } from '../src/comments/model';
const scene: Scene = {
  work: work('test'),
  agents: [{ id: 'a' } as Agent],
  sessions: [],
  items: [],
  threads: [],
  layers: [],
  seq: 0,
};
const at = { x: 21, y: 45 },
  release = { x: 72, y: 128 },
  mark = { kind: 'area' as const, world_rect_json: { ...at, w: 51, h: 83 } };
const start = (scene: Scene, add = false) => beginDraft(scene, at, [mark], add, mark.world_rect_json, release);
const get = useComments.getState;
beforeEach(resetComments);
it.each([0, 1, 2])('one saved agent, %i sessions: wait for installed agents before skipping the picker', (count) => {
  const sessions = Array.from(
    { length: count },
    (_, i) => ({ id: String(i), agent_id: 'a', updated_at: String(i) }) as Session,
  );
  start({ ...scene, sessions });
  expect(get().picking).toBe(true);
  expect(get().draft?.target).toEqual({ agentId: 'a', sessionId: sessions.at(-1)?.id ?? null });
});
it('opens picker at release with selection; Escape discards both; no agents still requires the picker', () => {
  start({ ...scene, agents: [] });
  expect(get()).toMatchObject({ picking: true, draft: { marks: [mark], release } });
  expect(popupPosition(release, { width: 800, height: 600 }, 220, 100)).toEqual({ left: 78, top: 134, width: 220 });
  expect(popupPosition({ x: 790, y: 599 }, { width: 800, height: 600 }, 300, 130)).toEqual({
    left: 492,
    top: 462,
    width: 300,
  });
  escapeComments();
  expect(get()).toMatchObject({ picking: false, draft: null });
});
it('sorts only the chosen agent sessions by latest activity', () => {
  const rows = [
    { id: 'o', agent_id: 'a', updated_at: '01' },
    { id: 'n', agent_id: 'a', updated_at: '02' },
    { id: 'x', agent_id: 'b', updated_at: '03' },
  ] as Session[];
  expect(agentSessions(rows, 'a').map((s) => s.id)).toEqual(['n', 'o']);
});
it('skips picker on additive selection and on a hidden draft, preserving recipient and text', () => {
  start(scene);
  editDraft({ text: 'A' });
  const multiple = { ...scene, agents: [...scene.agents, { id: 'b' } as Agent] };
  start(multiple, true);
  expect(get()).toMatchObject({ picking: false, draft: { marks: [mark, mark], text: 'A' } });
  useComments.setState({ hidden: true });
  escapeComments();
  start(multiple);
  expect(get()).toMatchObject({
    hidden: false,
    picking: false,
    draft: { target: { agentId: 'a', sessionId: null }, text: 'A', marks: [mark] },
  });
});
