import { afterEach, expect, test, vi } from 'vitest';
import { bindDebugReports, reportFailure, setDebugReports } from '../src/debugReport';
import { loadSettings } from '../src/api/agentView';
import { run, showCommand, toast } from '../src/api/workspace';
import { api } from '../src/api/client';

vi.mock('../src/api/client', async (load) => ({ ...(await load<typeof import('../src/api/client')>()), api: vi.fn() }));
const request = vi.mocked(api);
function errorEvent(message: string) {
  return Object.assign(new Event('error'), { message, error: new Error(message) });
}
function rejection(reason: unknown) {
  return Object.assign(new Event('unhandledrejection'), { reason });
}
afterEach(() => {
  setDebugReports(false);
  request.mockReset();
  vi.useRealTimers();
});

test('reports nothing until the existing settings request signals debug, then forwards browser failures', async () => {
  const target = new EventTarget();
  const unbind = bindDebugReports(target);
  try {
    target.dispatchEvent(errorEvent('未開啟'));
    reportFailure('未開啟');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ debug: true, new_mark: 'click' }).mockResolvedValue({ ok: true });
    await loadSettings();
    target.dispatchEvent(errorEvent('網頁出錯'));
    target.dispatchEvent(rejection('未處理的拒絕'));
    reportFailure('提示膠囊');
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      'getSettings',
      'postDebugLog',
      'postDebugLog',
      'postDebugLog',
    ]);
    expect(request).toHaveBeenCalledWith(
      'postDebugLog',
      { body: { source: 'error', message: expect.stringContaining('網頁出錯') } },
      true,
    );
    expect(request).toHaveBeenCalledWith(
      'postDebugLog',
      { body: { source: 'unhandledrejection', message: '未處理的拒絕' } },
      true,
    );
    expect(request).toHaveBeenCalledWith('postDebugLog', { body: { source: 'notice', message: '提示膠囊' } }, true);
  } finally {
    unbind();
  }
  target.dispatchEvent(errorEvent('已移除'));
  expect(request).toHaveBeenCalledTimes(4);
});

test('logs failure capsules, not success or terminal commands, and ignores report transport errors', async () => {
  vi.useFakeTimers();
  setDebugReports(true);
  request.mockRejectedValue(new Error('report offline'));
  toast('已複製');
  showCommand('terminal command');
  run(async () => {
    throw new Error('動作失敗');
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'postDebugLog',
    { body: { source: 'notice', message: '動作失敗' } },
    true,
  );
  vi.runAllTimers();
});
