import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { revealFolder } from '../src/platform/reveal-folder.js';

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn, execFile }));

afterEach(() => vi.resetAllMocks());

const posixFolder = '/works/含空格 & 符號';
const posixFile = `${posixFolder}/a b.png`;
const windowsFolder = "E:\\作品\\含空格 & %PATH% '資料";
const windowsFile = `${windowsFolder}\\a b.png`;

function mockSpawn() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  return child;
}

it.each([
  ['darwin', 'open', ['-R', posixFile]],
  ['linux', 'xdg-open', [posixFolder]],
] as const)('opens folders and reveals files on %s without invoking a shell', async (platform, command, args) => {
  for (const [path, select, expected] of [
    [posixFile, true, args],
    [posixFolder, false, [posixFolder]],
  ] as const) {
    const child = mockSpawn();
    await revealFolder(path, platform, select);
    expect(spawn).toHaveBeenLastCalledWith(command, expected, { stdio: 'ignore', windowsHide: true });
    expect(child.unref).toHaveBeenCalledOnce();
  }
});

it.each([
  [true, windowsFile],
  [false, windowsFolder],
] as const)('passes Windows paths only as data to a hidden PowerShell process (select: %s)', async (select, path) => {
  mockSpawn();
  const opening = revealFolder(path, 'win32', select);
  await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce());
  const [command, args, options, done] = execFile.mock.calls[0];
  expect(command).toBe('powershell.exe');
  expect(options).toMatchObject({
    windowsHide: true,
    env: { SAKKAN_REVEAL_PATH: path, SAKKAN_REVEAL_SELECT: select ? '1' : '0' },
  });
  expect(options.shell).toBeFalsy();
  expect(args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden']));
  const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  expect(script).toContain('$env:SAKKAN_REVEAL_PATH');
  expect(script).not.toContain(path);
  expect(args.join(' ')).not.toContain(path);
  done(null);
  await opening;
  expect(spawn).not.toHaveBeenCalled();
});

it.each([
  [true, windowsFile, ['/select,', windowsFile]],
  [false, windowsFolder, [windowsFolder]],
] as const)(
  'falls back to visible Explorer with direct arguments if PowerShell fails (select: %s)',
  async (select, path, args) => {
    execFile.mockImplementationOnce((_command, _args, _options, done) => done(new Error('PowerShell failed')));
    const child = mockSpawn();
    await revealFolder(path, 'win32', select);
    expect(execFile).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    const [command, argv, options] = spawn.mock.calls[0];
    expect(command).toBe('explorer.exe');
    expect(argv).toEqual(args);
    expect(options).toMatchObject({ stdio: 'ignore' });
    expect(options.shell).toBeFalsy();
    expect(options.windowsHide).not.toBe(true);
    expect(child.unref).toHaveBeenCalledOnce();
  },
);

it('waits for the first Windows reveal before finding or opening an Explorer window for the next call', async () => {
  mockSpawn();
  mockSpawn();
  const first = revealFolder(windowsFile, 'win32', true);
  const second = revealFolder(windowsFolder, 'win32');
  await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce());
  execFile.mock.calls[0][3](null);
  await first;
  await vi.waitFor(() => expect(execFile).toHaveBeenCalledTimes(2));
  execFile.mock.calls[1][3](null);
  await second;
  expect(spawn).not.toHaveBeenCalled();
});
