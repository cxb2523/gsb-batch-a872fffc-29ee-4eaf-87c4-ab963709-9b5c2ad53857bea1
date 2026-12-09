import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { currentDebugLog, debugLog } from '../debug-log.js';
import { launchLogged } from './command-log.js';
import { assignWindowsJob, type WindowsJobHandle } from './job-windows.js';

type AgentExit = { pid: number; start: number; exit: number };
type Lifetime = { start: number; exit?: number; agent?: AgentExit };
const lifetimes = new WeakMap<ChildProcessWithoutNullStreams, Lifetime>();
const windowsJobs = new WeakMap<ChildProcessWithoutNullStreams, WindowsJobHandle>();
const closing = new WeakMap<ChildProcessWithoutNullStreams, Promise<void>>();

// Job assignment after a normal spawn races the agent's very first CreateProcess.
// This root waits on a private pipe; the agent inherits the original three stdio
// handles and can only start after assignment (or the decision to fall back).
const windowsLauncher = String.raw`
const { spawn } = require('node:child_process');
function finish(code, result) {
  process.exitCode = code;
  if (process.connected) process.send(result, () => { if (process.connected) process.disconnect(); });
}
process.once('message', ({ command, args, env }) => {
  const start = Date.now();
  function failed({ message, code, errno, syscall, path, spawnargs }) {
    finish(1, { error: { message, code, errno, syscall, path, spawnargs } });
  }
  try {
    const agent = spawn(command, args, { env, windowsHide: true, stdio: 'inherit' });
    agent.once('error', failed);
    agent.once('exit', (code) => finish(code ?? 1, { agent: { pid: agent.pid, start, exit: Date.now() } }));
    // Let the agent deliver EOF as soon as it closes its own stdout or stderr.
    for (const fd of [0, 1, 2]) require('node:fs').closeSync(fd);
  } catch (error) { failed(error); }
});
`;

