import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { item, work } from '../src/api/fixtures';
import { select, useSpace } from '../src/api/workspace';
import { keyboardZoom, world, type Scene } from '../src/canvas/geometry';
import { runItemAction } from '../src/canvas/itemExport';
import { bindCanvasKeys, isPanHeld } from '../src/canvas/shortcuts';
import { platformOf } from '../src/input/actions';
import { availableKey, bindingHint, matchKey, type KeyEvent } from '../src/input/match';
import { resolveBindings } from '../src/input/store';

vi.mock('../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/client')>()),
  api: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());

const plain = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
const codes: Record<string, string> = {
  ' ': 'Space',
  '=': 'Equal',
  '+': 'Equal',
  '-': 'Minus',
  '−': 'Minus',
  '0': 'Digit0',
};
const codeOf = (key: string) => (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : (codes[key] ?? key));
function shortcutsFor(name: string) {
  const platform = platformOf(name),
    bindings = resolveBindings(undefined, platform);
  return {
    label: (id: Parameters<typeof bindingHint>[0]) => bindingHint(id, bindings, platform),
    action(event: Omit<KeyEvent, 'code'> & { key: string; code?: string }) {
      const e = { ...event, code: event.code ?? codeOf(event.key) };
      // Pan is now a mouse binding with a held key, not a standalone shortcut.
      if (availableKey(e, platform) && isPanHeld({ inputs: undefined, bindings, held: [e.code] })) return 'spacePan';
      return matchKey(e, { platform, bindings });
    },
  };
}

it.each([
  ['MacIntel', true, '⌘Z'],
  ['Win32', false, 'Ctrl+Z'],
  ['Linux x86_64', false, 'Ctrl+Z'],
] as const)('%s uses its own undo and redo modifiers and accepts both deletion keys', (platform, mac, label) => {
  const shortcuts = shortcutsFor(platform);
  const undo = { ...plain, key: 'z', ctrlKey: !mac, metaKey: mac };
  expect(shortcuts.label('undo')).toBe(label);
  expect(shortcuts.action(undo)).toBe('undo');
  expect(shortcuts.action({ ...undo, key: 'Z', shiftKey: true })).toBe('redo');
  expect(shortcuts.action({ ...undo, ctrlKey: mac, metaKey: !mac })).toBeNull();
  expect(shortcuts.action({ ...undo, altKey: true })).toBeNull();
  for (const key of ['Delete', 'Backspace']) {
    expect(shortcuts.action({ ...plain, key })).toBe('delete');
    expect(shortcuts.action({ ...undo, key })).toBeNull();
  }
});

it.each([
  ['MacIntel', true, ['⌘C', '⌘⇧S', '⌥⌘R', '⌘D']],
  ['Win32', false, ['Ctrl+C', 'Ctrl+Shift+S', 'Shift+Alt+R', 'Ctrl+D']],
  ['Linux x86_64', false, ['Ctrl+C', 'Ctrl+Shift+S', 'Shift+Alt+R', 'Ctrl+D']],
] as const)('%s matches selected-item, pan, redo and zoom shortcuts with platform hints', (platform, mac, labels) => {
  const shortcuts = shortcutsFor(platform);
  const mod = { ...plain, ctrlKey: !mac, metaKey: mac };
  const reveal = mac ? { ...mod, altKey: true } : { ...plain, altKey: true, shiftKey: true };
  const cases = [
    ['undo', { ...mod, key: 'z' }],
    ['redo', { ...mod, key: 'Z', shiftKey: true }],
    ['delete', { ...plain, key: 'Delete' }],
    ['delete', { ...plain, key: 'Backspace' }],
    ['clipboard', { ...mod, key: 'c' }],
    ['download', { ...mod, key: 'S', shiftKey: true }],
    ['reveal', { ...reveal, key: mac ? '®' : 'R', code: 'KeyR' }],
    ['duplicate', { ...mod, key: 'd' }],
    ['spacePan', { ...plain, key: ' ' }],
    ['zoomIn', { ...mod, key: '=' }],
    ['zoomIn', { ...mod, key: '+', shiftKey: true, code: 'Equal' }],
    ['zoomIn', { ...mod, key: '=', shiftKey: true, code: 'Equal' }],
    ['zoomIn', { ...mod, key: '+', code: 'NumpadAdd' }],
    ['zoomOut', { ...mod, key: '−' }],
    ['zoomOut', { ...mod, key: '-', code: 'NumpadSubtract' }],
    ['zoomReset', { ...mod, key: '0' }],
    ['zoomReset', { ...mod, key: '0', code: 'Numpad0' }],
    [mac ? null : 'redo', { ...mod, key: 'y' }],
  ] as const;
  class Editable {
    constructor(readonly type: 'input' | 'textarea' | 'contenteditable') {}
    closest() {
      return this.type === 'contenteditable' ? null : this;
    }
    get isContentEditable() {
      return this.type === 'contenteditable';
    }
  }
  vi.stubGlobal('Element', Editable);
  vi.stubGlobal('HTMLElement', Editable);
  const native = new Set(['clipboard', 'undo', 'redo', 'delete', 'spacePan']);
  for (const [action, event] of cases) {
    expect(shortcuts.action(event), JSON.stringify(event)).toBe(action);
    for (const type of ['input', 'textarea', 'contenteditable'] as const) {
      expect(shortcuts.action({ ...event, target: new Editable(type) as unknown as EventTarget }), type).toBe(
        action && native.has(action) ? null : action,
      );
    }
  }
  expect((['clipboard', 'download', 'reveal', 'duplicate'] as const).map((action) => shortcuts.label(action))).toEqual(
    labels,
  );
});

