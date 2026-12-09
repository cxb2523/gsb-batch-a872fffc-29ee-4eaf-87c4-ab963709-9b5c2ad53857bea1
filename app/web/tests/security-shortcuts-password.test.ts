import type { RequestOf } from '@sakkan/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { bindCanvasKeys } from '../src/canvas/shortcuts';
import { setDebugReports } from '../src/debugReport';
import { modifiers } from '../src/input/actions';
import { loadInputs } from '../src/input/store';

vi.mock('../src/api/client', async (load) => ({
  ...(await load<typeof import('../src/api/client')>()),
  api: vi.fn(),
}));

const request = vi.mocked(api);
const inputMessages = () =>
  request.mock.calls
    .filter(([key]) => key === 'postDebugLog')
    .map(([, req]) => (req as RequestOf<'postDebugLog'>).body)
    .filter((b) => b.source === 'input')
    .map((b) => b.message);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { platform: 'Win32' });
  request.mockResolvedValue({ ok: true });
  setDebugReports(true);
});

afterEach(() => {
  setDebugReports(false);
  request.mockReset();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  loadInputs();
});

it('skips debug key logging when typing inside a password input', () => {
  // Single-key rebinding on KeyP (plain key, no modifiers) plus modifier/F-key probes.
  loadInputs({ undo: [{ type: 'key', key: 'KeyP', ...modifiers }] });

  class FakeInput extends EventTarget {
    constructor(readonly type: string) {
      super();
    }
    closest(selector: string) {
      return selector.includes('input') ? this : null;
    }
    matches() {
      return false;
    }
  }

  const target = new EventTarget();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', target);
  vi.stubGlobal('Element', FakeInput);
  vi.stubGlobal('HTMLInputElement', FakeInput);

  const unbind = bindCanvasKeys({ escape: () => {}, action: () => true });
  const dispatchKey = (el: FakeInput, code: string, fields: Record<string, unknown> = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), {
      code,
      key: code,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      ...fields,
    });
    Object.defineProperty(event, 'target', { value: el });
    target.dispatchEvent(event);
  };

  try {
    const passwordInput = new FakeInput('password');
    dispatchKey(passwordInput, 'KeyP');
    dispatchKey(passwordInput, 'Delete');
    dispatchKey(passwordInput, 'KeyK', { ctrlKey: true });
    dispatchKey(passwordInput, 'F1');
    vi.advanceTimersByTime(350);
    expect(inputMessages()).toEqual([]);

    const textInput = new FakeInput('text');
    dispatchKey(textInput, 'KeyP');
    vi.advanceTimersByTime(350);
    expect(inputMessages()).toEqual(['P 復原：輸入框有焦點，這個鍵交給輸入框']);
  } finally {
    unbind();
  }
});
