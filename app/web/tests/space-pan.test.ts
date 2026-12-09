import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { setDebugReports } from '../src/debugReport';
import { useInputs } from '../src/input/store';
import { resetComments, useComments } from '../src/comments/state';
import { useSpace } from '../src/api/workspace';
import { item, work } from '../src/api/fixtures';
import { bindCanvasKeys } from '../src/canvas/shortcuts';
import { zoom } from '../src/canvas/geometry';
import { bindCanvasWheel, useCanvasPointer } from '../src/canvas/pointer';
import { useSurface } from '../src/canvas/useSurface';

vi.mock('../src/api/client', async (load) => ({ ...(await load<typeof import('../src/api/client')>()), api: vi.fn() }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useCallback: <T>(callback: T) => callback,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: <T>(current: T) => ({ current }),
  useState: <T>(value: T | (() => T)) => [typeof value === 'function' ? (value as () => T)() : value, vi.fn()],
}));
vi.mock('../src/canvas/useImageDrop', () => ({ useImageDrop: () => vi.fn() }));
vi.mock('../src/canvas/cover', () => ({ captureCover: vi.fn() }));

afterEach(() => {
  setDebugReports(false);
  vi.mocked(api).mockReset();
  resetComments();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const noMods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
function pointerHandlers(id: string, hit: object | null) {
  const surface = useSurface(id);
  surface.stage.current = { getIntersection: () => hit } as never;
  const handlers = useCanvasPointer(id, [], surface, vi.fn(), vi.fn());
  const target = { setPointerCapture: vi.fn(), hasPointerCapture: vi.fn() };
  const pointer = (x: number, y: number, button = 0) =>
    ({
      ...noMods,
      button,
      isPrimary: true,
      target: { closest: () => null },
      currentTarget: target,
      pointerId: 45,
      clientX: x,
      clientY: y,
      timeStamp: 0,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    }) as unknown as Parameters<typeof handlers.down>[0];
  const capturePan = (e: ReturnType<typeof pointer>) => {
    handlers.down(e);
    const captured = vi.mocked(e.stopPropagation).mock.calls.length > 0;
    if (!captured) handlers.up(e);
    return captured;
  };
  return { handlers, pointer, capturePan, target };
}
it('records one resolved click or double-click, and only the two boundaries of each drag', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 600 }));
  vi.stubGlobal('localStorage', { getItem: () => null });
  setDebugReports(true);
  vi.mocked(api).mockResolvedValue({ ok: true });
  const w = work('手勢');
  const t = { ...item(w.id, 'a0'), current_version: null };
  useSpace.setState({
    selected: t.id,
    multi: [],
    scene: { work: w, items: [t], agents: [], sessions: [], threads: [], permissions: [], layers: [], seq: 0 },
    view: { x: 0, y: 0, scale: 1 },
  });
  const blank = pointerHandlers(w.id, null),
    hit = pointerHandlers(w.id, {
      findAncestor: (n: string) => (n === '.tile' ? { id: () => t.id, getAttr: () => undefined } : null),
    });
  function gesture(on: typeof blank, button: number, mods: Partial<typeof noMods>, drag: boolean, cancel = false) {
    const evt = (x: number) => Object.assign(on.pointer(x, 40, button), mods);
    on.handlers.down(evt(40));
    if (drag) for (let x = 50; x <= 90; x += 10) on.handlers.move(evt(x));
    if (cancel) on.handlers.cancel();
    else on.handlers.up(evt(drag ? 90 : 40));
  }
  gesture(blank, 0, {}, false);
  gesture(blank, 0, {}, false);
  gesture(hit, 0, { shiftKey: true }, false);
  gesture(blank, 0, {}, true);
  useInputs.setState({ held: ['Space'] });
  gesture(hit, 0, {}, true);
  useInputs.setState({ held: [] });
  gesture(blank, 0, { shiftKey: true }, true);
  gesture(blank, 0, { shiftKey: true }, true, true);
  for (const ctrlKey of [false, true]) {
    gesture(blank, 2, { ctrlKey }, false);
    gesture(blank, 2, { ctrlKey }, true);
  }
  useComments.setState({ sending: true });
  gesture(blank, 2, {}, false);
  gesture(blank, 2, {}, true);
  // Middle-click goes through the same lock check as the Delete shortcut.
  useSpace.setState({ scene: { ...useSpace.getState().scene!, items: [{ ...t, locked: true }] } });
  gesture(hit, 1, {}, false);
  await vi.advanceTimersByTimeAsync(300);
  const lines = vi
    .mocked(api)
    .mock.calls.flatMap(([k, q]) =>
      k === 'postDebugLog' && 'body' in q && q.body.source === 'input' ? q.body.message.split('\n') : [],
    );
  const boundaries = (s: string, end = '完成') => [`${s}：開始`, `${s}：結束：${end}`];
  expect(lines).toEqual([
    '左鍵雙擊 叫出對話清單：完成',
    'Shift＋左鍵點一下 加進或拿出選取：完成',
    ...boundaries('左鍵拖 平移畫面（空白處）'),
    ...boundaries('按住空白鍵＋左鍵拖 平移畫面（任何地方）'),
    ...boundaries('Shift＋左鍵拖 同時選好幾個'),
    ...boundaries('Shift＋左鍵拖 同時選好幾個', '操作已取消'),
    '右鍵點一下 選取並跟 agent 說話：完成',
    ...boundaries('右鍵拖 畫選區'),
    'Ctrl＋右鍵點一下 加選：完成',
    ...boundaries('Ctrl＋右鍵拖 加選畫選區'),
    '右鍵點一下 選取並跟 agent 說話：留言正在送出',
    ...boundaries('右鍵拖 畫選區', '留言正在送出'),
    '中鍵點一下 刪除：已鎖定，不能刪除',
  ]);
});

