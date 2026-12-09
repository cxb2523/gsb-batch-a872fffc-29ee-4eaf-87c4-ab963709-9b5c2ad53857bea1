import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { closeChild, startChild } from '../src/platform/agent-process.js';
import * as jobs from '../src/platform/job-windows.js';

const windows = process.platform === 'win32';
const sleeper = 'setTimeout(() => {}, 45000)';
const middle = `
const { spawn } = require('node:child_process');
const c = spawn(process.execPath, ['-e', ${JSON.stringify(sleeper)}], { detached: true, stdio: 'ignore' });
c.unref();
console.log(process.pid, c.pid);
`;

function gone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    throw error;
  }
}

async function expectGone(pid: number) {
  await expect.poll(() => gone(pid), { interval: 25, timeout: 3000 }).toBe(true);
}

it.runIf(windows).each(['stdin', 'already exited', 'ignores EOF'] as const)(
  'terminates the orphan after its middle process exits (root %s)',
  async (mode) => {
    // Also exercise first-agent startup with no prewarmed PowerShell process.
    if (mode !== 'ignores EOF') expect(await jobs.warmWindowsJobManager()).toBe(true);
    const parent = `
const { spawn } = require('node:child_process');
spawn(process.execPath, ['-e', ${JSON.stringify(middle)}], { stdio: ['ignore', 'inherit', 'inherit'] });
${mode === 'stdin' ? 'process.stdin.resume();' : mode === 'ignores EOF' ? sleeper : ''}
`;
    const root = startChild(process.execPath, ['-e', parent]);
    const output = createInterface({ input: root.stdout, crlfDelay: Infinity });
    let b: number | undefined;
    let c: number | undefined;
    try {
      const [line] = await once(output, 'line', { signal: AbortSignal.timeout(15000) });
      [b, c] = String(line).split(' ').map(Number);
      expect(b).toBeGreaterThan(0);
      expect(c).toBeGreaterThan(0);
      await expectGone(b!);
      if (mode === 'already exited') await expect.poll(() => root.exitCode).toBe(0);
      else expect(root.exitCode).toBeNull();
      expect(gone(c!)).toBe(false);
      await closeChild(root);
      await expectGone(c!);
    } finally {
      output.close();
      try {
        await closeChild(root);
      } finally {
        await jobs.shutdownWindowsJobManager();
        for (const pid of [c, b, root.pid]) {
          if (pid && !gone(pid)) {
            process.kill(pid, 'SIGKILL');
            await expectGone(pid);
          }
        }
      }
    }
  },
  35000,
);

it.runIf(windows).each([true, false])(
  'uses taskkill or reaps the surviving child when assignment fails (agent exited: %s)',
  async (exits) => {
    // PID 0 makes OpenProcess fail, including on machines that allow nested jobs.
    const assign = jobs.assignWindowsJob;
    const spy = vi.spyOn(jobs, 'assignWindowsJob').mockImplementation(() => assign(0));
    const root = startChild(process.execPath, ['-e', exits ? middle : middle + sleeper]);
    const output = createInterface({ input: root.stdout });
    let pid: number | undefined;
    try {
      const [line] = await once(output, 'line', { signal: AbortSignal.timeout(15000) });
      pid = Number(String(line).split(' ')[1]);
      expect(pid).toBeGreaterThan(0);
      if (exits) await expect.poll(() => root.exitCode).toBe(0);
      else expect(root.exitCode).toBeNull();
      expect(gone(pid)).toBe(false);
      await closeChild(root);
      await expectGone(pid);
    } finally {
      spy.mockRestore();
      output.close();
      await jobs.shutdownWindowsJobManager();
      await closeChild(root);
      if (pid && !gone(pid)) {
        process.kill(pid, 'SIGKILL');
        await expectGone(pid);
      }
    }
  },
  35000,
);

it.runIf(windows)(
  'shutdown closes an outstanding job and a new manager can start',
  async () => {
    const worker = spawn(process.execPath, ['-e', sleeper], { windowsHide: true, stdio: 'ignore' });
    try {
      const job = jobs.assignWindowsJob(worker.pid!);
      expect(await job?.ready).toBe(true);
      await jobs.shutdownWindowsJobManager();
      await expectGone(worker.pid!);
      expect(await jobs.warmWindowsJobManager()).toBe(true);
      expect(await job?.terminate()).toBe(false); // The old handle cannot address a job in the new manager.
    } finally {
      await jobs.shutdownWindowsJobManager();
      if (worker.pid && !gone(worker.pid)) worker.kill();
    }
  },
  25000,
);

it.runIf(!windows)('leaves the Windows job manager inactive on other platforms', async () => {
  expect(await jobs.warmWindowsJobManager()).toBe(false);
  expect(jobs.assignWindowsJob(process.pid)).toBeNull();
  await jobs.shutdownWindowsJobManager();
});
