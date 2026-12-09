import { spawn } from 'node:child_process';
import type { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { launchLogged } from './command-log.js';

const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WindowsJobs {
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, int size, IntPtr length);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);

  static int Assign(Dictionary<string, IntPtr> jobs, string id, uint pid) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return Marshal.GetLastWin32Error();
    try {
      var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
      info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      if (!SetInformationJobObject(job, 9, ref info, (uint)Marshal.SizeOf(info))) return Marshal.GetLastWin32Error();
      IntPtr process = OpenProcess(0x0101, false, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
      if (process == IntPtr.Zero) return Marshal.GetLastWin32Error();
      try {
        if (!AssignProcessToJobObject(job, process)) return Marshal.GetLastWin32Error();
        jobs.Add(id, job);
        job = IntPtr.Zero; // Ownership passed to the dictionary.
        return 0;
      } finally { CloseHandle(process); }
    } finally { if (job != IntPtr.Zero) CloseHandle(job); }
  }

  static void PinMembers(IntPtr job, List<IntPtr> handles) {
    // JOBOBJECT_BASIC_PROCESS_ID_LIST starts with two DWORDs and ULONG_PTRs.
    for (int capacity = 32; capacity <= 1048576; capacity *= 2) {
      int size = 8 + capacity * IntPtr.Size;
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        if (!QueryInformationJobObject(job, 3, buffer, size, IntPtr.Zero)) {
          if (Marshal.GetLastWin32Error() == 234) continue; // ERROR_MORE_DATA
          return;
        }
        int count = Marshal.ReadInt32(buffer, 4);
        for (int i = 0; i < count; ++i) {
          uint pid = (uint)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64();
          IntPtr process = OpenProcess(0x101000, false, pid); // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
          if (process == IntPtr.Zero) continue;
          bool member;
          if (IsProcessInJob(process, job, out member) && member) handles.Add(process);
          else CloseHandle(process);
        }
        return;
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }

  static int Terminate(IntPtr job) {
    // Termination is asynchronous; a dying process can still hold its working
    // directory after disappearing from the job's active process count.
    var members = new List<IntPtr>();
    try {
      PinMembers(job, members);
      if (!TerminateJobObject(job, 1)) return Marshal.GetLastWin32Error();
      var elapsed = System.Diagnostics.Stopwatch.StartNew();
      foreach (IntPtr process in members) {
        uint wait = WaitForSingleObject(process, (uint)Math.Max(0, 4000 - elapsed.ElapsedMilliseconds));
        if (wait != 0) return wait == 258 ? 258 : Marshal.GetLastWin32Error();
      }
      return 0;
    } finally { foreach (IntPtr process in members) CloseHandle(process); }
  }

  public static void Run() {
    var jobs = new Dictionary<string, IntPtr>();
    try {
      Console.WriteLine("READY");
      string line;
      while ((line = Console.ReadLine()) != null && line != "QUIT") {
        string[] args = line.Split(' ');
        if (args.Length < 2) continue;
        string id = args[1];
        int error = 87; // ERROR_INVALID_PARAMETER
        uint pid;
        IntPtr job;
        if (args.Length == 3 && args[0] == "ASSIGN" && UInt32.TryParse(args[2], out pid) && !jobs.ContainsKey(id)) {
          error = Assign(jobs, id, pid);
        } else if (args.Length == 2 && args[0] == "TERMINATE" && jobs.TryGetValue(id, out job)) {
          error = Terminate(job);
          CloseHandle(job);
          jobs.Remove(id);
        }
        Console.WriteLine(error == 0 ? "OK " + id : "ERR " + id + " " + error);
      }
    } finally {
      foreach (IntPtr job in jobs.Values) CloseHandle(job);
    }
  }
}
'@
[WindowsJobs]::Run()
`;
const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

type Manager = ReturnType<typeof openManager>;
let manager: Manager | undefined;
let nextId = 0;

function openManager() {
  const helper = launchLogged('powershell.exe', ['[Windows Job Object]'], () =>
    spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }),
  );
  const pending = new Map<string, (ok: boolean) => void>();
  let stopped = false;
  let stopping = false;
  let signalReady!: (ok: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    signalReady = resolve;
  });
  const closed = new Promise<void>((resolve) =>
    helper.once('close', () => {
      stop();
      resolve();
    }),
  );
  // The helper executes commands serially. A backlog is healthy while replies
  // keep arriving. A referenced deadline keeps standalone API calls alive.
  let watchdog = setTimeout(abort, 15000);
  function stop() {
    stopped = true;
    clearTimeout(watchdog);
    signalReady(false);
    for (const finish of pending.values()) finish(false);
    pending.clear();
  }
  function abort() {
    if (stopped) return;
    stop();
    helper.kill(); // Closing the helper's process handles kills all its assigned jobs.
  }
  helper.on('error', abort);
  helper.stdin.on('error', abort);
  helper.stdout.on('error', abort);
  const lines = createInterface({ input: helper.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (line === 'READY') {
      clearTimeout(watchdog);
      signalReady(true);
      return;
    }
    const [status, id] = line.split(' ');
    const finish = pending.get(id);
    if (finish) {
      pending.delete(id);
      if (pending.size) watchdog.refresh();
      else clearTimeout(watchdog);
      finish(status === 'OK');
    }
  });
  lines.once('close', () => {
    if (!stopping) abort();
  });
  helper.unref();
  (helper.stdin as Socket).unref();
  (helper.stdout as Socket).unref();
  return {
    ready,
    get stopped() {
      return stopped || stopping;
    },
    async request(id: string, line: string) {
      if (!(await ready) || stopped || stopping) return false;
      return new Promise<boolean>((resolve) => {
        if (!pending.size) watchdog = setTimeout(abort, 10000);
        pending.set(id, resolve);
        helper.stdin.write(line + '\n');
      });
    },
    async shutdown() {
      if (!stopping && !stopped) {
        stopping = true;
        helper.stdin.end('QUIT\n');
      }
      const timer = setTimeout(abort, 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function getManager() {
  if (manager && !manager.stopped) return manager;
  try {
    return (manager = openManager());
  } catch {
    return undefined;
  }
}

export async function warmWindowsJobManager(): Promise<boolean> {
  return process.platform === 'win32' && ((await getManager()?.ready) ?? false);
}

export interface WindowsJobHandle {
  ready: Promise<boolean>;
  terminate(): Promise<boolean>;
}

export function assignWindowsJob(pid: number): WindowsJobHandle | null {
  if (process.platform !== 'win32') return null;
  const owner = getManager();
  const id = String(++nextId);
  const ready = owner?.request(id, `ASSIGN ${id} ${pid}`) ?? Promise.resolve(false);
  let termination: Promise<boolean> | undefined;
  return {
    ready,
    terminate: () => (termination ??= ready.then((ok) => (ok && owner ? owner.request(id, `TERMINATE ${id}`) : false))),
  };
}

export async function shutdownWindowsJobManager(): Promise<void> {
  const current = manager;
  await current?.shutdown();
  if (manager === current) manager = undefined;
}
