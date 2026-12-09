import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, test, vi } from 'vitest';
import { installedAgentDiscovery } from '../src/agents/installed.js';
import { agentCommand, agentInstalled, agentSearchDirs, commandOnPath } from '../src/platform/agent-command.js';
import { programRoot } from '../src/works/paths.js';
import { test as serverTest } from './fixture.js';

const execFileAsync = promisify(execFile);

async function withTempDir<T>(run: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'sakkan-ergonomics-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeExecutable(path: string, content = '') {
  await writeFile(path, content, 'utf8');
  await chmod(path, 0o755);
}

describe('launcher Node.js >= 22.13.0 version guard', () => {
  test('sakkan (LF) and sakkan.cmd (CRLF) declare the 22.13 requirement with proper line endings', async () => {
    const shRaw = await readFile(join(programRoot, 'sakkan'), 'utf8');
    const cmdRaw = await readFile(join(programRoot, 'sakkan.cmd'), 'utf8');
    expect(shRaw).not.toContain('\r');
    expect(cmdRaw).toContain('\r\n');
    expect(/[^\r]\n/.test(cmdRaw)).toBe(false);
    expect(shRaw).toContain('需要 Node.js 22.13 以上版本');
    expect(cmdRaw).toContain('需要 Node.js 22.13 以上版本');
  });

  test('rejects Node 20.19 / 22.0 / 22.12 and allows 22.13 / 23.0 in native launcher', async () => {
    await withTempDir(async (dir) => {
      const distDir = join(dir, 'app', 'server', 'dist');
      await mkdir(distDir, { recursive: true });
      await writeFile(
        join(distDir, 'index.js'),
        'console.log(JSON.stringify({ launched: true, node: process.versions.node }));\n',
        'utf8',
      );
      const runWithVersion = async (version: string) => {
        const preload = join(dir, `mock-node-${version}.cjs`);
        await writeFile(
          preload,
          `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(version)}, configurable: true });\n`,
          'utf8',
        );
        const env = {
          ...process.env,
          NODE_OPTIONS: `--require="${preload.replace(/\\/g, '/')}"`,
        };
        const [file, args] =
          process.platform === 'win32'
            ? ['cmd.exe', ['/c', join(dir, 'sakkan.cmd')]]
            : ['/bin/sh', [join(dir, 'sakkan')]];
        try {
          const { stdout, stderr } = await execFileAsync(file, args, { env, timeout: 10_000, encoding: 'utf8' });
          return { version, code: 0, stdout, stderr };
        } catch (error) {
          const err = error as { code?: number; stdout?: string; stderr?: string };
          return { version, code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
        }
      };

      if (process.platform === 'win32') {
        await copyFile(join(programRoot, 'sakkan.cmd'), join(dir, 'sakkan.cmd'));
      } else {
        const shCopy = join(dir, 'sakkan');
        await copyFile(join(programRoot, 'sakkan'), shCopy);
        await chmod(shCopy, 0o755);
      }

      const oldResults = await Promise.all(['20.19.0', '22.0.0', '22.12.0', '22.12.9'].map(runWithVersion));
      for (const res of oldResults) {
        expect(res.code, `expected ${res.version} to fail`).toBe(1);
        expect(res.stderr).toContain('需要 Node.js 22.13 以上版本');
        expect(res.stderr).toContain(res.version);
        expect(res.stdout).not.toContain('"launched":true');
      }

      const okResults = await Promise.all(['22.13.0', '22.14.0', '23.0.0'].map(runWithVersion));
      for (const res of okResults) {
        expect(res.code, `expected ${res.version} to pass, stderr=${res.stderr}`).toBe(0);
        expect(JSON.parse(res.stdout.trim())).toEqual({ launched: true, node: res.version });
      }
    });
  });
});

describe('unified Agent CLI detection and fallback paths', () => {
  test('detects and resolves native claude installed in ~/.local/bin when GUI PATH is minimal', async () => {
    await withTempDir(async (dir) => {
      const emptyPath = join(dir, 'empty-bin');
      const fakeHome = join(dir, 'home');
      const localBin = join(fakeHome, '.local', 'bin');
      await mkdir(emptyPath, { recursive: true });
      await mkdir(localBin, { recursive: true });

      const claudePosix = join(localBin, 'claude');
      await writeExecutable(claudePosix, '#!/bin/sh\n');
      const posixEnv: NodeJS.ProcessEnv = { PATH: emptyPath, HOME: fakeHome };
      expect(agentSearchDirs('claude', emptyPath, posixEnv, 'darwin')).toContain(localBin);
      expect(agentInstalled('claude', posixEnv, 'darwin')).toBe(true);
      expect(agentInstalled('claude', posixEnv, 'linux')).toBe(true);
      expect(agentCommand('claude', emptyPath, posixEnv, 'darwin')).toEqual({ command: claudePosix, args: [] });

      const claudeWin = join(localBin, 'claude.exe');
      await writeExecutable(claudeWin, '');
      const winEnv: NodeJS.ProcessEnv = { PATH: emptyPath, USERPROFILE: fakeHome, LOCALAPPDATA: join(dir, 'local') };
      expect(agentInstalled('claude', winEnv, 'win32')).toBe(true);
      expect(agentCommand('claude', emptyPath, winEnv, 'win32')).toEqual({ command: claudeWin, args: [] });
    });
  });

  test('detects and resolves Windows agy in %LOCALAPPDATA%\\agy\\bin when not on PATH', async () => {
    await withTempDir(async (dir) => {
      const emptyPath = join(dir, 'empty-bin');
      const fakeHome = join(dir, 'home');
      const localAppData = join(dir, 'LocalAppData');
      const agyBin = join(localAppData, 'agy', 'bin');
      await mkdir(emptyPath, { recursive: true });
      await mkdir(fakeHome, { recursive: true });
      await mkdir(agyBin, { recursive: true });

      const agyExe = join(agyBin, 'agy.exe');
      await writeExecutable(agyExe, '');
      const env: NodeJS.ProcessEnv = { PATH: emptyPath, USERPROFILE: fakeHome, LOCALAPPDATA: localAppData };
      expect(agentSearchDirs('agy', emptyPath, env, 'win32')).toContain(agyBin);
      expect(agentInstalled('agy', env, 'win32')).toBe(true);
      expect(agentCommand('agy', emptyPath, env, 'win32')).toEqual({ command: agyExe, args: [] });
      // Non-agy agents do not search %LOCALAPPDATA%\agy\bin.
      expect(agentSearchDirs('claude', emptyPath, env, 'win32')).not.toContain(agyBin);
    });
  });

  test('matches Windows PATHEXT case-insensitively and splits semicolon-separated win32 PATH on any host', async () => {
    await withTempDir(async (dir) => {
      const lowerBin = join(dir, 'lower-bin');
      const upperBin = join(dir, 'upper-bin');
      const emptyBin = join(dir, 'empty-bin');
      const fakeHome = join(dir, 'home');
      await mkdir(lowerBin, { recursive: true });
      await mkdir(upperBin, { recursive: true });
      await mkdir(emptyBin, { recursive: true });
      await mkdir(fakeHome, { recursive: true });

      const claudeLower = join(lowerBin, 'claude.exe');
      const codexLowerJs = join(lowerBin, 'codex-entry.js');
      const codexLowerCmd = join(lowerBin, 'codex.cmd');
      await writeExecutable(claudeLower, '');
      await writeExecutable(codexLowerJs, 'console.log("lower");\n');
      await writeExecutable(codexLowerCmd, `@echo off\r\nnode "${codexLowerJs}" %*\r\n`);
      await writeExecutable(join(lowerBin, 'agy.bat'), '@echo off\r\n');

      const claudeUpper = join(upperBin, 'claude.EXE');
      const codexUpperJs = join(upperBin, 'codex-upper.js');
      const codexUpperCmd = join(upperBin, 'codex.CMD');
      const piMixedCmd = join(upperBin, 'pi.CmD');
      await writeExecutable(claudeUpper, '');
      await writeExecutable(codexUpperJs, 'console.log("upper");\n');
      await writeExecutable(codexUpperCmd, `@echo off\r\nnode "${codexUpperJs}" %*\r\n`);
      await writeExecutable(piMixedCmd, '@echo off\r\n');

      // Uppercase PATHEXT matches lowercase .exe/.cmd files (and excludes unlisted .bat).
      const lowerEnv: NodeJS.ProcessEnv = {
        PATH: `${emptyBin};${lowerBin}`,
        PATHEXT: '.EXE;.CMD',
        USERPROFILE: fakeHome,
        LOCALAPPDATA: dir,
      };
      expect(agentSearchDirs('claude', lowerEnv.PATH, lowerEnv, 'win32')).toEqual([
        emptyBin,
        lowerBin,
        join(fakeHome, '.local', 'bin'),
      ]);
      expect(agentInstalled('claude', lowerEnv, 'win32')).toBe(true);
      expect(agentInstalled('codex', lowerEnv, 'win32')).toBe(true);
      expect(agentInstalled('agy', lowerEnv, 'win32')).toBe(false);
      expect(commandOnPath('claude', lowerEnv, 'win32')).toBe(true);
      expect(agentCommand('claude', lowerEnv.PATH, lowerEnv, 'win32')).toEqual({ command: claudeLower, args: [] });
      expect(agentCommand('codex', lowerEnv.PATH, lowerEnv, 'win32')).toEqual({
        command: process.execPath,
        args: [codexLowerJs],
      });

      // Uppercase and mixed-case PATHEXT both match uppercase .EXE/.CMD and mixed-case .CmD files.
      for (const pathext of ['.EXE;.CMD', '.exe;.Cmd']) {
        const upperEnv: NodeJS.ProcessEnv = {
          PATH: `${emptyBin};${upperBin}`,
          PATHEXT: pathext,
          USERPROFILE: fakeHome,
          LOCALAPPDATA: dir,
        };
        expect(agentInstalled('claude', upperEnv, 'win32')).toBe(true);
        expect(agentInstalled('codex', upperEnv, 'win32')).toBe(true);
        expect(agentInstalled('pi', upperEnv, 'win32')).toBe(true);
        expect(commandOnPath('codex', upperEnv, 'win32')).toBe(true);
      }

      const upperEnv: NodeJS.ProcessEnv = {
        PATH: `${emptyBin};${upperBin}`,
        PATHEXT: '.EXE;.CMD',
        USERPROFILE: fakeHome,
        LOCALAPPDATA: dir,
      };
      const upperClaudeCmd = agentCommand('claude', upperEnv.PATH, upperEnv, 'win32');
      expect(upperClaudeCmd.command.toLowerCase()).toBe(claudeUpper.toLowerCase());
      expect(upperClaudeCmd.args).toEqual([]);
      expect(agentCommand('codex', upperEnv.PATH, upperEnv, 'win32')).toEqual({
        command: process.execPath,
        args: [codexUpperJs],
      });
    });
  });

  test('installedAgentDiscovery includes ~/.local/bin (and Windows %LOCALAPPDATA%\\agy\\bin)', async () => {
    await withTempDir(async (dir) => {
      const emptyPath = join(dir, 'empty-bin');
      const fakeHome = join(dir, 'home');
      const localBin = join(fakeHome, '.local', 'bin');
      const localAppData = join(dir, 'local');
      const agyBin = join(localAppData, 'agy', 'bin');
      await mkdir(emptyPath, { recursive: true });
      await mkdir(localBin, { recursive: true });
      await mkdir(agyBin, { recursive: true });

      const claudeFile = join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude');
      await writeExecutable(claudeFile, '');
      if (process.platform === 'win32') {
        await writeExecutable(join(agyBin, 'agy.exe'), '');
      }

      const discover = installedAgentDiscovery({
        PATH: emptyPath,
        PATHEXT: '.EXE;.CMD;.BAT',
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        LOCALAPPDATA: localAppData,
      });
      const expected = process.platform === 'win32' ? ['claude-code', 'agy'] : ['claude-code'];
      expect(discover()).toEqual(expected);
    });
  });

  serverTest('GET /api/agents/installed exposes fallback-installed claude even with empty PATH', async ({ f }) => {
    const emptyPath = join(f.dir, 'empty-path');
    const fakeHome = join(f.dir, 'user-home');
    const localBin = join(fakeHome, '.local', 'bin');
    const fakeLocal = join(f.dir, 'local-app');
    await mkdir(emptyPath, { recursive: true });
    await mkdir(localBin, { recursive: true });
    await mkdir(fakeLocal, { recursive: true });
    await writeExecutable(join(localBin, process.platform === 'win32' ? 'claude.exe' : 'claude'), '');

    vi.stubEnv('PATH', emptyPath);
    vi.stubEnv('HOME', fakeHome);
    vi.stubEnv('USERPROFILE', fakeHome);
    vi.stubEnv('LOCALAPPDATA', fakeLocal);
    try {
      expect(await f.success('installedAgents')).toEqual(['claude-code']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('Windows global CLI shim resolution (pnpm, Volta, Scoop, agy.cmd)', () => {
  test('resolves pnpm add -g global shims (layout v5/v6, JS entry, .exe entry, and extensionless node script)', async () => {
    await withTempDir(async (dir) => {
      const pnpmHome = join(dir, 'pnpm');
      await mkdir(pnpmHome, { recursive: true });
      const env: NodeJS.ProcessEnv = { PATH: pnpmHome, USERPROFILE: dir, LOCALAPPDATA: dir };

      // 1. pnpm global/5 JS CLI (@openai/codex)
      const codexPkg = join(pnpmHome, 'global', '5', 'node_modules', '@openai', 'codex');
      await mkdir(join(codexPkg, 'bin'), { recursive: true });
      const codexJs = join(codexPkg, 'bin', 'codex.js');
      await writeExecutable(codexJs, '#!/usr/bin/env node\nconsole.log("ok");\n');
      await writeFile(join(codexPkg, 'package.json'), JSON.stringify({ bin: { codex: 'bin/codex.js' } }));
      await writeExecutable(
        join(pnpmHome, 'codex.cmd'),
        `@SETLOCAL\r\nnode "%~dp0\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      );
      expect(agentInstalled('codex', env, 'win32')).toBe(true);
      expect(agentCommand('codex', pnpmHome, env, 'win32')).toEqual({ command: process.execPath, args: [codexJs] });

      // 2. pnpm global/5 native binary (@anthropic-ai/claude-code)
      const claudePkg = join(pnpmHome, 'global', '5', 'node_modules', '@anthropic-ai', 'claude-code');
      await mkdir(join(claudePkg, 'bin'), { recursive: true });
      const claudeExe = join(claudePkg, 'bin', 'claude.exe');
      await writeExecutable(claudeExe, '');
      await writeFile(join(claudePkg, 'package.json'), JSON.stringify({ bin: { claude: 'bin/claude.exe' } }));
      await writeExecutable(join(pnpmHome, 'claude.cmd'), '@SETLOCAL\r\n');
      expect(agentCommand('claude', pnpmHome, env, 'win32')).toEqual({ command: claudeExe, args: [] });

      // 3. pnpm future global/6 layout with extensionless Node shebang bin (@earendil-works/pi-coding-agent)
      const piPkg = join(pnpmHome, 'global', '6', 'node_modules', '@earendil-works', 'pi-coding-agent');
      await mkdir(join(piPkg, 'bin'), { recursive: true });
      const piEntry = join(piPkg, 'bin', 'pi');
      await writeExecutable(piEntry, '#!/usr/bin/env node\nconsole.log("pi");\n');
      await writeFile(join(piPkg, 'package.json'), JSON.stringify({ bin: { pi: 'bin/pi' } }));
      await writeExecutable(join(pnpmHome, 'pi.cmd'), '@SETLOCAL\r\n');
      expect(agentCommand('pi', pnpmHome, env, 'win32')).toEqual({ command: process.execPath, args: [piEntry] });
    });
  });

  test('resolves pnpm global shim pointing to a custom --global-dir outside PNPM_HOME', async () => {
    await withTempDir(async (dir) => {
      const pnpmBin = join(dir, 'pnpm-bin');
      const customPkg = join(dir, 'custom global & dir', '5', 'node_modules', '@openai', 'codex', 'bin');
      await mkdir(pnpmBin, { recursive: true });
      await mkdir(customPkg, { recursive: true });
      const codexMjs = join(customPkg, 'codex.mjs');
      await writeExecutable(codexMjs, 'console.log("custom");\n');
      await writeExecutable(
        join(pnpmBin, 'codex.cmd'),
        [
          '@SETLOCAL',
          `@IF EXIST "%~dp0\\node.exe" (`,
          `  "%~dp0\\node.exe"  "${codexMjs}" %*`,
          `) ELSE (`,
          `  @SET PATHEXT=%PATHEXT:;.JS;=;%`,
          `  node  "${codexMjs}" %*`,
          `)`,
        ].join('\r\n'),
      );
      const env: NodeJS.ProcessEnv = { PATH: pnpmBin, USERPROFILE: dir, LOCALAPPDATA: dir };
      expect(agentCommand('codex', pnpmBin, env, 'win32')).toEqual({ command: process.execPath, args: [codexMjs] });
    });
  });

  test('resolves Volta and Scoop shims (direct .exe, package layout, and chained .cmd)', async () => {
    await withTempDir(async (dir) => {
      // Volta .cmd + tools/image/packages layout
      const voltaBin = join(dir, 'Volta', 'bin');
      const voltaPkg = join(
        dir,
        'Volta',
        'tools',
        'image',
        'packages',
        '@earendil-works',
        'pi-coding-agent',
        'node_modules',
        '@earendil-works',
        'pi-coding-agent',
      );
      await mkdir(voltaBin, { recursive: true });
      await mkdir(voltaPkg, { recursive: true });
      const piJs = join(voltaPkg, 'cli.js');
      await writeExecutable(piJs, 'console.log("volta");\n');
      await writeFile(join(voltaPkg, 'package.json'), JSON.stringify({ bin: 'cli.js' }));
      await writeExecutable(join(voltaBin, 'pi.cmd'), '@echo off\r\n');
      const voltaEnv: NodeJS.ProcessEnv = { PATH: voltaBin, USERPROFILE: dir, LOCALAPPDATA: dir };
      expect(agentCommand('pi', voltaBin, voltaEnv, 'win32')).toEqual({ command: process.execPath, args: [piJs] });

      // Scoop .cmd direct .exe and chained .cmd shim
      const scoopShims = join(dir, 'scoop', 'shims');
      const scoopClaudeDir = join(dir, 'scoop', 'apps', 'claude & tools', 'current');
      const scoopCodexDir = join(dir, 'scoop', 'apps', 'codex', 'current');
      await mkdir(scoopShims, { recursive: true });
      await mkdir(scoopClaudeDir, { recursive: true });
      await mkdir(scoopCodexDir, { recursive: true });

      const scoopClaudeExe = join(scoopClaudeDir, 'claude.exe');
      await writeExecutable(scoopClaudeExe, '');
      await writeExecutable(join(scoopShims, 'claude.cmd'), `@"${scoopClaudeExe}" %*\r\n`);

      const scoopCodexJs = join(scoopCodexDir, 'codex.cjs');
      await writeExecutable(scoopCodexJs, 'console.log("scoop");\n');
      const innerCmd = join(scoopCodexDir, 'codex.cmd');
      await writeExecutable(innerCmd, `@echo off\r\nnode "%~dp0\\codex.cjs" %*\r\n`);
      await writeExecutable(join(scoopShims, 'codex.cmd'), `@call "${innerCmd}" %*\r\n`);

      const scoopEnv: NodeJS.ProcessEnv = { PATH: scoopShims, USERPROFILE: dir, LOCALAPPDATA: dir };
      expect(agentCommand('claude', scoopShims, scoopEnv, 'win32')).toEqual({ command: scoopClaudeExe, args: [] });
      expect(agentCommand('codex', scoopShims, scoopEnv, 'win32')).toEqual({
        command: process.execPath,
        args: [scoopCodexJs],
      });
    });
  });

  test('resolves agy.cmd shims on Windows and prefers agy.exe when both exist', async () => {
    await withTempDir(async (dir) => {
      const bin = join(dir, 'bin');
      const dist = join(dir, 'dist');
      await mkdir(bin, { recursive: true });
      await mkdir(dist, { recursive: true });
      const env: NodeJS.ProcessEnv = { PATH: bin, USERPROFILE: dir, LOCALAPPDATA: dir };

      // 1. agy.cmd -> relative %~dp0\..\dist\agy.exe
      const agyExe = join(dist, 'agy.exe');
      await writeExecutable(agyExe, '');
      await writeExecutable(join(bin, 'agy.cmd'), '@echo off\r\n"%~dp0\\..\\dist\\agy.exe" %*\r\n');
      expect(agentInstalled('agy', env, 'win32')).toBe(true);
      expect(agentCommand('agy', bin, env, 'win32')).toEqual({ command: agyExe, args: [] });

      // 2. agy.cmd -> Node .mjs target
      const binJs = join(dir, 'bin-js');
      await mkdir(binJs, { recursive: true });
      const agyMjs = join(dist, 'agy.mjs');
      await writeExecutable(agyMjs, 'console.log("agy");\n');
      await writeExecutable(join(binJs, 'agy.cmd'), '@echo off\r\nnode "%~dp0\\..\\dist\\agy.mjs" %*\r\n');
      expect(agentCommand('agy', binJs, env, 'win32')).toEqual({ command: process.execPath, args: [agyMjs] });

      // 3. agy.exe in the same directory takes precedence over agy.cmd
      const localAgyExe = join(bin, 'agy.exe');
      await writeExecutable(localAgyExe, '');
      expect(agentCommand('agy', bin, env, 'win32')).toEqual({ command: localAgyExe, args: [] });
    });
  });

  test('rejects arbitrary or malicious .cmd shims and falls through to later valid executables', async () => {
    await withTempDir(async (dir) => {
      const badBin = join(dir, 'bad-bin');
      const fakeHome = join(dir, 'home');
      const localBin = join(fakeHome, '.local', 'bin');
      await mkdir(badBin, { recursive: true });
      await mkdir(localBin, { recursive: true });
      const env: NodeJS.ProcessEnv = { PATH: badBin, USERPROFILE: fakeHome, LOCALAPPDATA: dir };

      await writeExecutable(join(badBin, 'evil.bat'), '@echo evil\r\n');
      await writeExecutable(join(badBin, 'agy.cmd'), '@echo off\r\n"%~dp0\\evil.bat" %*\r\n');
      await writeExecutable(join(badBin, 'pi.cmd'), '@echo off\r\npowershell.exe -Command calc %*\r\n');
      await writeExecutable(join(badBin, 'codex.cmd'), '@echo off\r\n"%COMSPEC%" %*\r\n');
      // Cyclic shim loop
      await writeExecutable(join(badBin, 'loop-a.cmd'), '@call "%~dp0\\loop-b.cmd" %*\r\n');
      await writeExecutable(join(badBin, 'loop-b.cmd'), '@call "%~dp0\\loop-a.cmd" %*\r\n');

      expect(() => agentCommand('agy', badBin, env, 'win32')).toThrow('找不到 agy 指令');
      expect(() => agentCommand('pi', badBin, env, 'win32')).toThrow('找不到 pi 指令');
      expect(() => agentCommand('codex', badBin, env, 'win32')).toThrow('找不到 codex 指令');
      expect(() => agentCommand('loop-a', badBin, env, 'win32')).toThrow('找不到 loop-a 指令');

      // Broken claude.cmd in PATH falls through to valid claude.exe in ~/.local/bin
      await writeExecutable(join(badBin, 'claude.cmd'), '@echo off\r\nnode -e "evil()" %*\r\n');
      const fallbackClaude = join(localBin, 'claude.exe');
      await writeExecutable(fallbackClaude, '');
      const combinedPath = [badBin, join(dir, 'other-empty')].join(';');
      expect(agentCommand('claude', combinedPath, env, 'win32')).toEqual({ command: fallbackClaude, args: [] });
    });
  });
});
