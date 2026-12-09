#!/usr/bin/env node
/**
 * Build a zero-friction standalone Portable ZIP for Sakkan with a bundled Node.js runtime.
 *
 * Usage:
 *   node scripts/build-portable.mjs [options]
 *
 * Options:
 *   --version <ver>       Release version label (default: app/package.json version or "dev")
 *   --node-version <ver>  Official Node.js version to bundle (default: 22.15.0)
 *   --use-local-node      Bundle process.execPath instead of downloading official Node.js
 *   --skip-build          Skip running `pnpm -r build` before staging
 *   --out <dir>           Output directory for ZIP + SHA256 (default: dist-portable)
 *   --smoke               Run an empty-PATH smoke test against the staged portable bundle
 *   --keep-stage          Keep the unstaged directory next to the ZIP for inspection
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_NODE_VERSION = '22.15.0';
const MIN_NODE = [22, 13];
const REPO_URL = 'https://github.com/1756141021/sakkan';
const API_PORT = 8800;
const HTML_PORT = 8801;

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const appDir = join(repoRoot, 'app');

function parseSemver(ver) {
  const clean = String(ver).replace(/^v/i, '');
  const [major = 0, minor = 0, patch = 0] = clean.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor, patch];
}

function assertMinNode(ver, label) {
  const [major, minor] = parseSemver(ver);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    throw new Error(`${label} (${ver}) is below Sakkan's minimum Node.js ${MIN_NODE[0]}.${MIN_NODE[1]}.0`);
  }
}

function defaultReleaseVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    /* Fall back to dev. */
  }
  return 'dev';
}

