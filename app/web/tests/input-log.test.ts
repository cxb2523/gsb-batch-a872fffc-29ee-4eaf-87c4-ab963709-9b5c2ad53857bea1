import type { RequestOf } from '@sakkan/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { ApiError } from '../src/api/apiError';
import { item, version, work } from '../src/api/fixtures';
import { select, selectMany, useSpace } from '../src/api/workspace';
import { useArrangement } from '../src/canvas/arrangement';
import { resetComments, useComments } from '../src/comments/state';
import { canvasEscape, canvasKeyAction } from '../src/canvas/keyboardActions';
import { bindCanvasKeys, type KeyboardAction } from '../src/canvas/shortcuts';
import { inputResult, reportInput, reportWheel, setDebugReports } from '../src/debugReport';
import { modifiers } from '../src/input/actions';
import { label } from '../src/input/match';
import { loadInputs, useInputs } from '../src/input/store';
import { observeInput, traceInput } from '../src/input/trace';

vi.mock('../src/api/client', async (load) => ({ ...(await load<typeof import('../src/api/client')>()), api: vi.fn() }));
const request = vi.mocked(api);
const bodies = () =>
  request.mock.calls
    .filter(([key]) => key === 'postDebugLog')
    .map(([, req]) => (req as RequestOf<'postDebugLog'>).body)
    .filter((b) => b.source === 'input')
    .map((b) => b.message);
const w = work('操作測試');
const image = { ...item(w.id, 'a0'), current_version: null };
const b = { ...image, id: item(w.id, 'a1').id };
const group = { ...item(w.id, 'a2'), kind: 'group' as const, current_version: null };
const scene = {
  work: w,
  items: [image, b, group],
  agents: [],
  layers: [],
  sessions: [],
  threads: [],
  permissions: [],
  seq: 0,
};
const optional = { type: 'key' as const, key: 'KeyL', ...modifiers, alt: true };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { platform: 'Win32' });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  loadInputs({ arrangeGroup: [optional] });
  useSpace.setState({ scene, selected: null, multi: [], groupEdit: null, view: { x: 0, y: 0, scale: 1 } });
  request.mockResolvedValue({ ok: true });
  setDebugReports(true);
});
afterEach(() => {
  setDebugReports(false);
  request.mockReset();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useArrangement.setState({ active: undefined });
  loadInputs();
});

