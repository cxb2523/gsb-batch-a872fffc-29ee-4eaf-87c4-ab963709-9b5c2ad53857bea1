import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, posix, relative, resolve, win32 } from 'node:path';
import { directPath, fail, inside, programRoot } from './paths.js';
import { migrateSettings, migrateStorage, settingsName, workFolders, worksName } from './storage-migration.js';

export type Paths = { agentDir: string; worksDir: string };
export type FolderSelection = Paths & { source: 'env' | 'config' | 'setup'; configPath: string };
export const defaultConfigPath = join(programRoot, 'config.json');
export const portableMarkerName = '.sakkan-portable';

export function portableConfigPath(
  root = programRoot,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const local = join(root, 'config.json');
  if (existsSync(local)) return local;
  if (!existsSync(join(root, portableMarkerName))) return local;
  if (platform === 'win32') {
    const home = env.USERPROFILE?.trim() || env.HOME?.trim() || homedir();
    const base = env.APPDATA?.trim() || win32.join(home, 'AppData', 'Roaming');
    return win32.join(base, 'Sakkan', 'config.json');
  }
  const home = env.HOME?.trim() || homedir();
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'Sakkan', 'config.json');
  const base = env.XDG_CONFIG_HOME?.trim() || posix.join(home, '.config');
  return posix.join(base, 'sakkan', 'config.json');
}

function flag(args: string[], name: string) {
  const i = args.lastIndexOf(name);
  if (i < 0) return;
  if (!args[i + 1] || args[i + 1].startsWith('--')) fail(400, `${name} 需要路徑`);
  return args[i + 1];
}
function ancestorOf(path: string) {
  let ancestor = path;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    const parent = dirname(ancestor);
    if (parent === ancestor) fail(400, '找不到這個資料夾所在的磁碟');
    ancestor = parent;
  }
  return ancestor;
}
function checkWindowsName(path: string) {
  const names = path.slice(parse(path).root.length).split('\\');
  if (
    names.some(
      (name) =>
        /[<>:"|?*\u0000-\u001f]|[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name),
    )
  )
    fail(400, '路徑包含 Windows 不支援的資料夾名稱');
}
export function folderPath(which: 'agent' | 'works', input: string) {
  if (!isAbsolute(input) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2}[^?.])/i.test(input)))
    fail(400, '請輸入完整路徑');
  try {
    const path = resolve(input);
    if (process.platform === 'win32') checkWindowsName(path);
    const ancestor = ancestorOf(path);
    const real = realpathSync.native(ancestor);
    if (!statSync(real).isDirectory()) fail(400, '路徑必須是資料夾');
    const canonical = join(real, relative(ancestor, path));
    if (inside(join(realpathSync.native(programRoot), 'app'), canonical))
      fail(400, '資料夾不能位於 Sakkan 的 app 資料夾內');
    if (ancestor !== path && which === 'agent') fail(400, '找不到這個資料夾');
    accessSync(real, constants.R_OK | (which === 'works' ? constants.W_OK : 0));
    return canonical;
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode) throw e;
    return fail(400, '無法存取這個資料夾，請檢查路徑與權限');
  }
}
export function checkFolder(which: 'agent' | 'works', input: string) {
  try {
    const path = folderPath(which, input);
    return {
      ok: true,
      ...(which === 'works' && {
        has_works: !!lstatSync(path, { throwIfNoEntry: false }) && workFolders(path).length > 0,
      }),
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '無法存取這個資料夾' };
  }
}
export function readSelection(args = process.argv.slice(2), fallback = portableConfigPath()): FolderSelection {
  const env = flag(args, '--env');
  const explicit = flag(args, '--config');
  const configPath = explicit ? resolve(explicit) : fallback;
  if (env) {
    const agentDir = folderPath('agent', resolve(env));
    return { source: 'env', agentDir, worksDir: folderPath('works', directPath(agentDir, worksName)), configPath };
  }
  if (
    'VITEST' in process.env &&
    (!explicit || !relative(defaultConfigPath, configPath) || !relative(portableConfigPath(), configPath))
  )
    fail(400, '測試必須指定 --env 或 --config，不得使用預設 config.json');
  let config: Partial<Paths> | null;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') fail(400, '無法讀取資料夾設定，請檢查設定檔格式與權限');
    config = null;
  }
  const agentDir = typeof config?.agentDir === 'string' ? config.agentDir : '';
  const worksDir = typeof config?.worksDir === 'string' ? config.worksDir : '';
  if (agentDir && worksDir) {
    try {
      return {
        source: 'config',
        agentDir: folderPath('agent', agentDir),
        worksDir: folderPath('works', worksDir),
        configPath,
      };
    } catch {
      /* Let the user repair unavailable paths on the setup screen. */
    }
  }
  return { source: 'setup', agentDir, worksDir, configPath };
}
export function prepareEnvironment(selection: FolderSelection) {
  const { agentDir, worksDir: root } = selection;
  if (selection.source === 'setup') fail(503, '尚未設定資料夾');
  if (selection.source === 'env') migrateStorage(agentDir);
  mkdirSync(root, { recursive: true });
  if (selection.source !== 'env') migrateSettings(root);
  const platform = directPath(root, settingsName);
  mkdirSync(platform, { recursive: true });
  const cache = directPath(platform, 'cache');
  mkdirSync(cache, { recursive: true });
  const thumbs = directPath(cache, 'thumbs');
  mkdirSync(thumbs, { recursive: true });
  return { ...selection, root, platform, thumbs };
}
export function environment(input: string) {
  return prepareEnvironment(readSelection(['--env', input]));
}
