import { AsyncLocalStorage } from 'node:async_hooks';
import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { chromium, type LaunchOptions } from 'playwright-core';
import { currentDebugLog, debugLog } from '../debug-log.js';
import { commandLog } from './command-log.js';

// Playwright owns the child. Observe just the children created during this launch,
// without swapping out spawn or opening a debugging socket in the browser.
const childProcesses = channel('child_process');
const capturingChrome = new AsyncLocalStorage<symbol>();
async function launch(options: LaunchOptions) {
  if (!currentDebugLog()) return chromium.launch(options);
  const attempt = Symbol();
  const observe = (event: unknown) => {
    if (capturingChrome.getStore() !== attempt) return;
    const { process: child } = event as { process: ChildProcess };
    child.once('spawn', () => {
      const trace = commandLog(child.spawnfile, child.spawnargs.slice(1));
      if (trace) child.once('exit', trace.exit);
    });
  };
  childProcesses.subscribe(observe);
  try {
    return await capturingChrome.run(attempt, () => chromium.launch(options));
  } finally {
    childProcesses.unsubscribe(observe);
  }
}

export async function launchLocalChrome() {
  const choices: LaunchOptions[] = [{ channel: 'chrome' }, { channel: 'msedge' }];
  const executablePath = process.env.SAKKAN_CHROME;
  if (executablePath) choices.push({ executablePath });
  for (const choice of choices) {
    try {
      return await launch({ ...choice, chromiumSandbox: true, timeout: 10_000 });
    } catch (error) {
      debugLog(
        '指令',
        `截圖瀏覽器 ${choice.channel ?? choice.executablePath} 啟動錯誤：${error instanceof Error ? error.message : String(error)}`,
      );
      // A channel can be absent, or installed but not usable in this environment.
    }
  }
}