export function startChild(command: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv, agent = 'agent') {
  const lifetime: Lifetime = { start: Date.now() };
  const log = currentDebugLog();
  const mcpToken = (env ?? process.env).SAKKAN_MCP_TOKEN;
  if (mcpToken) log?.protect(mcpToken);
  const child = launchLogged(
    command,
    args,
    () =>
      process.platform === 'win32'
        ? (spawn(process.execPath, ['--input-type=commonjs', '-e', windowsLauncher], {
            cwd,
            // NODE_OPTIONS preloads from the agent environment must only run inside the job.
            env: { SystemRoot: process.env.SystemRoot },
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
          }) as ChildProcessWithoutNullStreams)
        : spawn(command, args, { cwd, env, windowsHide: true, detached: true, stdio: 'pipe' }),
    agent,
  );
  lifetimes.set(child, lifetime);
  if (process.platform === 'win32' && child.pid) {
    const job = assignWindowsJob(child.pid);
    if (job) windowsJobs.set(child, job);
    child.once('message', (result: { agent?: AgentExit; error?: NodeJS.ErrnoException }) => {
      lifetime.agent = result.agent;
      if (result.error) child.emit('error', Object.assign(new Error(result.error.message), result.error));
    });
    const launch = { command, args: [...args], env: { ...(env ?? process.env) } };
    void Promise.resolve(job?.ready).then(() => {
      if (child.connected)
        child.send(launch, (error) => {
          if (error && child.connected) child.kill();
        });
    });
  }
  child.once('exit', () => {
    lifetime.exit = Date.now();
    // A caller may kill the launcher directly before it reports the agent's exit.
    if (process.platform === 'win32' && !lifetime.agent) {
      void windowsJobs.get(child)?.terminate();
    }
  });
  if (log) {
    const label = `${agent} pid=${child.pid ?? '無'}`;
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) =>
      log.emit('agent', `${label} stderr ${line}`),
    );
  } else child.stderr.resume();
  return child;
}
export async function killTree(pid: number, os = process.platform, kill = process.kill, launch = spawn) {
  if (os === 'win32') {
    const args = ['/T', '/F', '/PID', String(pid)];
    const killer = launchLogged('taskkill.exe', args, () =>
      launch('taskkill.exe', args, { windowsHide: true, stdio: 'ignore' }),
    );
    const [code] = await once(killer, 'close');
    // 128 means the process already exited.
    if (code !== 0 && code !== 128) throw Error('無法關閉 agent 程序');
  } else {
    try {
      kill(-pid, 'SIGKILL');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
    }
  }
}
// Windows keeps the creator PID on a process even after its parent exits. Limit the
// lookup to children born during that parent's lifetime, and pin each process handle
// before stopping it: a later process reusing its PID must never become a target.
const reapOrphans = String.raw`
$ErrorActionPreference = 'Stop'
function Reap([int]$parent, [long]$from, [long]$until) {
  foreach ($row in (Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" -Property ProcessId,CreationDate)) {
    $birth = $row.CreationDate.ToUniversalTime()
    if ($birth.Ticks -lt $from -or $birth.Ticks -gt $until) { continue }
    try { $p = [Diagnostics.Process]::GetProcessById($row.ProcessId) } catch [ArgumentException] { continue }
    try {
      try { $null = $p.Handle; $start = $p.StartTime.ToUniversalTime().Ticks } catch [InvalidOperationException] { continue }
      # CIM rounds a FILETIME down to whole microseconds.
      if ($start -lt $birth.Ticks -or $start -ge ($birth.Ticks + 10)) { continue }
      if (!$p.HasExited) { try { $p.Kill() } catch [InvalidOperationException] {} }
      if (!$p.WaitForExit(2000)) { throw 'Agent descendant still running' }
      Reap $p.Id $birth.Ticks $p.ExitTime.ToUniversalTime().Ticks
    } finally { $p.Dispose() }
  }
}
`;
function reapWindows(pid: number, { start, exit }: Lifetime) {
  // All three interpolated values are integers from our own ChildProcess, never from a request.
  const script = `${reapOrphans}\nReap ${pid} ([DateTimeOffset]::FromUnixTimeMilliseconds(${start}).UtcTicks) ([DateTimeOffset]::FromUnixTimeMilliseconds(${(exit ?? Date.now()) + 1}).UtcTicks)`;
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  // The tree was already closed; this only reaps leftovers. A slow or failed check must not fail the close.
  return new Promise<void>((resolve) => {
    launchLogged('powershell.exe', ['[檢查 agent 子程序]', String(pid)], () =>
      execFile('powershell.exe', args, { windowsHide: true, timeout: 20000 }, (err) => {
        if (err) debugLog('agent', `無法確認 agent 子程序 ${pid} 已結束，照常繼續`);
        resolve();
      }),
    );
  });
}
const exec = promisify(execFile);
async function reapGroup(pid: number) {
  await killTree(pid);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') return;
      // macOS answers EPERM for a group that only has zombies left; let ps decide.
      if (code !== 'EPERM') throw error;
    }
    // kill(0) also sees zombies on Linux. They have exited and cannot hold any files.
    const { stdout } = await exec('ps', ['-A', '-o', 'pgid=,stat='], { windowsHide: true });
    const live = stdout.split('\n').some((line) => {
      const [group, state] = line.trim().split(/\s+/);
      return group === String(pid) && !state.startsWith('Z');
    });
    if (!live) return;
    await delay(25);
  }
  throw Error('無法確認 agent 子程序已結束');
}
async function closeTree(child: ChildProcessWithoutNullStreams, pid: number, lifetime: Lifetime) {
  let timer: NodeJS.Timeout | undefined;
  const job = process.platform === 'win32' ? windowsJobs.get(child) : undefined;
  try {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.stdin.end();
      await Promise.race([
        exited,
        new Promise<void>((r) => {
          timer = setTimeout(r, 5000);
        }),
      ]);
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          if (!(await job?.terminate()) && child.exitCode === null && child.signalCode === null) await killTree(pid);
        } else await reapGroup(pid);
        await exited;
        if (process.platform !== 'win32') return;
      }
    }
    if (process.platform === 'win32') {
      if (job && (await job.ready)) await job.terminate();
      else {
        // If the agent exited, search its lifetime directly. If its launcher
        // was killed first, the still-live agent is a child of the launcher.
        const agent = lifetime.agent;
        await reapWindows(agent?.pid ?? pid, agent ?? lifetime);
      }
    } else await reapGroup(pid); // detached process group, valid even without the group leader
  } finally {
    clearTimeout(timer);
  }
}
export function closeChild(child: ChildProcessWithoutNullStreams) {
  const lifetime = lifetimes.get(child);
  if (!child.pid || !lifetime) return Promise.resolve();
  const pending = closing.get(child);
  if (pending) return pending;
  const p = closeTree(child, child.pid, lifetime);
  closing.set(child, p);
  return p;
}
