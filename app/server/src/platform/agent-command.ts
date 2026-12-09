import { accessSync, closeSync, constants, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { AgentFailure } from '../agents/adapter.js';

type Command = { command: string; args: string[] };

const MAX_SHIM_BYTES = 16 * 1024;
const MAX_SHIM_DEPTH = 3;
const SAFE_NODE_FLAG = /^--(?:no-[a-z0-9-]+|max-old-space-size=\d+|disable-warning=[a-z0-9-]+)$/i;

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function dirEntriesByLower(dir: string) {
  const byLower = new Map<string, string[]>();
  try {
    for (const entry of readdirSync(dir)) {
      const lower = entry.toLowerCase();
      const list = byLower.get(lower);
      if (list) list.push(entry);
      else byLower.set(lower, [entry]);
    }
  } catch {
    /* Directory missing or unreadable. */
  }
  return byLower;
}

function* dirExecutableMatches(
  dir: string,
  name: string,
  suffixes: readonly string[],
  windows: boolean,
): Generator<{ path: string; suffix: string }> {
  let byLower: Map<string, string[]> | undefined;
  for (const suffix of suffixes) {
    const filename = name + suffix;
    const direct = join(dir, filename);
    if (executable(direct)) {
      yield { path: direct, suffix };
      continue;
    }
    if (!windows || process.platform === 'win32') continue;
    byLower ??= dirEntriesByLower(dir);
    for (const entry of byLower.get(filename.toLowerCase()) ?? []) {
      const candidate = join(dir, entry);
      if (candidate !== direct && executable(candidate)) {
        yield { path: candidate, suffix };
      }
    }
  }
}

function hasExecutableMatch(dir: string, name: string, suffixes: readonly string[], windows: boolean) {
  return !dirExecutableMatches(dir, name, suffixes, windows).next().done;
}

function resolveWindowsExecutableFile(target: string) {
  if (executable(target)) return target;
  if (process.platform === 'win32') return undefined;
  const dir = dirname(target);
  const lower = basename(target).toLowerCase();
  for (const entry of dirEntriesByLower(dir).get(lower) ?? []) {
    const candidate = join(dir, entry);
    if (candidate !== target && executable(candidate)) return candidate;
  }
  return undefined;
}

function windowsPathExts(env: NodeJS.ProcessEnv) {
  const seen = new Set<string>();
  const exts: string[] = [];
  for (const raw of (env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.PS1').split(';')) {
    const ext = raw.trim();
    if (!/^\.\w+$/.test(ext)) continue;
    const key = ext.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    exts.push(ext);
  }
  return exts;
}

function splitSearchPath(searchPath: string, windows: boolean) {
  const pathDelimiter =
    windows || (process.platform === 'win32' && (searchPath.includes(';') || /^"?[A-Za-z]:[\\/]/.test(searchPath)))
      ? ';'
      : ':';
  return searchPath.split(pathDelimiter).map((entry) => entry.replace(/^"(.*)"$/, '$1'));
}

function resolveHome(env: NodeJS.ProcessEnv, windows: boolean): string {
  const fromEnv = windows
    ? (env.USERPROFILE ?? (env.HOMEDRIVE && env.HOMEPATH ? env.HOMEDRIVE + env.HOMEPATH : env.HOME))
    : env.HOME;
  if (fromEnv !== undefined) return fromEnv;
  return env === process.env ? homedir() : '';
}

// Generic PATH-only check (e.g. zenity/kdialog). Never inspect a shim's contents or execute it.
export function commandOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const windows = platform === 'win32';
  const suffixes = windows ? windowsPathExts(env) : [''];
  return splitSearchPath(env.PATH ?? '', windows).some(
    (dir) => !!dir && hasExecutableMatch(dir, name, suffixes, windows),
  );
}

export function agentSearchDirs(
  name: string,
  searchPath = process.env.PATH ?? '',
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const windows = platform === 'win32';
  const home = resolveHome(env, windows);
  const dirs = [
    ...splitSearchPath(searchPath, windows).filter(isAbsolute),
    ...(home && isAbsolute(home) ? [join(home, '.local', 'bin')] : []),
    ...(windows && name === 'agy' && env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA)
      ? [join(env.LOCALAPPDATA, 'agy', 'bin')]
      : []),
  ];
  return [...new Set(dirs)];
}

// Menu discovery checks the same search directories as agentCommand without inspecting or executing shims.
export function agentInstalled(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) {
  const windows = platform === 'win32';
  const suffixes = windows ? windowsPathExts(env) : [''];
  return agentSearchDirs(name, env.PATH ?? '', env, platform).some((dir) =>
    hasExecutableMatch(dir, name, suffixes, windows),
  );
}

function isNodeScript(path: string) {
  if (/\.[cm]?js$/i.test(extname(path))) return true;
  if (extname(path) !== '') return false;
  try {
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(128);
      const read = readSync(fd, buf, 0, buf.length, 0);
      const firstLine = buf.subarray(0, read).toString('utf8').split(/\r?\n/, 1)[0];
      return /^#!.*\bnode\b/.test(firstLine);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

function isRunnableWindowsTarget(path: string) {
  if (!executable(path)) return false;
  const ext = extname(path).toLowerCase();
  return ext === '.exe' || isNodeScript(path);
}

// Resolve package manager shims directly instead of feeding arguments through cmd.exe.
const npmPackages = new Map([
  ['claude', '@anthropic-ai/claude-code'],
  ['pi', '@earendil-works/pi-coding-agent'],
  ['codex', '@openai/codex'],
]);

function numericSubdirs(parent: string) {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => Number(b) - Number(a));
  } catch {
    return [];
  }
}

function npmPackageRoots(dir: string, pkg: string) {
  const roots = [join(dir, 'node_modules', pkg)];
  const base = basename(dir).toLowerCase();
  const parent = dirname(dir);
  if (base === '.bin') roots.push(join(parent, pkg));
  for (const ver of numericSubdirs(join(dir, 'global'))) {
    roots.push(join(dir, 'global', ver, 'node_modules', pkg));
  }
  if (base === 'pnpm') {
    for (const ver of numericSubdirs(join(parent, 'pnpm-global'))) {
      roots.push(join(parent, 'pnpm-global', ver, 'node_modules', pkg));
    }
  }
  if (base === 'bin') {
    roots.push(join(parent, 'Data', 'global', 'node_modules', pkg));
    roots.push(join(parent, 'tools', 'image', 'packages', pkg, 'node_modules', pkg));
  }
  return roots;
}

function npmBin(shim: string, name: string, pkg: string) {
  for (const root of npmPackageRoots(dirname(shim), pkg)) {
    try {
      const { bin } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      const rel = typeof bin === 'string' ? bin : bin?.[name];
      if (typeof rel !== 'string' || !rel) continue;
      const entry = resolveWindowsExecutableFile(resolve(root, rel));
      if (entry && isRunnableWindowsTarget(entry)) return entry;
    } catch {
      /* Non-npm shims are not executed. */
    }
  }
}

function lastCommandSegment(line: string) {
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '&') start = i + 1;
  }
  return line.slice(start).trim();
}

