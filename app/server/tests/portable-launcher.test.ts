import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { portableConfigPath, portableMarkerName, readSelection } from '../src/works/environment.js';
import { FolderChange } from '../src/works/folder-change.js';
import { programRoot } from '../src/works/paths.js';

const execFileAsync = promisify(execFile);

async function withTempDir<T>(prefix: string, run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function emptyPathEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  if (process.platform === 'win32') {
    return {
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
      TEMP: tmpdir(),
      TMP: tmpdir(),
      PATH: '',
      ...extra,
    };
  }
  return { PATH: '', HOME: tmpdir(), ...extra };
}

async function runNativeLauncher(dir: string, args: string[], env: NodeJS.ProcessEnv) {
  const [file, spawnArgs] =
    process.platform === 'win32'
      ? [env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe', ['/d', '/c', join(dir, 'sakkan.cmd'), ...args]]
      : ['/bin/sh', [join(dir, 'sakkan'), ...args]];
  try {
    const { stdout, stderr } = await execFileAsync(file, spawnArgs, { env, timeout: 15_000, encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

async function stageLauncherBundle(dir: string, runtimeLayout: 'default' | 'flat-unix' | 'none') {
  const distDir = join(dir, 'app', 'server', 'dist');
  await mkdir(distDir, { recursive: true });
  await writeFile(
    join(distDir, 'index.js'),
    'console.log(JSON.stringify({ launched: true, execPath: process.execPath, node: process.versions.node, args: process.argv.slice(2) }));\n',
    'utf8',
  );

  if (process.platform === 'win32') {
    await copyFile(join(programRoot, 'sakkan.cmd'), join(dir, 'sakkan.cmd'));
    if (runtimeLayout !== 'none') {
      const runtimeDir = join(dir, 'runtime');
      await mkdir(runtimeDir, { recursive: true });
      const bundled = join(runtimeDir, 'node.exe');
      await copyFile(process.execPath, bundled);
      return bundled;
    }
    return null;
  }

  const shPath = join(dir, 'sakkan');
  await copyFile(join(programRoot, 'sakkan'), shPath);
  await chmod(shPath, 0o755);
  if (runtimeLayout === 'none') return null;

  const bundled = runtimeLayout === 'flat-unix' ? join(dir, 'runtime', 'node') : join(dir, 'runtime', 'bin', 'node');
  await mkdir(join(dir, 'runtime', ...(runtimeLayout === 'flat-unix' ? [] : ['bin'])), { recursive: true });
  await copyFile(process.execPath, bundled);
  await chmod(bundled, 0o755);
  return bundled;
}

describe('portable launcher bundled Node.js detection', () => {
  test('preserves strict LF (sakkan) and CRLF (sakkan.cmd) line endings and bundled runtime lookup', async () => {
    const shRaw = await readFile(join(programRoot, 'sakkan'), 'utf8');
    const cmdRaw = await readFile(join(programRoot, 'sakkan.cmd'), 'utf8');
    expect(shRaw).not.toContain('\r');
    expect(shRaw).toContain('$DIR/runtime/bin/node');
    expect(shRaw).toContain('$DIR/runtime/node');
    expect(shRaw).toContain('需要 Node.js 22.13 以上版本');

    expect(cmdRaw).toContain('\r\n');
    expect(/(?<!\r)\n/.test(cmdRaw)).toBe(false);
    expect(/\r(?!\n)/.test(cmdRaw)).toBe(false);
    expect(cmdRaw).toContain('%~dp0runtime\\node.exe');
    expect(cmdRaw).toContain('需要 Node.js 22.13 以上版本');
  });

  test('executes bundled runtime/node(.exe) with empty PATH and forwards CLI arguments', async () => {
    await withTempDir('sakkan-portable-dir (1)-', async (dir) => {
      const bundled = await stageLauncherBundle(dir, 'default');
      expect(bundled).toBeTruthy();

      const res = await runNativeLauncher(dir, ['--env', 'demo-dir'], emptyPathEnv());
      expect(res.code, `stderr=${res.stderr}`).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as {
        launched: boolean;
        execPath: string;
        node: string;
        args: string[];
      };
      expect(parsed.launched).toBe(true);
      expect(parsed.node).toBe(process.versions.node);
      expect(parsed.args).toEqual(['--env', 'demo-dir']);
      expect((await realpath(parsed.execPath)).toLowerCase()).toBe((await realpath(bundled!)).toLowerCase());
    });
  });

  test.skipIf(process.platform === 'win32')(
    'Unix launcher also detects runtime/node flat layout with empty PATH',
    async () => {
      await withTempDir('sakkan-portable-flat-', async (dir) => {
        const bundled = await stageLauncherBundle(dir, 'flat-unix');
        expect(bundled).toBeTruthy();
        const res = await runNativeLauncher(dir, [], emptyPathEnv());
        expect(res.code, `stderr=${res.stderr}`).toBe(0);
        const parsed = JSON.parse(res.stdout.trim()) as { launched: boolean; execPath: string };
        expect(parsed.launched).toBe(true);
        expect(await realpath(parsed.execPath)).toBe(await realpath(bundled!));
      });
    },
  );

  test('still rejects bundled Node < 22.13.0 and reports missing Node when PATH is empty without runtime', async () => {
    await withTempDir('sakkan-portable-guard (2)-', async (dir) => {
      await stageLauncherBundle(dir, 'default');
      const preload = join(dir, 'mock-old-node.cjs');
      await writeFile(
        preload,
        `Object.defineProperty(process.versions, 'node', { value: '22.12.9', configurable: true });\n`,
        'utf8',
      );
      const oldRes = await runNativeLauncher(
        dir,
        [],
        emptyPathEnv({ NODE_OPTIONS: `--require="${preload.replace(/\\/g, '/')}"` }),
      );
      expect(oldRes.code).toBe(1);
      expect(oldRes.stderr).toContain('需要 Node.js 22.13 以上版本');
      expect(oldRes.stderr).toContain('22.12.9');
      expect(oldRes.stdout).not.toContain('"launched":true');
    });

    await withTempDir('sakkan-portable-missing-', async (dir) => {
      await stageLauncherBundle(dir, 'none');
      const res = await runNativeLauncher(dir, [], emptyPathEnv());
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('找不到 Node.js');
      expect(res.stderr).toContain('需要 Node.js 22.13 以上版本');
    });
  });
});

describe('portable OS user config directory fallback', () => {
  test('keeps local config.json for non-portable checkouts and lets local config.json override portable marker', async () => {
    await withTempDir('sakkan-portable-cfg-', async (root) => {
      const localConfig = join(root, 'config.json');

      // 1. Non-portable checkout (no .sakkan-portable) -> always local config.json
      expect(portableConfigPath(root, { APPDATA: 'C:\\Users\\art\\AppData\\Roaming' }, 'win32')).toBe(localConfig);
      expect(portableConfigPath(root, { HOME: '/Users/art' }, 'darwin')).toBe(localConfig);
      expect(portableConfigPath(root, { HOME: '/home/art' }, 'linux')).toBe(localConfig);

      // 2. Portable bundle (.sakkan-portable present, no local config.json) -> OS user config dir
      await writeFile(join(root, portableMarkerName), 'portable\n', 'utf8');

      expect(portableConfigPath(root, { APPDATA: 'C:\\Users\\art\\AppData\\Roaming' }, 'win32')).toBe(
        win32.join('C:\\Users\\art\\AppData\\Roaming', 'Sakkan', 'config.json'),
      );
      expect(portableConfigPath(root, { USERPROFILE: 'C:\\Users\\art' }, 'win32')).toBe(
        win32.join('C:\\Users\\art', 'AppData', 'Roaming', 'Sakkan', 'config.json'),
      );
      expect(portableConfigPath(root, { HOME: '/Users/art' }, 'darwin')).toBe(
        posix.join('/Users/art', 'Library', 'Application Support', 'Sakkan', 'config.json'),
      );
      expect(portableConfigPath(root, { XDG_CONFIG_HOME: '/custom/cfg', HOME: '/home/art' }, 'linux')).toBe(
        posix.join('/custom/cfg', 'sakkan', 'config.json'),
      );
      expect(portableConfigPath(root, { HOME: '/home/art' }, 'linux')).toBe(
        posix.join('/home/art', '.config', 'sakkan', 'config.json'),
      );

      // 3. Explicit local config.json overrides portable marker for USB portability
      await writeFile(localConfig, '{}\n', 'utf8');
      expect(portableConfigPath(root, { APPDATA: 'C:\\Users\\art\\AppData\\Roaming' }, 'win32')).toBe(localConfig);
      expect(portableConfigPath(root, { HOME: '/Users/art' }, 'darwin')).toBe(localConfig);
      expect(portableConfigPath(root, { HOME: '/home/art' }, 'linux')).toBe(localConfig);
    });
  });

  test('FolderChange.config creates missing parent OS config directories recursively', async () => {
    await withTempDir('sakkan-portable-save-', async (dir) => {
      const realDir = await realpath(dir);
      const agentDir = join(realDir, 'agent');
      const worksDir = join(realDir, 'works');
      await mkdir(agentDir, { recursive: true });
      const nestedConfig = join(realDir, 'AppData', 'Roaming', 'Sakkan', 'config.json');

      const tx = new FolderChange();
      await tx.config({ source: 'config', agentDir, worksDir, configPath: nestedConfig });
      await tx.finish();

      const saved = JSON.parse(await readFile(nestedConfig, 'utf8')) as { agentDir: string; worksDir: string };
      expect(saved).toEqual({ agentDir, worksDir });
      expect(readSelection(['--config', nestedConfig])).toMatchObject({
        source: 'config',
        agentDir,
        worksDir,
        configPath: nestedConfig,
      });
    });
  });
});
