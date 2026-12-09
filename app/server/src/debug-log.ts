import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { directPath, localClock } from './works/paths.js';

type Category = '網頁' | 'MCP' | 'agent' | '指令' | '錯誤' | '網頁錯誤' | '網頁操作';
const context = new AsyncLocalStorage<DebugLog>();
const hidden = '[已遮蔽]';
const truncated = '…[已截斷]';
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function openLog(platform: string) {
  const dir = directPath(platform, 'logs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let seconds = Date.now(); ; seconds += 1000) {
    const date = new Date(seconds);
    const day = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
    const clock = localClock(date).replaceAll(':', '');
    try {
      return openSync(directPath(dir, `debug-${day}-${clock}.log`), 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

export class DebugLog {
  private fd: number | undefined;
  private closed = false;
  private protectedValues = new Set<string>();
  constructor(platform?: string) {
    if (platform) this.fd = openLog(platform);
  }
  run<T>(fn: () => T) {
    return context.run(this, fn);
  }
  close() {
    this.closed = true;
    const fd = this.fd;
    this.fd = undefined;
    if (fd !== undefined) closeSync(fd);
  }
  protect(...values: string[]) {
    for (const value of values) {
      if (!value) continue;
      this.protectedValues.add(value);
      this.protectedValues.add(JSON.stringify(value).slice(1, -1));
    }
  }
  private clean(message: string) {
    let text = stripVTControlCharacters(message)
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0080-\u009f]/g, '')
      .replace(
        /\b(?:authorization|proxy-authorization|set-cookie|cookie|browser-secret|launcher-secret|agent[-_ ]?token|SAKKAN_MCP_TOKEN)\b["']?[^\S\r\n]*[:=][^\r\n\u2028\u2029]*/gi,
        hidden,
      )
      .replace(/\bbearer[ \t]+[^\s"',;]+/gi, hidden)
      .replace(/(\blogin(?:\?|%3f)(?:[^\s#]*?)(?:code=|code%3d))[^\s&#"']+/gi, `$1${hidden}`);
    for (const value of this.protectedValues) text = text.replaceAll(value, hidden);
    return text;
  }
  emit(category: Category, message: string, separateLines = false) {
    const fd = this.fd;
    if (this.closed) return;
    const cleaned = this.clean(message);
    const lines = separateLines
      ? cleaned.split(/\r\n|[\r\n\u2028\u2029]/)
      : [cleaned.replace(/[\r\n\u2028\u2029]+/g, ' ↵ ')];
    for (const line of lines) {
      const now = new Date();
      const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      const text = `${clock}.${pad(now.getMilliseconds(), 3)} [${category}] ${line}`;
      const chars = Array.from(text);
      const clipped = chars.length > 500 ? chars.slice(0, 500 - truncated.length).join('') + truncated : text;
      try {
        if (fd !== undefined) writeSync(fd, `${clipped}\n`);
      } catch {
        this.close();
        console.error('無法寫入 Sakkan 除錯紀錄，已停止記錄');
        return;
      }
      console.log(clipped);
    }
  }
}

export function currentDebugLog() {
  return context.getStore();
}
export function debugLog(category: Category, message: string) {
  currentDebugLog()?.emit(category, message);
}
export function debugError(error: unknown, event: string) {
  const log = currentDebugLog();
  if (!log) return;
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  log.emit('錯誤', `${event} ${detail}`, true);
}
