import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { finishResize } from '../src/canvas/TileNode';
import { dragTrace, traceMouse } from '../src/input/trace';
import { setDebugReports } from '../src/debugReport';
import { CommentInput } from '../src/comments/Input';
import { mediaKey, MediaSession } from '../src/canvas/media/session';
import { MediaControls } from '../src/canvas/media/MediaControls';
import { item, version, work } from '../src/api/fixtures';
import { useSpace } from '../src/api/workspace';
import { useCanvasMovement } from '../src/canvas/useCanvasMovement';
import { useCanvasSnap } from '../src/canvas/useCanvasSnap';

const unmounts: Array<() => void> = [];
vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useRef: <T,>(current: T) => ({ current }),
  useState: <T,>(x: T | (() => T)) => [typeof x === 'function' ? (x as () => T)() : x, vi.fn()],
  useEffect: (f: () => void | (() => void)) => {
    const cleanup = f();
    if (cleanup) unmounts.push(cleanup);
  },
  useLayoutEffect: () => {},
}));
vi.mock('react-konva', () => ({ Rect: () => null }));
vi.mock('../src/api/client', async (load) => ({ ...(await load<typeof import('../src/api/client')>()), api: vi.fn() }));
function debug() {
  vi.useFakeTimers();
  setDebugReports(true);
  vi.mocked(api).mockResolvedValue({ ok: true });
}
async function lines() {
  await vi.advanceTimersByTimeAsync(300);
  return vi
    .mocked(api)
    .mock.calls.flatMap(([k, q]) =>
      k === 'postDebugLog' && 'body' in q && q.body.source === 'input' ? q.body.message.split('\n') : [],
    );
}
afterEach(() => {
  for (const f of unmounts.splice(0).reverse()) f();
  setDebugReports(false);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(api).mockReset();
});
it('Enter reports the send result or exact blocking reason; Shift+Enter stays native, without logging the draft', async () => {
  debug();
  const submit = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('送出失敗'));
  function key(value: string, disabledReason?: string, shiftKey = false) {
    const el = CommentInput({ value, disabledReason, onSend: submit, onChange: vi.fn(), placeholder: '回覆' });
    const ev = {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey,
      preventDefault: vi.fn(),
    };
    el.props.children[0].props.onKeyDown({ ...ev, nativeEvent: ev });
    return ev;
  }
  key('私人內容');
  await Promise.resolve();
  key('私人內容');
  await Promise.resolve();
  key('   ');
  key('私人內容', '沒有選擇 agent');
  key('私人內容', '留言正在送出');
  key('私人內容', '回覆正在送出');
  expect(key('私人內容', undefined, true).preventDefault).not.toHaveBeenCalled();
  expect(await lines()).toEqual([
    'Enter 送出：完成',
    'Enter 送出：送出失敗',
    'Enter 送出：留言是空的',
    'Enter 送出：沒有選擇 agent',
    'Enter 送出：留言正在送出',
    'Enter 送出：回覆正在送出',
    'Shift+Enter 換行：完成',
  ]);
});
it('logs media double-clicks with page/video outcomes rather than claiming an unavailable player succeeded', async () => {
  debug();
  const session = new MediaSession();
  const handlers = new Map<string, (e: unknown) => void>();
  const group = { current: { on: (key: string, f: (e: unknown) => void) => handlers.set(key, f), off: vi.fn() } };
  const row = item('work', 'a0');
  const media = (kind: 'html' | 'video', ready: boolean, inking = false) => {
    const v = version(row, 'a'.repeat(64), kind === 'html' ? 'text/html' : 'video/mp4');
    const tile = { ...row, kind, current_version: ready ? v : null, current_version_id: ready ? v.id : null };
    MediaControls({ t: tile, session, group: group as never, inking });
    return tile;
  };
  const click = async (name = '') => {
    handlers.get('dblclick.media')!({ evt: { button: 0 }, target: { name: () => name } });
    await Promise.resolve();
  };
  media('html', true);
  await click();
  await click();
  media('html', false);
  await click();
  media('html', true, true);
  await click();
  const t = media('video', true);
  await click();
  session.video(mediaKey(t), { duration: null, time: 0, playing: false, seek: vi.fn(), toggle: (done) => done?.() });
  await click();
  await click('media-play');
  expect(await lines()).toEqual([
    '左鍵雙擊 操作網頁和文件卡：完成',
    '左鍵雙擊 操作網頁和文件卡：這張卡已經開啟',
    '左鍵雙擊 操作網頁和文件卡：選中的物件沒有目前版本',
    '左鍵雙擊 操作網頁和文件卡：正在使用畫筆',
    '左鍵雙擊 播放影片：影片尚未載入',
    '左鍵雙擊 播放影片：完成',
    '左鍵雙擊 播放影片：播放按鈕已處理第一下點擊',
  ]);
});
it.each([1, 2])('reports the committed corner resize with scale %s, including a stationary handle', async (scale) => {
  debug();
  const w = work('拉四角'),
    t = { ...item(w.id, 'a0'), current_version: null };
  const shape = { width: () => t.w, height: () => t.h, scaleX: () => scale, scaleY: () => scale, size: vi.fn() };
  const g = { x: () => t.x, y: () => t.y, getChildren: () => [] };
  vi.mocked(api).mockResolvedValueOnce({ ...t, w: t.w * scale, h: t.h * scale, rev: t.rev + 1 });
  const trace = dragTrace(traceMouse('resizeItem', 'drag'));
  trace?.start();
  finishResize(w.id, t, shape as never, g as never, trace);
  expect(await lines()).toEqual([
    '左鍵拖 拉四角縮放：開始',
    `左鍵拖 拉四角縮放：結束：${scale === 1 ? '大小沒有改變' : '完成'}`,
  ]);
});
it('move and pause-snap report a single start and end, rejection, cancellation or no displacement', async () => {
  debug();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('MouseEvent', class {});
  const w = work('移動');
  const t = { ...item(w.id, 'a0'), current_version: null };
  useSpace.setState({
    scene: { work: w, items: [t], agents: [], layers: [], sessions: [], threads: [], permissions: [], seq: 0 },
    selected: t.id,
    multi: [],
    view: { x: 0, y: 0, scale: 1 },
  });
  const snap = useCanvasSnap([t], { width: 800, height: 600 });
  const { movement } = useCanvasMovement(w.id, snap, vi.fn());
  expect(movement.begin({ ...t, locked: true })).toBe(false);
  expect(movement.begin(t)).toBe(true);
  expect(movement.begin(t)).toBe(false);
  movement.end(t.id);
  movement.begin(t);
  for (let i = 1; i <= 8; i++) movement.update(t.id, { x: 20 * i, y: 2 }, { ctrlKey: true } as MouseEvent);
  vi.mocked(api).mockResolvedValueOnce({ ...t, rev: 1, x: 160, y: 2 });
  movement.end(t.id);
  await vi.advanceTimersByTimeAsync(0);
  movement.begin(t);
  movement.cancel();
  expect(await lines()).toEqual([
    '左鍵拖 拖物件移動：選取中有被鎖住的物件',
    '左鍵拖 拖物件移動：開始',
    '左鍵拖 拖物件移動：另一個拖動還在進行',
    '左鍵拖 拖物件移動：結束：位置沒有改變',
    '左鍵拖 拖物件移動：開始',
    'Ctrl＋左鍵拖 拖的時候按住 Ctrl 暫時不吸附：開始',
    'Ctrl＋左鍵拖 拖的時候按住 Ctrl 暫時不吸附：結束：完成',
    '左鍵拖 拖物件移動：結束：完成',
    '左鍵拖 拖物件移動：開始',
    '左鍵拖 拖物件移動：結束：操作已取消',
  ]);
});