function parseArgs(argv) {
  const opts = {
    version: defaultReleaseVersion(),
    nodeVersion: DEFAULT_NODE_VERSION,
    useLocalNode: false,
    skipBuild: false,
    outDir: join(repoRoot, 'dist-portable'),
    smoke: false,
    keepStage: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--use-local-node') opts.useLocalNode = true;
    else if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--smoke') opts.smoke = true;
    else if (arg === '--keep-stage') opts.keepStage = true;
    else if (arg === '--version') opts.version = argv[++i] ?? '';
    else if (arg === '--node-version') opts.nodeVersion = argv[++i] ?? '';
    else if (arg === '--out') opts.outDir = resolve(argv[++i] ?? '');
    else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node scripts/build-portable.mjs [options]',
          '  --version <ver>       Release version label (default: app/package.json or dev)',
          `  --node-version <ver>  Node.js version to bundle (default: ${DEFAULT_NODE_VERSION})`,
          '  --use-local-node      Copy process.execPath instead of downloading Node.js',
          '  --skip-build          Skip pnpm -r build',
          '  --out <dir>           Output directory (default: dist-portable)',
          '  --smoke               Boot the staged bundle with PATH="" and verify HTTP responses',
          '  --keep-stage          Preserve staged bundle folder after zipping',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  opts.version = opts.version.trim().replace(/^v(?=\d)/i, '');
  if (!opts.version || /[\\/:*?"<>|\s]/.test(opts.version)) {
    throw new Error(`Invalid --version value: ${JSON.stringify(opts.version)}`);
  }
  opts.nodeVersion = opts.nodeVersion.trim().replace(/^v/i, '');
  if (!opts.useLocalNode) assertMinNode(opts.nodeVersion, '--node-version');
  else assertMinNode(process.versions.node, 'Local Node.js');
  return opts;
}

function targetSpec(platform = process.platform, arch = process.arch) {
  const osTag = platform === 'win32' ? 'win' : platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : null;
  if (!osTag) throw new Error(`Unsupported platform: ${platform}`);
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`Unsupported architecture: ${arch}`);
  const tag = `${osTag}-${arch}`;
  const isWin = platform === 'win32';
  return {
    platform,
    arch,
    tag,
    isWin,
    isMac: platform === 'darwin',
    ext: isWin ? 'zip' : 'tar.gz',
    nodeRelPath: isWin ? 'node.exe' : 'bin/node',
  };
}

function quoteCmdArg(arg) {
  return /[\s"&()^<>|]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

function runPnpm(args, cwd) {
  if (process.platform === 'win32') {
    const comspec = process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe';
    const cmdLine = `pnpm ${args.map(quoteCmdArg).join(' ')}`;
    execFileSync(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
      cwd,
      stdio: 'inherit',
      windowsVerbatimArguments: true,
    });
  } else {
    execFileSync('pnpm', args, { cwd, stdio: 'inherit' });
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function fallbackNodeLicenseNotice(nodeVersion) {
  return [
    `Node.js v${nodeVersion}`,
    'Copyright Node.js contributors. All rights reserved.',
    '',
    'Node.js is licensed for use under the MIT License.',
    'Full license text and bundled dependency notices:',
    `https://github.com/nodejs/node/blob/v${nodeVersion}/LICENSE`,
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to',
    'deal in the Software without restriction, including without limitation the',
    'rights to use, copy, modify, merge, publish, distribute, sublicense, and/or',
    'sell copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in',
    'all copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING',
    'FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS',
    'IN THE SOFTWARE.',
    '',
  ].join('\n');
}

async function stageLocalNode(stageDir, spec) {
  const runtimeDir = join(stageDir, 'runtime');
  const destBin = join(runtimeDir, spec.nodeRelPath);
  mkdirSync(dirname(destBin), { recursive: true });
  copyFileSync(process.execPath, destBin);
  if (!spec.isWin) chmodSync(destBin, 0o755);

  const binDir = dirname(process.execPath);
  const licenseCandidates = [
    join(binDir, 'LICENSE'),
    join(binDir, '..', 'share', 'doc', 'node', 'LICENSE'),
    join(binDir, '..', 'LICENSE'),
  ];
  const foundLicense = licenseCandidates.find((p) => existsSync(p));
  const destLicense = join(runtimeDir, 'LICENSE');
  if (foundLicense) copyFileSync(foundLicense, destLicense);
  else writeFileSync(destLicense, fallbackNodeLicenseNotice(process.versions.node), 'utf8');
  return process.versions.node;
}

async function downloadFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  writeFileSync(destPath, bytes);
}

async function stageOfficialNode(stageDir, spec, nodeVersion) {
  const distPrefix = `node-v${nodeVersion}-${spec.tag}`;
  const archiveName = `${distPrefix}.${spec.ext}`;
  const baseUrl = `https://nodejs.org/dist/v${nodeVersion}`;
  const workDir = mkdtempSync(join(tmpdir(), 'sakkan-node-dl-'));

  try {
    console.log(`[portable] Downloading Node.js v${nodeVersion} (${spec.tag})...`);
    const sumsRes = await fetch(`${baseUrl}/SHASUMS256.txt`);
    if (!sumsRes.ok) throw new Error(`Failed to fetch SHASUMS256.txt (${sumsRes.status})`);
    const sumsText = await sumsRes.text();
    const sumLine = sumsText.split(/\r?\n/).find((line) => line.trim().endsWith(`  ${archiveName}`));
    if (!sumLine) throw new Error(`SHA-256 entry not found for ${archiveName} in SHASUMS256.txt`);
    const expectedHash = sumLine.trim().split(/\s+/)[0].toLowerCase();

    const archivePath = join(workDir, archiveName);
    await downloadFile(`${baseUrl}/${archiveName}`, archivePath);
    const actualHash = await sha256File(archivePath);
    if (actualHash !== expectedHash) {
      throw new Error(`SHA-256 mismatch for ${archiveName}: expected ${expectedHash}, got ${actualHash}`);
    }

    const extractDir = join(workDir, 'extract');
    mkdirSync(extractDir, { recursive: true });
    const innerBin = `${distPrefix}/${spec.nodeRelPath}`;
    const innerLicense = `${distPrefix}/LICENSE`;
    if (spec.isWin) {
      try {
        execFileSync('tar', ['-xf', archivePath, '-C', extractDir, innerBin, innerLicense], { stdio: 'inherit' });
      } catch {
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            'Expand-Archive -LiteralPath $env:SAKKAN_NODE_ZIP -DestinationPath $env:SAKKAN_NODE_OUT -Force',
          ],
          {
            env: {
              ...process.env,
              SAKKAN_NODE_ZIP: archivePath,
              SAKKAN_NODE_OUT: extractDir,
            },
            stdio: 'inherit',
          },
        );
      }
    } else {
      execFileSync('tar', ['-xzf', archivePath, '-C', extractDir, innerBin, innerLicense], { stdio: 'inherit' });
    }

    const runtimeDir = join(stageDir, 'runtime');
    const destBin = join(runtimeDir, spec.nodeRelPath);
    mkdirSync(dirname(destBin), { recursive: true });
    copyFileSync(join(extractDir, innerBin), destBin);
    if (!spec.isWin) chmodSync(destBin, 0o755);

    const extractedLicense = join(extractDir, innerLicense);
    const destLicense = join(runtimeDir, 'LICENSE');
    if (existsSync(extractedLicense)) copyFileSync(extractedLicense, destLicense);
    else writeFileSync(destLicense, fallbackNodeLicenseNotice(nodeVersion), 'utf8');
    return nodeVersion;
  } finally {
    rmSync(workDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

function readRequiredText(filePath) {
  if (!existsSync(filePath)) throw new Error(`Required license/notice file missing: ${filePath}`);
  return readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').trim();
}

function readOptionalText(candidates) {
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trim();
  }
  return null;
}

function buildThirdPartyNotices(stageServer, version, bundledNodeVersion) {
  const notoLicense = readRequiredText(join(appDir, 'web', 'node_modules', '@fontsource', 'noto-sans-tc', 'LICENSE'));
  const florilegiumLicense = readRequiredText(join(appDir, 'web', 'public', 'backgrounds', 'LICENSE-florilegium.txt'));
  const playwrightNotice = readRequiredText(join(stageServer, 'node_modules', 'playwright-core', 'NOTICE'));
  const playwrightLicense = readRequiredText(join(stageServer, 'node_modules', 'playwright-core', 'LICENSE'));
  const agPsdLicense = readOptionalText([
    join(stageServer, 'node_modules', 'ag-psd', 'LICENSE'),
    join(appDir, 'server', 'node_modules', 'ag-psd', 'LICENSE'),
  ]);
  const sharpLicense = readOptionalText([
    join(stageServer, 'node_modules', 'sharp', 'LICENSE'),
    join(appDir, 'server', 'node_modules', 'sharp', 'LICENSE'),
  ]);

  const divider = '='.repeat(76);
  const sections = [
    [
      'Sakkan Portable — Third-Party Software Notices & Licenses',
      `Release: ${version}`,
      divider,
      '',
      'Sakkan is licensed under the GNU Affero General Public License v3.0 or later',
      '(AGPL-3.0-or-later) with the Section 7 Additional Permission for',
      '@anthropic-ai/claude-agent-sdk and local AI agent CLIs.',
      'See LICENSE and LICENSE-EXCEPTION.md in this folder.',
      '',
      'Corresponding Source (AGPL-3.0):',
      `  ${REPO_URL}`,
      '',
      'Full license texts for bundled npm packages are also preserved in',
      'app/server/node_modules/.',
    ].join('\n'),

    [
      divider,
      '1. Node.js (Bundled Runtime) — MIT License',
      divider,
      `Bundled Node.js version: v${bundledNodeVersion}`,
      'Full Node.js license and bundled component attributions are included in:',
      '  runtime/LICENSE',
      '',
      'Node.js is licensed under the MIT License (Copyright Node.js contributors).',
      `Source: https://github.com/nodejs/node/tree/v${bundledNodeVersion}`,
    ].join('\n'),

    [
      divider,
      '2. Noto Sans TC (@fontsource/noto-sans-tc) — SIL Open Font License 1.1',
      divider,
      'Bundled in app/web/dist/assets/ for offline Traditional Chinese typography.',
      '',
      notoLicense,
    ].join('\n'),

    [
      divider,
      '3. florilegium Background Artwork — MIT License',
      divider,
      'Bundled in app/web/dist/backgrounds/.',
      '',
      florilegiumLicense,
    ].join('\n'),

    [
      divider,
      '4. playwright-core — Apache License 2.0 & NOTICE',
      divider,
      '--- NOTICE ---',
      playwrightNotice,
      '',
      '--- LICENSE ---',
      playwrightLicense,
    ].join('\n'),

    [
      divider,
      '5. sharp (Apache License 2.0) & libvips (LGPL-3.0-or-later)',
      divider,
      'sharp is licensed under the Apache License, Version 2.0 (see',
      'app/server/node_modules/sharp/LICENSE). Prebuilt native libvips binaries',
      'under app/server/node_modules/@img/ are licensed under the GNU Lesser',
      'General Public License v3.0 or later (LGPL-3.0-or-later); source code is',
      'available at https://github.com/libvips/libvips and',
      'https://github.com/lovell/sharp-libvips.',
      ...(sharpLicense
        ? ['', '--- sharp/LICENSE (excerpt: header) ---', sharpLicense.split('\n').slice(0, 6).join('\n')]
        : []),
    ].join('\n'),

    [
      divider,
      '6. ag-psd — MIT License (with pdf.js Apache-2.0 CMYK coefficients)',
      divider,
      agPsdLicense ?? 'ag-psd is licensed under the MIT License (see app/server/node_modules/ag-psd/LICENSE).',
    ].join('\n'),
  ];

  return sections.join('\n\n') + '\n';
}

function stageLaunchersAndDocs(stageDir, spec) {
  if (spec.isWin) {
    const cmdRaw = readFileSync(join(repoRoot, 'sakkan.cmd'), 'utf8');
    if (!cmdRaw.includes('\r\n') || /[^\r]\n/.test(cmdRaw)) {
      throw new Error('sakkan.cmd must have pure CRLF line endings');
    }
    copyFileSync(join(repoRoot, 'sakkan.cmd'), join(stageDir, 'sakkan.cmd'));
  } else {
    const shRaw = readFileSync(join(repoRoot, 'sakkan'), 'utf8');
    if (shRaw.includes('\r')) throw new Error('sakkan must have pure LF line endings');
    const destSh = join(stageDir, 'sakkan');
    copyFileSync(join(repoRoot, 'sakkan'), destSh);
    chmodSync(destSh, 0o755);
    if (spec.isMac) {
      const macCommand = [
        '#!/bin/sh',
        'case "$0" in',
        '  */*) SCRIPT_DIR="${0%/*}" ;;',
        '  *) SCRIPT_DIR="." ;;',
        'esac',
        '[ -n "$SCRIPT_DIR" ] || SCRIPT_DIR="/"',
        'DIR="$(CDPATH= cd -- "$SCRIPT_DIR" && pwd)"',
        'exec "$DIR/sakkan" --open "$@"',
        '',
      ].join('\n');
      const destCommand = join(stageDir, 'Sakkan.command');
      writeFileSync(destCommand, macCommand, 'utf8');
      chmodSync(destCommand, 0o755);
    }
  }

  writeFileSync(
    join(stageDir, '.sakkan-portable'),
    [
      'This marker identifies a Sakkan Portable distribution.',
      'Settings (config.json) are stored in your OS user config directory by default',
      'so upgrading to a newer Portable ZIP preserves your folder choices:',
      '  - Windows: %APPDATA%\\Sakkan\\config.json',
      '  - macOS:   ~/Library/Application Support/Sakkan/config.json',
      '  - Linux:   $XDG_CONFIG_HOME/sakkan/config.json (or ~/.config/sakkan/config.json)',
      'Place a config.json file directly inside this folder to override with local USB portability.',
      '',
    ].join('\n'),
    'utf8',
  );

  for (const name of ['LICENSE', 'LICENSE-EXCEPTION.md', 'README.md']) {
    copyFileSync(join(repoRoot, name), join(stageDir, name));
  }
}

function stageAppArtifacts(stageDir) {
  const stageServer = join(stageDir, 'app', 'server');
  const stageWebDist = join(stageDir, 'app', 'web', 'dist');
  mkdirSync(dirname(stageServer), { recursive: true });

  console.log('[portable] Deploying @sakkan/server production dependencies (hoisted, symlink-free)...');
  runPnpm(
    [
      '--config.node-linker=hoisted',
      '--prefer-offline',
      '--filter',
      '@sakkan/server',
      'deploy',
      '--prod',
      '--legacy',
      stageServer,
    ],
    appDir,
  );

  for (const extra of [
    'src',
    'tests',
    'tsconfig.json',
    'tsconfig.test.json',
    'vitest.config.ts',
    join('node_modules', '.pnpm'),
    join('node_modules', '.modules.yaml'),
    join('node_modules', '.pnpm-workspace-state-v1.json'),
    join('node_modules', '.bin'),
  ]) {
    rmSync(join(stageServer, extra), { recursive: true, force: true });
  }

  const serverDist = join(appDir, 'server', 'dist');
  if (!existsSync(join(stageServer, 'dist', 'index.js'))) {
    if (!existsSync(join(serverDist, 'index.js'))) {
      throw new Error('Missing app/server/dist/index.js — run pnpm -r build first');
    }
    cpSync(serverDist, join(stageServer, 'dist'), { recursive: true });
  }
  const sharedDist = join(stageServer, 'node_modules', '@sakkan', 'shared', 'dist', 'index.js');
  if (!existsSync(sharedDist)) {
    throw new Error('Missing deployed @sakkan/shared/dist/index.js — run pnpm -r build first');
  }

  const webDist = join(appDir, 'web', 'dist');
  if (!existsSync(join(webDist, 'index.html'))) {
    throw new Error('Missing app/web/dist/index.html — run pnpm -r build first');
  }
  mkdirSync(dirname(stageWebDist), { recursive: true });
  cpSync(webDist, stageWebDist, { recursive: true });

  return stageServer;
}

function isPortFree(port) {
  return new Promise((resolveFree) => {
    const server = createServer();
    server.once('error', () => resolveFree(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolveFree(true)));
  });
}

function killProcessTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    try {
      execFileSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
      });
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* Already gone. */
      }
    }
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      /* Already gone. */
    }
  }
}