function withTextareaKeys(run: (press: (event: { key: string } & Partial<typeof plain>) => boolean) => unknown) {
  return async () => {
    const document = new EventTarget();
    class Textarea extends EventTarget {
      closest(selector: string) {
        return selector.includes('textarea') ? this : null;
      }
    }
    const textarea = new Textarea();
    vi.stubGlobal('document', document);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('Element', Textarea);
    const unbind = bindCanvasKeys({
      escape: vi.fn(),
      action(action, repeat) {
        const { scene, selected } = useSpace.getState();
        const tile = scene?.items.find((tile) => tile.id === selected);
        if (action !== 'duplicate' || repeat || !scene || !tile) return false;
        runItemAction(action, scene, tile);
        return true;
      },
    });
    try {
      await run((fields) => {
        const key = Object.assign(new Event('keydown', { cancelable: true }), plain, fields, {
          code: codeOf(fields.key),
        });
        Object.defineProperty(key, 'target', { value: textarea });
        document.dispatchEvent(key);
        return key.defaultPrevented;
      });
    } finally {
      unbind();
      useSpace.setState({ selected: null, scene: null });
      vi.mocked(api).mockReset();
    }
  };
}

it(
  'duplicates the selected item from a focused textarea and cancels Ctrl+D',
  withTextareaKeys(async (press) => {
    const w = work('複製測試');
    const tile = { ...item(w.id, 'a0'), current_version: null };
    const scene: Scene = {
      work: w,
      items: [tile],
      agents: [],
      sessions: [],
      layers: [],
      threads: [],
      permissions: [],
      seq: 0,
    };
    useSpace.setState({ scene });
    select(tile.id);
    const copy = { ...tile, id: 'copy' };
    vi.mocked(api).mockResolvedValueOnce(copy);
    expect(press({ key: 'd', ctrlKey: true })).toBe(true);
    expect(api).toHaveBeenCalledExactlyOnceWith('createItem', {
      params: { id: w.id },
      body: expect.objectContaining({ kind: tile.kind, x: tile.x + 24, y: tile.y + 24 }),
    });
    await vi.waitFor(() => expect(useSpace.getState().selected).toBe(copy.id));
  }),
);

it(
  'leaves text edits to a focused textarea',
  withTextareaKeys((press) => {
    for (const key of ['c', 'x', 'v', 'a', 'z', 'y']) expect(press({ key, ctrlKey: true }), key).toBe(false);
    expect(press({ key: 'z', ctrlKey: true, shiftKey: true })).toBe(false);
    for (const key of ['Delete', 'Backspace', ' ']) expect(press({ key }), key).toBe(false);
    expect(api).not.toHaveBeenCalled();
  }),
);

it(
  'cancels the browser defaults of Sakkan shortcuts even when no item is selected',
  withTextareaKeys((press) => {
    for (const key of ['d', '=', '-', '0']) expect(press({ key, ctrlKey: true }), key).toBe(true);
    expect(press({ key: 'S', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(press({ key: 'R', altKey: true, shiftKey: true })).toBe(true);
    expect(api).not.toHaveBeenCalled();
  }),
);

it('zooms at the canvas center and resets to 100% with the same limits as the wheel', () => {
  const size = { width: 900, height: 520 },
    center = { x: 450, y: 260 };
  const view = { x: 72, y: -18, scale: 1.7 };
  for (const [action, compare] of [
    ['zoomIn', 1],
    ['zoomOut', -1],
    ['zoomReset', -1],
  ] as const) {
    const next = keyboardZoom(action, view, size);
    expect(Math.sign(next.scale - view.scale)).toBe(compare);
    expect(world(center, next).x).toBeCloseTo(world(center, view).x);
    expect(world(center, next).y).toBeCloseTo(world(center, view).y);
    if (action === 'zoomReset') expect(next.scale).toBe(1);
  }
  expect(keyboardZoom('zoomIn', { ...view, scale: 3.99 }, size).scale).toBe(4);
  expect(keyboardZoom('zoomOut', { ...view, scale: 0.101 }, size).scale).toBe(0.1);
});
