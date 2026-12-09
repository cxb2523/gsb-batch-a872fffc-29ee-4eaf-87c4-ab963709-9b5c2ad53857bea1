import { expect, it } from 'vitest';
import { DEFAULT_DISPLAY_SETTINGS, inputBindingSchema, inputOverridesSchema, rest } from '../index.js';

const mods = { ctrl: false, shift: false, alt: false, meta: false };
it('validates key, mouse and wheel bindings without discarding an unknown action ID or an empty override', () => {
  const inputs = {
    future: [
      { type: 'key', key: 'KeyJ', ...mods, ctrl: true },
      { type: 'mouse', button: 'left', gesture: 'drag', hold: 'Space', ...mods },
      { type: 'wheel', ...mods },
    ],
    undo: [],
  };
  expect(inputOverridesSchema.parse(inputs)).toEqual(inputs);
  expect(rest.patchSettings.request.parse({ body: { inputs } })).toEqual({ body: { inputs } });
  expect(rest.getSettings.response.parse({ new_mark: 'click' })).toEqual({
    new_mark: 'click',
    ...DEFAULT_DISPLAY_SETTINGS,
    user_name: 'User',
    avatars: {},
  });
});

it('rejects malformed input binding shapes and an empty settings PATCH', () => {
  for (const binding of [
    { type: 'key', key: '', ...mods },
    { type: 'key', key: 'KeyJ', ...mods, hold: 'Space' },
    { type: 'mouse', button: 'secondary', gesture: 'double', ...mods },
    { type: 'mouse', button: 'left', gesture: 'move', ...mods },
    { type: 'wheel', ...mods, ctrl: 'true' },
    { type: 'wheel', ctrl: false },
  ])
    expect(inputBindingSchema.safeParse(binding).success).toBe(false);
  expect(rest.patchSettings.request.safeParse({ body: {} }).success).toBe(false);
});