async function verifyLiveEndpoints(loginUrl) {
  const loginRes = await fetch(loginUrl, { redirect: 'manual' });
  if (loginRes.status !== 302) {
    throw new Error(`Expected 302 from ${loginUrl}, got ${loginRes.status}`);
  }
  const setCookie = loginRes.headers.getSetCookie()[0] || loginRes.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  if (!cookie.startsWith('sakkan=')) {
    throw new Error(`Expected sakkan session cookie from /login, got: ${setCookie}`);
  }

  const origin = new URL(loginUrl).origin;
  const healthRes = await fetch(`${origin}/api/health`, {
    headers: { cookie },
  });
  const healthBody = await healthRes.json();
  if (healthRes.status !== 200 || healthBody?.ok !== true) {
    throw new Error(`Unexpected /api/health response: ${healthRes.status} ${JSON.stringify(healthBody)}`);
  }

  const webRes = await fetch(`${origin}/`, { headers: { cookie } });
  const webHtml = await webRes.text();
  if (webRes.status !== 200 || !/<!doctype html>/i.test(webHtml)) {
    throw new Error(`Unexpected web root response: ${webRes.status}`);
  }
  return { origin, healthBody };
}

function buildEmptyPathEnv(smokeRoot, isWin) {
  if (isWin) {
    return {
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
      TEMP: smokeRoot,
      TMP: smokeRoot,
      USERPROFILE: smokeRoot,
      APPDATA: join(smokeRoot, 'appdata'),
      LOCALAPPDATA: join(smokeRoot, 'localappdata'),
      PATH: '',
    };
  }
  return {
    HOME: smokeRoot,
    XDG_CONFIG_HOME: join(smokeRoot, 'config'),
    TMPDIR: smokeRoot,
    PATH: '',
  };
}