function tokenizeCmd(segment: string): string[] | undefined {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  let hasToken = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasToken = true;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (inQuotes) return undefined;
  if (hasToken) tokens.push(current);
  return tokens;
}

function expandShimPath(raw: string, dir: string): string | undefined {
  if (!raw || /[\0\r\n"]/.test(raw)) return undefined;
  const dirPrefix = dir.endsWith('\\') || dir.endsWith('/') ? dir : dir + sep;
  let expanded = raw.replace(/%(?:~dp0|dp0%)[\\/]?/gi, dirPrefix);
  if (expanded.includes('%')) return undefined;
  if (sep !== '\\') expanded = expanded.replace(/\\/g, sep);
  if (!isAbsolute(expanded)) return undefined;
  return resolve(dir, expanded);
}

function isNodeRunner(token: string, dir: string) {
  if (/^(?:node(?:\.exe)?|%_prog%)$/i.test(token)) return true;
  const expanded = expandShimPath(token, dir);
  return !!expanded && /^node(?:\.exe)?$/i.test(basename(expanded));
}

function parseCmdLine(rawLine: string, dir: string): { kind: 'direct' | 'node'; target: string } | undefined {
  const trimmed = rawLine.trim();
  if (!trimmed || /^(?:@?rem(?:\s|$)|::)/i.test(trimmed)) return undefined;
  if (!/\s+%\*$/.test(trimmed)) return undefined;
  const withoutArgs = trimmed.replace(/\s+%\*$/, '');
  const seg = lastCommandSegment(withoutArgs)
    .replace(/^@+/, '')
    .replace(/^call\s+/i, '')
    .trim();
  const tokens = tokenizeCmd(seg);
  if (!tokens || tokens.length === 0) return undefined;
  if (tokens.length === 1) {
    const target = expandShimPath(tokens[0], dir);
    return target ? { kind: 'direct', target } : undefined;
  }
  if (!isNodeRunner(tokens[0], dir)) return undefined;
  for (let i = 1; i < tokens.length - 1; i++) {
    if (!SAFE_NODE_FLAG.test(tokens[i])) return undefined;
  }
  const target = expandShimPath(tokens[tokens.length - 1], dir);
  return target ? { kind: 'node', target } : undefined;
}

function resolveWindowsCmdShim(
  shim: string,
  name: string,
  pkg: string | undefined,
  depth = 0,
  visited = new Set<string>(),
): string | undefined {
  const key = shim.toLowerCase();
  if (depth >= MAX_SHIM_DEPTH || visited.has(key)) return undefined;
  visited.add(key);

  if (pkg) {
    const fromPkg = npmBin(shim, name, pkg);
    if (fromPkg) return fromPkg;
  }

  let content: string;
  try {
    const info = statSync(shim);
    if (!info.isFile() || info.size > MAX_SHIM_BYTES) return undefined;
    content = readFileSync(shim, 'utf8');
  } catch {
    return undefined;
  }

  const dir = dirname(shim);
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseCmdLine(line, dir);
    if (!parsed) continue;
    const ext = extname(parsed.target).toLowerCase();
    if (parsed.kind === 'node') {
      const target = resolveWindowsExecutableFile(parsed.target);
      if (target && isNodeScript(target)) return target;
    } else if (ext === '.exe') {
      const target = resolveWindowsExecutableFile(parsed.target);
      if (target) return target;
    } else if (ext === '.cmd') {
      const target = resolveWindowsExecutableFile(parsed.target);
      if (target) {
        const chained = resolveWindowsCmdShim(target, name, pkg, depth + 1, visited);
        if (chained) return chained;
      }
    }
  }
  return undefined;
}

export function agentCommand(
  name: string,
  searchPath = process.env.PATH ?? '',
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Command {
  const windows = platform === 'win32';
  const dirs = agentSearchDirs(name, searchPath, env, platform);
  const pkg = npmPackages.get(name);
  for (const dir of dirs)
    for (const { path, suffix } of dirExecutableMatches(dir, name, windows ? ['.exe', '.cmd'] : [''], windows)) {
      const entry = suffix === '.cmd' ? resolveWindowsCmdShim(path, name, pkg) : path;
      if (!entry) continue;
      return /\.[cm]?js$/i.test(extname(entry)) || (windows && isNodeScript(entry))
        ? { command: process.execPath, args: [entry] }
        : { command: entry, args: [] };
    }
  throw new AgentFailure(`找不到 ${name} 指令，請確認已安裝並加入 PATH`);
}
