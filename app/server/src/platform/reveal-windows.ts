import { execFile } from 'node:child_process';
import { launchLogged } from './command-log.js';

const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$target = [IO.Path]::GetFullPath($env:SAKKAN_REVEAL_PATH)
$select = $env:SAKKAN_REVEAL_SELECT -eq '1'
$folder = if ($select) { [IO.Path]::GetDirectoryName($target) } else { $target }
$shell = New-Object -ComObject Shell.Application

function Find-FolderWindow {
  foreach ($window in $shell.Windows()) {
    try {
      if ([IO.Path]::GetFileName($window.FullName) -ne 'explorer.exe') { continue }
      $path = $window.Document.Folder.Self.Path
      if ($path -and $path.TrimEnd('\') -eq $folder.TrimEnd('\')) { return $window }
    } catch { continue } # A window can close or navigate while enumerating.
  }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ExplorerWindow {
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd, int command);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extraInfo);

  public static void Show(IntPtr hwnd, bool visible) {
    if (IsIconic(hwnd)) ShowWindowAsync(hwnd, 9); // SW_RESTORE
    else if (!visible) ShowWindowAsync(hwnd, 5); // SW_SHOW
  }

  public static void Focus(IntPtr hwnd) {
    if (GetForegroundWindow() == hwnd || SetForegroundWindow(hwnd)) return;
    // An Alt press releases Windows' foreground lock for this explicit reveal request.
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    try { SetForegroundWindow(hwnd); }
    finally { keybd_event(0x12, 0, 2, UIntPtr.Zero); }
  }

  public static bool IsForeground(IntPtr hwnd) { return GetForegroundWindow() == hwnd; }
}
'@

$window = Find-FolderWindow
if (!$window) {
  $shell.Open($folder)
  for ($i = 0; $i -lt 40 -and !$window; $i++) {
    Start-Sleep -Milliseconds 100
    $window = Find-FolderWindow
  }
}
if (!$window) { throw 'Explorer window did not open' }
$hwnd = [IntPtr][long]$window.HWND
[ExplorerWindow]::Show($hwnd, $window.Visible)
if ($select) {
  $view = $window.Document
  $item = $view.Folder.ParseName([IO.Path]::GetFileName($target))
  if (!$item) { throw 'Explorer cannot find the file to select' }
  $view.SelectItem($item, 29) # SELECT | DESELECTOTHERS | ENSUREVISIBLE | FOCUSED
}
# Explorer runs on a different UI thread and may activate after SetForegroundWindow returns.
for ($i = 0; $i -lt 5; $i++) {
  [ExplorerWindow]::Focus($hwnd)
  Start-Sleep -Milliseconds 75
  if ([ExplorerWindow]::IsForeground($hwnd)) { exit 0 }
}
throw 'Explorer could not take focus'
`;
const args = [
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle',
  'Hidden',
  '-EncodedCommand',
  Buffer.from(script, 'utf16le').toString('base64'),
];

export function revealWindows(path: string, select: boolean) {
  return new Promise<void>((resolve, reject) => {
    const command = 'powershell.exe';
    launchLogged(command, [...args.slice(0, -1), '[固定 Explorer 腳本]'], () =>
      execFile(
        command,
        args,
        {
          windowsHide: true,
          timeout: 12000,
          env: { ...process.env, SAKKAN_REVEAL_PATH: path, SAKKAN_REVEAL_SELECT: select ? '1' : '0' },
        },
        (error) => (error ? reject(error) : resolve()),
      ),
    );
  });
}
