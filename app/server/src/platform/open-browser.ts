import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { launchLogged } from './command-log.js';

type Launch = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

export async function openBrowser(url: string, platform = process.platform, launch: Launch = spawn) {
  const windows = platform === 'win32';
  const command = windows ? 'cmd' : platform === 'darwin' ? 'open' : platform === 'linux' ? 'xdg-open' : undefined;
  if (!command) throw new Error('這個平台不支援開啟預設瀏覽器');
  if (!/^https?:\/\//.test(url) || /["\r\n\0]/.test(url)) throw new Error('登入網址格式不正確');

  // Pass the URL through one quoted expansion to keep & and literal percent escapes intact in cmd.
  const args = windows ? ['/d', '/v:off', '/c', 'start', '""', '"%SAKKAN_BROWSER_URL%"'] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = launchLogged(command, windows ? args : ['[登入網址已遮蔽]'], () =>
      launch(command, args, {
        stdio: 'ignore',
        windowsHide: true,
        detached: platform === 'linux',
        ...(windows && { windowsVerbatimArguments: true, env: { ...process.env, SAKKAN_BROWSER_URL: url } }),
      }),
    );
    // xdg-open may run the browser in the foreground. Give it a chance to report failure without waiting for the browser to close.
    const grace =
      platform === 'linux'
        ? setTimeout(() => {
            child.unref();
            resolve();
          }, 1_000)
        : undefined;
    child.once('error', (error) => {
      clearTimeout(grace);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(grace);
      if (code === 0) resolve();
      else reject(new Error(`${command} 無法開啟瀏覽器`));
    });
  });
}
