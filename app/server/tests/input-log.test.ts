import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { API_PORT, HOST, rest } from '@sakkan/shared';
import { createServer } from '../src/http/app.js';
import { environment } from '../src/works/environment.js';

it('prints each input decision to both the debug window and file, separate from browser errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sakkan-input-log-'));
  const env = environment(root);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const { app, loginPath } = await createServer(env, { debug: true, dev: true, adapters: false });
  try {
    const host = `${HOST}:${API_PORT}`;
    const ticket = await app.inject({ url: loginPath, headers: { host } });
    const headers = { host, cookie: ticket.cookies.map(({ name, value }) => `${name}=${value}`).join('; ') };
    const post = (source: string, message: string) =>
      app.inject({ url: rest.postDebugLog.path, method: 'POST', headers, payload: { source, message } });
    const lines = [
      'Ctrl+G 分組：沒有選中兩個以上',
      'Ctrl+G 分組：完成',
      'Delete 刪除：留言框有焦點，這個鍵交給輸入框',
      'Ctrl+K：沒有對應的操作',
      '滾輪 縮放（以游標為中心）：完成（向上） 3 次',
    ];
    expect((await post('input', lines.join('\n'))).statusCode).toBe(200);
    expect((await post('notice', '提示膠囊')).statusCode).toBe(200);
    const logs = join(env.platform, 'logs');
    const file = readFileSync(join(logs, readdirSync(logs)[0]), 'utf8')
      .trimEnd()
      .split('\n');
    const window = output.mock.calls.map(([line]) => line);
    const decisions = file.filter((line) => line.includes('[網頁操作]'));
    console.info('input-log fixture: persisted lines verified against console:\n' + decisions.join('\n'));
    expect(decisions.map((line) => line.split('[網頁操作] ')[1])).toEqual(lines);
    expect(window.filter((line) => line.includes('[網頁操作]'))).toEqual(decisions);
    expect(file.some((line) => line.endsWith('[網頁錯誤] notice 提示膠囊'))).toBe(true);
  } finally {
    await app.close();
    output.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
