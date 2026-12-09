import { expect, it, vi } from 'vitest';
import {
  AGENT_COLORS,
  DEFAULT_DISPLAY_SETTINGS,
  rest,
  type CanvasEvent,
  type Endpoint,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';
import { arrangeDrawing } from '../src/canvas/pen/drawing';
it('agent fixture: settings, seen, capture filtering, per-step history, 409 and status events match REST', async () => {
  vi.stubGlobal('location', { search: '?fixture=agent' });
  vi.useFakeTimers();
  try {
    const { dispatch, listen } = await import('../src/api/mock');
    const call = async <K extends Endpoint>(k: K, input: RequestOf<K>) =>
      rest[k].response.parse(await dispatch(k, input)) as ResponseOf<K>;
    const [w] = await call('listWorks', {}),
      params = { id: w.id };
    const s = await call('getWork', { params });
    const events: CanvasEvent[] = [];
    const stop = listen(w.id, (e) => events.push(e));
    const image = s.items.find((t) => t.kind === 'image')!,
      note = s.items.find((t) => t.kind === 'note')!;
    const before = arrangeDrawing(s.items, true, s.agents, true),
      after = arrangeDrawing(s.items, true, s.agents, false);
    expect(before.tiles.map((t) => t.id)).toContain(note.id);
    expect(before.strokes.get(image.id)?.[0].data).toMatchObject({ color: AGENT_COLORS['claude-code'], width: 2 });
    expect(after.tiles).toEqual([image]);
    expect(after.strokes.size).toBe(0);
    expect(await call('getSettings', {})).toEqual({
      new_mark: 'click',
      ...DEFAULT_DISPLAY_SETTINGS,
      user_name: 'User',
      avatars: {},
    });
    await call('patchSettings', { body: { new_mark: 'seen' } });
    expect(await call('getSettings', {})).toEqual({
      new_mark: 'seen',
      ...DEFAULT_DISPLAY_SETTINGS,
      user_name: 'User',
      avatars: {},
    });
    expect(image.new_by).toBeTruthy();
    await call('markSeen', { params, body: { item_ids: [image.id] } });
    expect(events.at(-1)).toMatchObject({ type: 'item.updated', payload: { new_by: null } });
    const rows = await call('listHistory', { params });
    expect(await call('listHistory', { params, query: { limit: 1, before: rows[0].id } })).toEqual([rows[1]]);
    for (const key of ['undo', 'revert'] as const)
      await expect(
        call(key, { params: key === 'undo' ? params : { ...params, history_id: rows.at(-1)!.id } } as RequestOf<
          typeof key
        >),
      ).rejects.toMatchObject({ status: 409, conflictId: rows[1].id });
    const step = { params: { ...params, history_id: rows[0].id } };
    await call('revert', step);
    expect((await call('getWork', { params })).items.map((t) => t.id)).not.toContain(note.id);
    await call('reapply', step);
    expect((await call('getWork', { params })).items.map((t) => t.id)).toContain(note.id);
    expect(events.some((e) => e.type === 'history.updated')).toBe(true);
    await call('createMessage', {
      params,
      body: {
        client_key: '1'.repeat(26),
        text: '測試',
        session_id: s.sessions[0].id,
        anchor_x: 0,
        anchor_y: 0,
        selections: [],
      },
    });
    vi.advanceTimersByTime(1200);
    expect(events.some((e) => e.type === 'agent.status' && e.payload.state === 'working')).toBe(true);
    expect((await call('listWorks', {}))[0].busy).toBe(true);
    vi.advanceTimersByTime(2000);
    expect((await call('listWorks', {}))[0].busy).toBe(false);
    stop();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
