import type { ChildProcess } from 'node:child_process';
import { currentDebugLog } from '../debug-log.js';

export function commandLog(command: string, args: string[], agent?: string) {
  const log = currentDebugLog();
  if (!log) return;
  const argv = [command, ...args].map((arg) => JSON.stringify(arg)).join(' ');
  log.emit('指令', `啟動 ${argv}`);
  if (agent) log.emit('agent', `程序啟動 ${agent} ${argv}`);
  const end = (detail: string) => {
    log.emit('指令', `${command} ${detail}`);
    if (agent) log.emit('agent', `程序結束 ${agent} ${detail}`);
  };
  return {
    exit: (code: number | null, signal: string | null) =>
      end(`結束代碼=${code ?? '無'}${signal ? ` signal=${signal}` : ''}`),
    error: (error: unknown) => end(`錯誤：${error instanceof Error ? error.message : String(error)}`),
  };
}

export function launchLogged<T extends ChildProcess>(command: string, args: string[], launch: () => T, agent?: string) {
  const trace = commandLog(command, args, agent);
  try {
    const child = launch();
    if (trace) {
      child.once('error', trace.error);
      child.once('exit', trace.exit);
    }
    return child;
  } catch (error) {
    trace?.error(error);
    throw error;
  }
}
