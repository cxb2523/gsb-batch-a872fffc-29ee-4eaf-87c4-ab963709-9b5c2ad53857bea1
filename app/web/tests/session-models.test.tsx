import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Agent, ModelChoice, Session } from '@sakkan/shared';
import { api } from '../src/api/client';
import { work } from '../src/api/fixtures';
import { useSpace } from '../src/api/workspace';
import type { Scene } from '../src/canvas/geometry';
import { modelChoice, saveModelChoice } from '../src/comments/modelChoice';
import { ModelOptions, ModelTag } from '../src/comments/ModelPicker';
import { sendDraft } from '../src/comments/sendDraft';
import { beginDraft, editDraft, resetComments, useComments } from '../src/comments/state';

vi.mock('../src/api/client', () => ({ api: vi.fn() }));
vi.mock('../src/comments/capture', () => ({ captureSelections: async () => [] }));

const fast = { model: 'p/fast', effort: null };
const slow = { model: 'p/slow', effort: 'high' };
const catalog = {
  models: [
    { id: 'p/fast', name: 'Quick model', detail: 'Provider', efforts: [] },
    { id: 'p/slow', name: 'Deep model', efforts: ['low', 'high'] },
  ],
  current: { model: 'p/slow', effort: 'low' },
};
const scene: Scene = {
  work: work('Models'),
  items: [],
  layers: [],
  threads: [],
  seq: 1,
  agents: [{ id: 'a' } as Agent],
  sessions: [
    { id: 'first', agent_id: 'a', updated_at: '01', ...fast } as Session,
    { id: 'second', agent_id: 'a', updated_at: '02', ...slow } as Session,
  ],
};
const first = { agentId: 'a', sessionId: 'first' };
const second = { agentId: 'a', sessionId: 'second' };
const draft = { agentId: 'a', sessionId: null };
const defaults = { model: null, effort: null };
const onChoose = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  resetComments();
  useSpace.setState({ scene });
  beginDraft(scene, { x: 0, y: 0 }, [], false);
});
it('shows the model pill, agent default, loading and error, and only supported effort buttons', () => {
  const tag = (choice: typeof defaults | typeof fast | typeof slow, ready = true) =>
    renderToStaticMarkup(
      <ModelTag choice={choice} catalog={ready ? catalog : undefined} open={false} onToggle={onChoose} />,
    );
  const options = (choice: typeof defaults | typeof fast | typeof slow) =>
    renderToStaticMarkup(<ModelOptions data={{ catalog }} choice={choice} onChoose={onChoose} />);
  expect(tag(slow)).toContain('aria-label="模型：Deep model · high"');
  expect(tag(defaults)).toContain('aria-label="模型：Deep model · low"');
  expect(tag(defaults, false)).toContain('預設');
  expect(options(slow)).toContain('agent 預設');
  expect(options(slow)).toContain('Provider');
  expect(options(slow)).toContain('思考強度');
  expect(options(slow)).toContain('>low</button>');
  expect(options(slow)).toMatch(/>high(?:<svg|<\/button>)/);
  expect(options(slow)).not.toContain('>max</button>');
  expect(options(fast)).not.toContain('思考強度');
  expect(
    renderToStaticMarkup(<ModelOptions data={{ loading: true }} choice={defaults} onChoose={onChoose} />),
  ).toContain('讀取中…');
  expect(
    renderToStaticMarkup(<ModelOptions data={{ error: 'agent 不可用' }} choice={defaults} onChoose={onChoose} />),
  ).toContain('agent 不可用');
});
it('never shows the model ID in the tag when display names are unavailable', () => {
  const html = renderToStaticMarkup(<ModelTag choice={slow} open={false} onToggle={onChoose} />);
  expect(html).not.toContain(slow.model);
});
it('checks just the agent-default row until a model is selected explicitly', () => {
  function checked(choice: ModelChoice) {
    const html = renderToStaticMarkup(<ModelOptions data={{ catalog }} choice={choice} onChoose={onChoose} />);
    return [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*><span(?: title="[^"]+")?>([^<]+)/g)].map(
      (row) => row[1],
    );
  }
  expect(checked(defaults)).toEqual(['agent 預設']);
  expect(checked({ ...defaults, effort: 'low' })).toEqual(['agent 預設']);
  expect(checked(slow)).toEqual(['Deep model']);
});
it('waits for the session model update before posting an immediately submitted comment', async () => {
  editDraft({ target: first, text: 'Use the new model' });
  const patched = Promise.withResolvers<never>();
  vi.mocked(api).mockReturnValueOnce(patched.promise);
  const choosing = saveModelChoice(scene.work.id, first, slow);
  const posting = sendDraft([], { tiles: [], strokes: new Map(), agents: [], badges: new Map() });
  expect(api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api).mock.calls[0][0]).toBe('patchSessionModel');
  patched.resolve(undefined as never);
  await Promise.all([choosing, posting]);
  expect(vi.mocked(api).mock.calls.map(([name]) => name)).toEqual(['patchSessionModel', 'createMessage']);
});
it('follows the selected session, saves existing settings and sends new-session choices with the draft', async () => {
  editDraft({ target: first });
  expect(modelChoice(scene, first)).toEqual(fast);
  await saveModelChoice(scene.work.id, first, slow);
  expect(api).toHaveBeenCalledWith('patchSessionModel', {
    params: { id: scene.work.id, session_id: 'first' },
    body: slow,
  });
  editDraft({ target: second });
  expect(modelChoice(scene, second)).toEqual(slow);
  editDraft({ target: draft, text: 'New message' });
  await saveModelChoice(scene.work.id, draft, fast);
  expect(modelChoice(scene, draft, useComments.getState().draft?.modelChoice)).toEqual(fast);
  editDraft({ target: { agentId: 'another', sessionId: null } });
  expect(useComments.getState().draft?.modelChoice).toBeUndefined();
  editDraft({ target: draft });
  await saveModelChoice(scene.work.id, draft, fast);
  useComments.setState({ hidden: true });
  beginDraft(scene, { x: 2, y: 3 }, [], false);
  expect(useComments.getState().draft?.modelChoice).toEqual(fast);
  vi.mocked(api).mockResolvedValueOnce({ id: 'new-session' } as never);
  await sendDraft([], { tiles: [], strokes: new Map(), agents: [], badges: new Map() });
  expect(api).toHaveBeenCalledWith('createSession', { params: { id: scene.work.id, agent_id: 'a' }, body: fast });
  expect(api).toHaveBeenCalledWith(
    'createMessage',
    expect.objectContaining({ body: expect.objectContaining({ session_id: 'new-session' }) }),
  );
});
