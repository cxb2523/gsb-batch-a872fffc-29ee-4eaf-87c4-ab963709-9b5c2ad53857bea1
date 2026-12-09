import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import type { TerminalRef } from '../agents/adapter.js';

const config = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
function quote(value: string, windows: boolean) {
  if (/[\0\r\n]/.test(value)) throw Error('指令的路徑不能包含換行');
  // PowerShell treats curly quotes as delimiters too. Construct those paths from literal bytes.
  if (windows && /[\u2018\u2019\u201a\u201b]/.test(value))
    return `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value).toString('base64')}')))`;
  return `'${windows ? value.replaceAll("'", "''") : value.replaceAll("'", "'\\''")}'`;
}
export function quoteTerminalArg(value: string, os = process.platform) {
  return quote(value, os === 'win32');
}
export function piSessionFlag(id: string) {
  return /^[\da-f-]{36}$/i.test(id) ? '--session-id' : '--session';
}
export function terminalCommand(
  ref: TerminalRef,
  args: (id: string, file: (name: string) => string, q: (value: string) => string) => string,
  os = process.platform,
) {
  const win = os === 'win32';
  const q = (s: string) => quote(s, win);
  const file = (name: string) => q((win ? win32 : posix).join(ref.directory, name));
  if (!ref.nativeSessionId) throw Error('缺少對話 ID');
  const command = args(q(ref.nativeSessionId), file, q);
  return win ? `Set-Location -LiteralPath ${q(ref.cwd)}; if ($?) { ${command} }` : `cd ${q(ref.cwd)} && ${command}`;
}
export function terminalOption(flag: string, value: string | null | undefined, q: (value: string) => string) {
  return value ? ` ${flag} ${q(value)}` : '';
}
export function hookCommand(argv: string[], os = process.platform) {
  const win = os === 'win32';
  return {
    type: 'command',
    shell: win ? 'powershell' : 'bash',
    command: (win ? '& ' : '') + argv.map((v) => quote(v, win)).join(' '),
  };
}
type SessionEntry = { mtimeMs: number; size: number; pid?: number; sessionId?: string };
const sessionCache = new Map<string, SessionEntry>();
function registryEntry(path: string) {
  const { size, mtimeMs } = statSync(path);
  const cached = sessionCache.get(path);
  if (cached && size === cached.size && mtimeMs === cached.mtimeMs) return cached;
  const entry: SessionEntry = { size, mtimeMs };
  const json = readFileSync(path, 'utf8');
  try {
    const { pid, sessionId } = JSON.parse(json);
    if (typeof sessionId === 'string' && Number.isInteger(pid) && pid > 0) Object.assign(entry, { pid, sessionId });
  } catch {
    /* Retry partial JSON when its size or timestamp changes. */
  }
  sessionCache.set(path, entry);
  return entry;
}
export function claudeOccupied(session: string | null, own: ReadonlySet<number>) {
  if (!session) return false;
  const dir = join(config(), 'sessions');
  let files;
  try {
    files = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      sessionCache.clear();
      return false;
    }
    throw error;
  }
  const paths = new Set(
    files.filter((file) => file.isFile() && file.name.endsWith('.json')).map((file) => join(dir, file.name)),
  );
  for (const key of sessionCache.keys()) if (!paths.has(key)) sessionCache.delete(key);
  for (const path of paths) {
    try {
      const { pid, sessionId } = registryEntry(path);
      if (sessionId !== session || !pid || own.has(pid)) continue;
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EPERM') return true;
      }
    } catch {
      /* A registry entry can disappear or be partially written. */
    }
  }
  return false;
}
// Only read this session's top-level transcript under the configured Claude projects directory.
export function transcriptFile(path: string, session: string) {
  if (!/^[a-f\d-]{36}$/i.test(session)) throw Error('無效的 Claude session');
  const root = realpathSync(join(config(), 'projects'));
  const full = realpathSync(path);
  if (!validTranscriptPath(root, full, session)) throw Error('無效的 transcript 路徑');
  return full;
}
export function validTranscriptPath(
  root: string,
  full: string,
  session: string,
  paths = process.platform === 'win32' ? win32 : posix,
) {
  const { relative, sep, isAbsolute } = paths;
  const rel = relative(root, full);
  const parts = rel.split(sep);
  return (
    !!rel &&
    !isAbsolute(rel) &&
    parts.length === 2 &&
    !['', '.', '..'].includes(parts[0]) &&
    parts[1] === session + '.jsonl'
  );
}
