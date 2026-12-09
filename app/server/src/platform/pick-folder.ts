import { execFile } from 'node:child_process';
import { commandOnPath } from './agent-command.js';
import { launchLogged } from './command-log.js';
import { windowsPicker } from './pick-windows.js';

function execute(command: string, args: string[]) {
  return new Promise<string | null>((resolve, reject) => {
    launchLogged(command, command === 'powershell.exe' ? ['[選擇資料夾]'] : args, () =>
      execFile(command, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 128 * 1024 }, (error, stdout) => {
        if (error?.code === 1 && (command === 'zenity' || command === 'kdialog')) return resolve(null);
        if (error) return reject(new Error('無法開啟選擇資料夾視窗'));
        resolve(stdout.replace(/[\r\n]+$/, '') || null);
      }),
    );
  });
}
export function folderPicker(platform = process.platform, found = commandOnPath, run = execute) {
  if (platform === 'win32')
    return () =>
      run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-EncodedCommand',
        Buffer.from(windowsPicker, 'utf16le').toString('base64'),
      ]);
  if (platform === 'darwin')
    return () =>
      run('osascript', [
        '-e',
        'tell current application to activate',
        '-e',
        'try',
        '-e',
        'return POSIX path of (choose folder)',
        '-e',
        'on error number -128',
        '-e',
        'return ""',
        '-e',
        'end try',
      ]);
  if (platform === 'linux' && found('zenity'))
    return () => run('zenity', ['--file-selection', '--directory', '--modal']);
  if (platform === 'linux' && found('kdialog')) return () => run('kdialog', ['--getexistingdirectory', '.']);
  return null;
}
