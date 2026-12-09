import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { test } from './fixture.js';
import { agentCommand } from '../src/platform/agent-command.js';
import { closeChild, startChild } from '../src/platform/agent-process.js';

function processInfo(pid: number) {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
test('resolves only local executables including Windows npm .CMD without invoking a shell', ({ f }) => {
  const dir = join(f.dir, 'bin & scripts');
  mkdirSync(dir);
  if (process.platform === 'win32') {
    for (const [name, pkg, file] of [
      ['pi', '@earendil-works/pi-coding-agent', 'runner.js'],
      ['claude', '@anthropic-ai/claude-code', 'claude.exe'],
    ]) {
      writeFileSync(join(dir, name + '.CMD'), '');
      const base = join(dir, 'node_modules', pkg);
      mkdirSync(base, { recursive: true });
      const entry = join(base, file);
      writeFileSync(entry, '');
      writeFileSync(join(base, 'package.json'), JSON.stringify({ bin: { [name]: file } }));
      expect(agentCommand(name as 'pi' | 'claude', dir)).toEqual(
        name === 'pi' ? { command: process.execPath, args: [entry] } : { command: entry, args: [] },
      );
    }
  } else {
    for (const name of ['pi', 'claude'] as const) {
      const entry = join(dir, name);
      writeFileSync(entry, '');
      chmodSync(entry, 0o755);
      expect(agentCommand(name, dir)).toEqual({ command: entry, args: [] });
    }
  }
});
test('EOF gives a stubborn fake child five seconds then reaps it and its descendant', async ({ f }) => {
  // A 20-second failsafe prevents a broken implementation leaving test processes behind.
  const script = `const c=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:'ignore',windowsHide:true});process.stdout.write(String(c.pid)+'\\n');process.stdin.resume();setTimeout(()=>process.exit(1),20000);`;
  const child = startChild(process.execPath, ['-e', script], f.dir);
  const [line] = await once(child.stdout, 'data');
  const grandchild = Number(String(line).trim());
  expect(grandchild).toBeGreaterThan(0);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const closed = closeChild(child);
    await vi.advanceTimersByTimeAsync(4999);
    expect(child.exitCode).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await closed;
  } finally {
    vi.useRealTimers();
  }
  // A reaped child is gone; in minimal Linux containers init can temporarily leave a zombie.
  await vi.waitFor(() => {
    try {
      process.kill(grandchild, 0);
    } catch (e) {
      expect((e as NodeJS.ErrnoException).code).toBe('ESRCH');
      return;
    }
    if (process.platform === 'linux') {
      const stat = processInfo(grandchild);
      expect(stat === undefined || stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z ')).toBe(true);
    } else throw Error('Fake descendant still running');
  });
});
