// Show the shell picker with a topmost owner, even though its PowerShell host has no visible window.
export const windowsPicker = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Windows.Forms;
using System.Runtime.InteropServices;
[ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class FileOpenDialog {}
[ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileOpenDialog {
  [PreserveSig] int Show(IntPtr owner);
  void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
  void SetOptions(uint flags); void GetOptions(out uint flags);
  void SetDefaultFolder(); void SetFolder(); void GetFolder(); void GetCurrentSelection();
  void SetFileName(); void GetFileName(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
  void SetOkButtonLabel(); void SetFileNameLabel(); void GetResult(out IShellItem item);
}
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem {
  void BindToHandler(); void GetParent(); void GetDisplayName(uint kind, out IntPtr value);
}
public static class FolderDialog {
  public static string Pick() {
    var dialog = (IFileOpenDialog)new FileOpenDialog();
    try {
      uint flags; dialog.GetOptions(out flags);
      dialog.SetOptions(flags | 0x20u | 0x40u | 0x800u); // PICKFOLDERS, FORCEFILESYSTEM, PATHMUSTEXIST
      using (var owner = new Form { TopMost = true, ShowInTaskbar = false, Opacity = 0, Width = 1, Height = 1 }) {
        owner.Show(); owner.Activate();
        int hr = dialog.Show(owner.Handle);
        if (hr == unchecked((int)0x800704C7)) return null;
        Marshal.ThrowExceptionForHR(hr);
        IShellItem item; dialog.GetResult(out item);
        try {
          IntPtr path; item.GetDisplayName(0x80058000, out path);
          try { return Marshal.PtrToStringUni(path); } finally { Marshal.FreeCoTaskMem(path); }
        } finally { Marshal.ReleaseComObject(item); }
      }
    } finally { Marshal.ReleaseComObject(dialog); }
  }
}
'@
[Console]::Write([FolderDialog]::Pick())
`;
