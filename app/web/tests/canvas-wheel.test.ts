import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { setDebugReports } from '../src/debugReport';
import { work } from '../src/api/fixtures';
import { useSpace } from '../src/api/workspace';
import { zoom } from '../src/canvas/geometry';
import { bindCanvasWheel } from '../src/canvas/pointer';
import { modifiers } from '../src/input/actions';
import { loadInputs, useInputs } from '../src/input/store';

vi.mock('../src/api/client', async (load) => ({ ...(await load<typeof import('../src/api/client')>()), api: vi.fn() }));
const at = { x: 140, y: 80 };
const start = { x: 15, y: -25, scale: 1.5 };
const plain = { type: 'wheel', ...modifiers } as const;
const pinch = { ...plain, ctrl: true };

function dispatchWheel(fields: Partial<WheelEvent> = {}, position: typeof at | null = at) {
  const evt = Object.assign(new Event('wheel', { cancelable: true }), {
    deltaX: 0,
    deltaY: -80,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...fields,
  });
  const content = new EventTarget();
  const readPointer = vi.fn();
  bindCanvasWheel({
    getContent: () => content,
    setPointersPositions: readPointer,
    getPointerPosition: () => position,
  } as unknown as Parameters<typeof bindCanvasWheel>[0]);
  content.dispatchEvent(evt);
  expect(readPointer).toHaveBeenCalledWith(evt);
  return evt;
}

beforeEach(() => {
  vi.useFakeTimers();
  const w = work('滾輪測試');
  useSpace.setState({
    scene: { work: w, items: [], agents: [], sessions: [], layers: [], threads: [], permissions: [], seq: 0 },
    view: start,
  });
});
afterEach(() => {
  setDebugReports(false);
  vi.mocked(api).mockReset();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useSpace.setState({ scene: null });
  loadInputs();
});

it('logs actual wheel decisions once per binding after 500 ms idle, including direction changes, no cursor and limits', () => {
  setDebugReports(true);
  vi.mocked(api).mockResolvedValue({ ok: true });
  loadInputs({ scrollHorizontal: [{ ...plain, shift: true }], scrollVertical: [{ ...plain, alt: true }] });
  dispatchWheel();
  vi.advanceTimersByTime(499);
  dispatchWheel();
  dispatchWheel({ deltaY: 40 });
  dispatchWheel({ altKey: true, deltaY: 15 });
  dispatchWheel({ shiftKey: true, deltaX: -30 });
  dispatchWheel({ ctrlKey: true }, null);
  useSpace.setState({ view: { ...start, scale: 4 } });
  dispatchWheel();
  dispatchWheel({ shiftKey: true, deltaX: 0, deltaY: 0 });
  vi.advanceTimersByTime(799);
  expect(api).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(api).toHaveBeenCalledExactlyOnceWith(
    'postDebugLog',
    {
      body: {
        source: 'input',
        message: [
          '滾輪 縮放（以游標為中心）：完成（向上） 2 次、完成（向下） 1 次、已達縮放界限（向上） 1 次',
          'Alt＋滾輪 上下捲動畫面：完成（向下） 1 次',
          'Shift＋滾輪 左右捲動畫面：完成（向左） 1 次、沒有位移（沒有位移） 1 次',
          'Ctrl＋滾輪 縮放（以游標為中心）：找不到游標位置（向上） 1 次',
        ].join('\n'),
      },
    },
    true,
  );
});

it.each(['Win32', 'MacIntel'])('zooms around the pointer for plain and Ctrl+wheel by default on %s', (platform) => {
  vi.stubGlobal('navigator', { platform });
  loadInputs();
  expect(useInputs.getState().bindings.wheelZoom).toEqual([plain, pinch]);
  for (const ctrlKey of [false, true]) {
    useSpace.setState({ view: start });
    expect(dispatchWheel({ ctrlKey }).defaultPrevented).toBe(true);
    expect(useSpace.getState().view).toEqual(zoom(at, start, -80));
  }
});

it('cancels unbound canvas wheels and wheels without a pointer position without changing the view', () => {
  loadInputs({ wheelZoom: [] });
  expect(dispatchWheel({ ctrlKey: true }).defaultPrevented).toBe(true);
  expect(dispatchWheel().defaultPrevented).toBe(true);
  expect(useSpace.getState().view).toBe(start);
  loadInputs();
  expect(dispatchWheel({ ctrlKey: true }, null).defaultPrevented).toBe(true);
  expect(useSpace.getState().view).toBe(start);
});

it('scrolls on plain wheel and zooms on Ctrl+wheel when those bindings are customized', () => {
  loadInputs({ wheelZoom: [pinch], scrollVertical: [plain] });
  expect(dispatchWheel({ deltaX: 90, deltaY: 40 }).defaultPrevented).toBe(true);
  const scrolled = { ...start, y: start.y - 40 };
  expect(useSpace.getState().view).toEqual(scrolled);
  expect(dispatchWheel({ ctrlKey: true }).defaultPrevented).toBe(true);
  expect(useSpace.getState().view).toEqual(zoom(at, scrolled, -80));
});