const key = (type: string) =>
  Object.assign(new Event(type, { cancelable: true }), { ...noMods, key: ' ', code: 'Space' });

it('uses space-left-drag over an object for panning, then restores the tool on release or blur', () => {
  vi.useFakeTimers();
  const window = Object.assign(new EventTarget(), { innerWidth: 900, innerHeight: 600 });
  const document = new EventTarget();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('navigator', { platform: 'Win32' });
  const w = work('暫時平移');
  useSpace.setState({
    selected: 'object',
    view: { x: 16, y: 24, scale: 1.2 },
    scene: { work: w, items: [], agents: [], sessions: [], layers: [], threads: [], permissions: [], seq: 0 },
  });
  const tile = { id: () => 'object' };
  const { handlers, pointer, capturePan, target } = pointerHandlers(w.id, {
    findAncestor: (name: string) => (name === '.tile' ? tile : null),
  });
  const unbind = bindCanvasKeys({ action: vi.fn(), escape: vi.fn() });
  const e = pointer(70, 80);
  try {
    expect(capturePan(pointer(70, 80))).toBe(false);
    const down = key('keydown');
    document.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(capturePan(pointer(70, 80, 1))).toBe(false);
    expect(capturePan(e)).toBe(true);
    expect(e.stopPropagation).toHaveBeenCalledOnce();
    expect(target.setPointerCapture).toHaveBeenCalledWith(45);
    handlers.move(pointer(90, 45));
    expect(useSpace.getState().view).toEqual({ x: 36, y: -11, scale: 1.2 });
    expect(useSpace.getState().selected).toBe('object');
    handlers.up(pointer(90, 45));
    document.dispatchEvent(key('keyup'));
    expect(capturePan(pointer(70, 80))).toBe(false);
    document.dispatchEvent(key('keydown'));
    window.dispatchEvent(new Event('blur'));
    expect(capturePan(pointer(70, 80))).toBe(false);
  } finally {
    unbind();
    useSpace.setState({ scene: null, selected: null });
  }
});

it.for(['space', 'left'] as const)(
  'keeps a wheel zoom made during a %s-drag pan and continues from the zoomed view',
  (how) => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 900, innerHeight: 600 }));
    const w = work('平移途中縮放');
    const start = { x: 16, y: 24, scale: 1.2 };
    useSpace.setState({
      selected: null,
      view: start,
      scene: { work: w, items: [], agents: [], sessions: [], layers: [], threads: [], permissions: [], seq: 0 },
    });
    const document = new EventTarget();
    vi.stubGlobal('document', document);
    const unbind = bindCanvasKeys({ action: vi.fn(), escape: vi.fn() });
    const { handlers, pointer, capturePan } = pointerHandlers(w.id, null);
    try {
      const e = pointer(70, 80);
      if (how === 'space') {
        document.dispatchEvent(key('keydown'));
        expect(capturePan(e)).toBe(true);
      } else handlers.down(e);
      handlers.move(pointer(90, 45));
      const panned = useSpace.getState().view;
      expect(panned).toEqual({ x: 36, y: -11, scale: 1.2 });
      const cursor = { x: 300, y: 200 };
      const content = new EventTarget();
      bindCanvasWheel({
        getContent: () => content,
        setPointersPositions: vi.fn(),
        getPointerPosition: () => cursor,
      } as unknown as Parameters<typeof bindCanvasWheel>[0]);
      content.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { ...noMods, deltaY: -300 }));
      const zoomed = zoom(cursor, panned, -300);
      expect(zoomed.scale).not.toBe(panned.scale);
      expect(useSpace.getState().view).toEqual(zoomed);
      handlers.move(pointer(100, 50));
      expect(useSpace.getState().view).toEqual({ ...zoomed, x: zoomed.x + 10, y: zoomed.y + 5 });
      handlers.up(pointer(100, 50));
    } finally {
      unbind();
      useSpace.setState({ scene: null, selected: null });
    }
  },
);