it('off allocates no timers or reports; disabling discards pending wheels, batches and late results', () => {
  setDebugReports(false);
  reportInput('未開啟');
  reportWheel('滾輪', '完成');
  expect(vi.getTimerCount()).toBe(0);
  setDebugReports(true);
  const late = inputResult('舊操作');
  reportInput('舊操作');
  reportWheel('滾輪', '完成');
  setDebugReports(false);
  setDebugReports(true);
  late();
  vi.runAllTimers();
  expect(request).not.toHaveBeenCalled();
});
it('batches at most once in 300 ms, never truncating away the tail of a burst', () => {
  reportInput('一');
  vi.advanceTimersByTime(299);
  reportInput('二');
  expect(request).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(bodies()).toEqual(['一\n二']);
  const big = 'a'.repeat(8188);
  reportInput(big);
  reportInput('XYZ');
  reportInput('下一批\n單行');
  vi.advanceTimersByTime(300);
  expect(bodies()).toEqual(['一\n二', big + '\nXYZ']);
  vi.advanceTimersByTime(299);
  expect(bodies()).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(bodies()[2]).toBe('下一批 單行');
});
it('Escape reports a dismissed selection, an empty canvas, and a draft that is still sending', () => {
  const target = Object.assign(new EventTarget(), { querySelector: () => null });
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', target);
  const unbind = bindCanvasKeys({ escape: canvasEscape, action: canvasKeyAction });
  const esc = () =>
    target.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        key: 'Escape',
        code: 'Escape',
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
      }),
    );
  try {
    select(image.id);
    esc();
    esc();
    useComments.setState({ drawing: { x: 1, y: 1, w: 1, h: 1 }, sending: true });
    esc();
    vi.advanceTimersByTime(300);
    expect(bodies()[0]).toBe(
      'Esc 關閉或取消：完成\nEsc 關閉或取消：沒有可以關閉或取消的操作\nEsc 關閉或取消：留言正在送出，不能取消草稿',
    );
  } finally {
    unbind();
    resetComments();
  }
});
const keys: KeyboardAction[] = [
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'toggleGridSnap',
  'undo',
  'redo',
  'delete',
  'duplicate',
  'clipboard',
  'download',
  'reveal',
  'createGroup',
  'ungroup',
  'arrangeGroup',
];
async function press(id: KeyboardAction, repeat = false) {
  const binding = useInputs.getState().bindings[id][0];
  const result = traceInput({ id, binding });
  try {
    await observeInput(() => canvasKeyAction(id, repeat), result);
  } catch {
    /* The UI's run() shows the same failure capsule. */
  }
  vi.advanceTimersByTime(300);
  const line = bodies().at(-1)!;
  expect(line).toContain(label(binding));
  return line.split('：').slice(1).join('：');
}
it.each(keys)('%s reports the real successful action and no-work guard', async (id) => {
  useSpace.setState({ scene: null });
  expect(await press(id)).toBe('沒有開啟作品');
  const v = version(image, '0'.repeat(64));
  const t = { ...image, current_version: v, current_version_id: v.id };
  useSpace.setState({ scene: { ...scene, items: [t, b, group] }, selected: t.id, view: { x: 0, y: 0, scale: 2 } });
  if (id === 'createGroup') {
    selectMany([t.id, b.id]);
    request.mockResolvedValueOnce(group);
  } else if (id === 'ungroup' || id === 'arrangeGroup') {
    select(group.id);
    request.mockResolvedValueOnce([]);
  } else if (id === 'delete' || id === 'duplicate') request.mockResolvedValueOnce({ ...image, rev: 1 });
  else if (id === 'undo' || id === 'redo') request.mockResolvedValueOnce({ applied: true, seq: 1 });
  else if (id === 'toggleGridSnap')
    vi.stubGlobal('fetch', async () => Response.json({ new_mark: 'click', snap: { grid: true, guides: true } }));
  else if (id === 'download') vi.stubGlobal('document', { createElement: () => ({ click: vi.fn() }) });
  else if (id === 'clipboard') {
    vi.stubGlobal('navigator', { platform: 'Win32', clipboard: { write: async () => {} } });
    vi.stubGlobal('ClipboardItem', class {});
    vi.stubGlobal('fetch', async () => new Response(new Blob(['png'], { type: 'image/png' })));
  }
  expect(await press(id)).toBe('完成');
});
it.each(['delete', 'duplicate', 'clipboard', 'download', 'reveal'] as const)(
  '%s explains repeats, empty selection and applicable selection restrictions',
  async (id) => {
    expect(await press(id, true)).toBe('按住按鍵不會重複執行');
    expect(await press(id)).toBe('沒有選中東西');
    if (id === 'delete') {
      useSpace.setState({ scene: { ...scene, items: [{ ...image, locked: true }] } });
      select(image.id);
      expect(await press(id)).toBe('已鎖定，不能刪除');
    } else {
      selectMany([image.id, b.id]);
      expect(await press(id)).toBe('請只選中一個物件');
      select(group.id);
      expect(await press(id)).toBe('選中的是群組');
      select(image.id);
      if (id === 'duplicate') {
        useSpace.setState({ scene: { ...scene, items: [{ ...image, kind: 'stroke' }] } });
        expect(await press(id)).toBe('不能單獨複製筆跡');
        useSpace.setState({ scene: { ...scene, items: [{ ...image, locked: true }] } });
        request.mockResolvedValueOnce(b);
        expect(await press(id)).toBe('完成');
      } else {
        expect(await press(id)).toBe('選中的物件沒有目前版本');
        useSpace.setState({ scene: { ...scene, items: [{ ...image, kind: 'note' }] } });
        expect(await press(id)).toBe('選中的物件沒有媒體原檔');
        const v = { ...version(image, '1'.repeat(64)), downloadable: false };
        useSpace.setState({ scene: { ...scene, items: [{ ...image, kind: 'video', current_version: v }] } });
        if (id === 'download') expect(await press(id)).toBe('這個版本不提供下載');
        if (id === 'clipboard') expect(await press(id)).toBe('只有圖片可以複製到剪貼簿');
      }
    }
  },
);
it.each(['createGroup', 'arrangeGroup', 'ungroup'] as const)(
  '%s reports group editing, missing members and repeated keys',
  async (id) => {
    useSpace.setState({ groupEdit: group.id });
    expect(await press(id)).toBe('正在編輯組名');
    select(image.id);
    expect(await press(id, true)).toBe('按住按鍵不會重複執行');
    expect(await press(id)).toBe(id === 'createGroup' ? '沒有選中兩個以上' : '沒有選中一個群組');
    if (id === 'arrangeGroup') {
      select(group.id);
      useArrangement.setState({ active: { work: w.id, from: new Map() } });
      expect(await press(id)).toBe('前一次排整齊還在進行');
    }
  },
);
it('reports zoom limits, snap repeat, empty history, conflicts and transport rejection instead of completion', async () => {
  expect(await press('zoomReset')).toBe('已經是 100%');
  for (const [scale, id] of [
    [4, 'zoomIn'],
    [0.1, 'zoomOut'],
  ] as const) {
    useSpace.setState({ view: { x: 0, y: 0, scale } });
    expect(await press(id)).toBe('已達縮放界限');
  }
  expect(await press('toggleGridSnap', true)).toBe('按住按鍵不會重複執行');
  for (const [id, reason] of [
    ['undo', '沒有可復原的步驟'],
    ['redo', '沒有可重做的步驟'],
  ] as const) {
    request.mockResolvedValueOnce({ applied: false, seq: 1 });
    expect(await press(id)).toBe(reason);
  }
  request.mockRejectedValueOnce(new ApiError('需要確認歷史衝突', 409, 'step'));
  expect(await press('undo')).toBe('需要確認歷史衝突');
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'PATCH') throw Error('儲存設定失敗');
    return Response.json({ new_mark: 'click' });
  });
  expect(await press('toggleGridSnap')).toBe('儲存設定失敗');
});
it('physical keys: reports remapped/missing modifiers and F1–F12, leaves typing private and respects focus and platform', () => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  loadInputs({ createGroup: [] });
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  vi.stubGlobal('document', target);
  const unbind = bindCanvasKeys({ escape: () => {}, action: canvasKeyAction });
  const send = (code: string, fields: Record<string, unknown> = {}) =>
    target.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        code,
        key: code,
        ctrlKey: false,
        shiftKey: false,
        metaKey: false,
        altKey: false,
        ...fields,
      }),
    );
  try {
    send('KeyG', { metaKey: true });
    send('KeyK', { ctrlKey: true });
    send('KeyK', { altKey: true });
    send('F1');
    send('F12');
    send('F13');
    send('KeyT');
    send('KeyT', { shiftKey: true });
    send('MetaLeft', { metaKey: true });
    vi.advanceTimersByTime(300);
    expect(bodies()).toEqual([
      '⌘G：沒有對應的操作\n⌃K：沒有對應的操作\n⌥K：沒有對應的操作\nF1：沒有對應的操作\nF12：沒有對應的操作',
    ]);
    class Input extends EventTarget {
      closest() {
        return this;
      }
      matches() {
        return true;
      }
    }
    vi.stubGlobal('Element', Input);
    const e = Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'Delete',
      code: 'Delete',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    });
    Object.defineProperty(e, 'target', { value: new Input() });
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    send('Enter');
    send('Enter', { shiftKey: true });
    vi.advanceTimersByTime(301);
    expect(bodies().at(-1)).toBe(
      '⌦ 刪除：留言框有焦點，這個鍵交給輸入框\nEnter 送出：留言框沒有焦點\n⇧Enter 換行：留言框沒有焦點',
    );
  } finally {
    unbind();
  }
});
