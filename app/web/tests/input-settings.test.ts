import { afterEach, expect, it, vi } from 'vitest';
import type { InputBinding } from '@sakkan/shared';
import { api, saveInputOverrides } from '../src/api/client';
import { loadSettings } from '../src/api/agentView';
import { bindingHint } from '../src/input/match';
import { loadInputs, useInputs } from '../src/input/store';

const newBinding = {
  type: 'key',
  key: 'KeyJ',
  ctrl: true,
  shift: false,
  alt: false,
  meta: false,
} satisfies InputBinding;
const future = { type: 'wheel', ctrl: true, shift: false, alt: false, meta: false } satisfies InputBinding;
const json = (value: unknown) => new Response(JSON.stringify(value));
afterEach(() => {
  vi.unstubAllGlobals();
  loadInputs();
});

it('loads settings once, ignores unknown actions at runtime and leaves them out of subsequent PATCH requests', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(json({ new_mark: 'click', inputs: { future: [future] } }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('navigator', { platform: 'Win32' });
  await loadSettings();
  expect(useInputs.getState().inputs).toEqual({ future: [future] });
  expect(useInputs.getState().bindings).not.toHaveProperty('future');
  expect(bindingHint('duplicate', useInputs.getState().bindings)).toBe('Ctrl+D');
  const inputs = { duplicate: [newBinding], future: [future] };
  const notifications = vi.fn(),
    unsubscribe = useInputs.subscribe(notifications);
  try {
    fetch.mockResolvedValueOnce(json({ new_mark: 'click', inputs }));
    await saveInputOverrides({ duplicate: [newBinding] });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ inputs: { duplicate: [newBinding] } }),
      }),
    );
    expect(notifications).toHaveBeenCalledOnce();
    expect(bindingHint('duplicate', useInputs.getState().bindings)).toBe('Ctrl+J');
    fetch.mockResolvedValueOnce(json({ new_mark: 'click', inputs: { future: [future] } }));
    await saveInputOverrides({});
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/settings',
      expect.objectContaining({ body: JSON.stringify({ inputs: { duplicate: null } }) }),
    );
    expect(useInputs.getState().inputs).toEqual({ future: [future] });
    expect(bindingHint('duplicate', useInputs.getState().bindings)).toBe('Ctrl+D');
  } finally {
    unsubscribe();
  }
});

it('applies the validated PATCH response, ignoring an older GET and a failed PATCH', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  let respond!: (value: Response) => void;
  fetch.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      respond = resolve;
    }),
  );
  const initial = api('getSettings', {});
  fetch.mockResolvedValueOnce(json({ new_mark: 'click', inputs: { duplicate: [newBinding] } }));
  await api('patchSettings', { body: { inputs: { duplicate: [] } } });
  respond(json({ new_mark: 'click' }));
  await initial;
  expect(useInputs.getState().bindings.duplicate).toEqual([newBinding]);
  fetch.mockResolvedValueOnce(new Response('{}', { status: 400 }));
  await expect(api('patchSettings', { body: { inputs: {} } })).rejects.toThrow();
  expect(useInputs.getState().bindings.duplicate).toEqual([newBinding]);
});