function spawnLauncher(stageDir, args, env, isWin) {
  if (isWin) {
    const comspec = env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe';
    const cmdPath = join(stageDir, 'sakkan.cmd');
    const cmdLine = `${quoteCmdArg(cmdPath)} ${args.map(quoteCmdArg).join(' ')}`;
    return spawn(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: true,
    });
  }
  return spawn('/bin/sh', [join(stageDir, 'sakkan'), ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function waitForLoginUrl(child, timeoutMs = 20_000) {
  return new Promise((resolveUrl, rejectUrl) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      rejectUrl(new Error(`Timed out waiting for Sakkan login URL.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };

    const scan = (chunk, target) => {
      const text = chunk.toString('utf8');
      if (target === 'stdout') stdout += text;
      else stderr += text;
      const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/login\?code=[0-9a-f]{32}/);
      if (match) finish(resolveUrl, match[0]);
    };

    child.stdout?.on('data', (c) => scan(c, 'stdout'));
    child.stderr?.on('data', (c) => scan(c, 'stderr'));
    child.once('error', (err) => finish(rejectUrl, err));
    child.once('exit', (code) => {
      finish(
        rejectUrl,
        new Error(`Process exited (${code}) before printing login URL.\nstdout:\n${stdout}\nstderr:\n${stderr}`),
      );
    });
  });
}

async function runSmokeTest(stageDir, spec) {
  console.log('[portable] Running empty-PATH smoke test...');
  const smokeRoot = mkdtempSync(join(tmpdir(), 'sakkan-portable-smoke-'));
  const smokeEnvDir = join(smokeRoot, 'env');
  mkdirSync(smokeEnvDir, { recursive: true });
  const emptyPathEnv = buildEmptyPathEnv(smokeRoot, spec.isWin);

  try {
    const bundledNode = join(stageDir, 'runtime', spec.nodeRelPath);
    const envModuleUrl = pathToFileURL(join(stageDir, 'app', 'server', 'dist', 'works', 'environment.js')).href;
    const configCheck = execFileSync(
      bundledNode,
      [
        '--input-type=module',
        '-e',
        `import { portableConfigPath } from ${JSON.stringify(envModuleUrl)}; console.log(portableConfigPath());`,
      ],
      { env: emptyPathEnv, encoding: 'utf8', timeout: 10_000 },
    ).trim();
    if (!configCheck.startsWith(smokeRoot)) {
      throw new Error(`Expected portableConfigPath() to resolve inside smoke OS config dir, got: ${configCheck}`);
    }

    const portsFree = (await isPortFree(API_PORT)) && (await isPortFree(HTML_PORT));
    if (portsFree) {
      const child = spawnLauncher(stageDir, ['--env', smokeEnvDir], emptyPathEnv, spec.isWin);
      try {
        const loginUrl = await waitForLoginUrl(child);
        const { origin } = await verifyLiveEndpoints(loginUrl);
        console.log(`[portable] Smoke test PASSED via native launcher with PATH="" (${origin}, config=${configCheck})`);
      } finally {
        killProcessTree(child);
        await new Promise((r) => {
          if (child.exitCode !== null) return r();
          child.once('exit', () => r());
          setTimeout(r, 3_000);
        });
      }
    } else {
      console.log(
        `[portable] Ports ${API_PORT}/${HTML_PORT} busy locally; testing native launcher + ephemeral ports with PATH=""...`,
      );
      const probe = spawnLauncher(stageDir, ['--env', join(smokeRoot, 'absent-dir')], emptyPathEnv, spec.isWin);
      const probeOut = await new Promise((resolveOut, rejectOut) => {
        let stderr = '';
        probe.stderr?.on('data', (c) => (stderr += c.toString('utf8')));
        probe.once('error', rejectOut);
        probe.once('exit', (code) => resolveOut({ code, stderr }));
      });
      if (!probeOut.stderr.includes('找不到這個資料夾')) {
        throw new Error(`Native launcher did not boot bundled server with PATH="": ${probeOut.stderr}`);
      }

      const startupUrl = pathToFileURL(join(stageDir, 'app', 'server', 'dist', 'startup.js')).href;
      const bootScript = [
        `import { startup } from ${JSON.stringify(startupUrl)};`,
        `const res = await startup(['--env', ${JSON.stringify(smokeEnvDir)}], { apiPort: 0, htmlPort: 0, adapters: false });`,
        `if (res.code !== 0) process.exit(res.code);`,
        `process.on('SIGTERM', async () => { await res.close?.(); process.exit(0); });`,
      ].join('\n');
      const child = spawn(
        bundledNode,
        ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', bootScript],
        { env: emptyPathEnv, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      try {
        const loginUrl = await waitForLoginUrl(child);
        const { origin } = await verifyLiveEndpoints(loginUrl);
        console.log(`[portable] Smoke test PASSED on ephemeral port with PATH="" (${origin}, config=${configCheck})`);
      } finally {
        killProcessTree(child);
        await new Promise((r) => {
          if (child.exitCode !== null) return r();
          child.once('exit', () => r());
          setTimeout(r, 3_000);
        });
      }
    }
  } finally {
    rmSync(smokeRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}

function createZipArchive(stageDir, zipPath, spec) {
  rmSync(zipPath, { force: true });
  console.log(`[portable] Creating ${basename(zipPath)}...`);
  if (spec.isWin) {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
          '[System.IO.Compression.ZipFile]::CreateFromDirectory(',
          '  $env:SAKKAN_ZIP_SRC,',
          '  $env:SAKKAN_ZIP_DST,',
          '  [System.IO.Compression.CompressionLevel]::Optimal,',
          '  $true',
          ')',
        ].join(' '),
      ],
      {
        env: {
          ...process.env,
          SAKKAN_ZIP_SRC: stageDir,
          SAKKAN_ZIP_DST: zipPath,
        },
        stdio: 'inherit',
      },
    );
  } else {
    execFileSync('zip', ['-r', '-y', '-q', zipPath, basename(stageDir)], {
      cwd: dirname(stageDir),
      stdio: 'inherit',
    });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const spec = targetSpec();
  const bundleName = `Sakkan-${opts.version}-${spec.tag}`;
  const outDir = opts.outDir;
  const stageDir = join(outDir, bundleName);
  const zipPath = join(outDir, `${bundleName}.zip`);
  const shaPath = `${zipPath}.sha256`;

  if (!opts.skipBuild) {
    console.log('[portable] Running pnpm -r build...');
    runPnpm(['-r', 'build'], appDir);
  }

  mkdirSync(outDir, { recursive: true });
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  try {
    stageLaunchersAndDocs(stageDir, spec);
    const bundledNodeVersion = opts.useLocalNode
      ? await stageLocalNode(stageDir, spec)
      : await stageOfficialNode(stageDir, spec, opts.nodeVersion);
    const stageServer = stageAppArtifacts(stageDir);

    writeFileSync(
      join(stageDir, 'THIRD-PARTY-NOTICES.txt'),
      buildThirdPartyNotices(stageServer, opts.version, bundledNodeVersion),
      'utf8',
    );

    if (opts.smoke) {
      await runSmokeTest(stageDir, spec);
    }

    createZipArchive(stageDir, zipPath, spec);
    const digest = await sha256File(zipPath);
    writeFileSync(shaPath, `${digest}  ${basename(zipPath)}\n`, 'utf8');

    const sizeMb = (statSync(zipPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[portable] Done: ${zipPath} (${sizeMb} MB)`);
    console.log(`[portable] SHA256: ${digest}`);
  } finally {
    if (!opts.keepStage) {
      rmSync(stageDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  }
}

main().catch((error) => {
  console.error('[portable] Build failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
