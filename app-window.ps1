# Docket's own window on Windows, and the app ID (System.AppUserModel.ID) that ties it to Docket's taskbar pin (#1335).
# Functions only, for dot-sourcing (open-docket.ps1, install-windows.ps1, and Docket's own check of how it starts).
#
# open-docket.ps1 opens Docket with the default browser's --app when it is Chrome, Edge, Brave or Vivaldi. Windows
# groups a window under a taskbar pin by app ID, and Chromium gives an --app window
#   <the browser's base app ID>.<host>_<path>
# plus .<user data folder>.<profile folder> (letters, digits and dots only) outside the Default profile: Brave's
# Default profile gives "Brave.localhost_/", Chrome's "Profile 1" gives "Chrome.localhost_/.UserData.Profile1". The
# port is not part of it. The window itself has no relaunch command or icon, so pinning the open window saves a plain
# browser shortcut that opens the bare browser. The Start menu Docket.lnk carries the same ID instead, so a Pin to
# taskbar from Start shows Docket's icon, starts Docket when it is not running, and holds the open window.
# The base app ID is the browser's own Start menu shortcut's, less the per-user suffix (a dot and 26 base32 letters)
# a per-user install adds there and not to --app windows; Chrome, MSEdge, Brave or Vivaldi when there is none.
# The profile is Default when the browser has one, else the one it used last, and open-docket.ps1 passes it with
# --profile-directory, so the window never lands in another profile with another ID.

$DocketAppBrowsers = @{ 'chrome.exe' = 'Chrome'; 'msedge.exe' = 'MSEdge'; 'brave.exe' = 'Brave'; 'vivaldi.exe' = 'Vivaldi' }

# The program in a registry command line: "C:\path\brave.exe" --single-argument %1 gives C:\path\brave.exe.
function ExeOf($cmd) {
  if ($cmd -match '^\s*"([^"]+)"') { return $Matches[1] }
  if ($cmd -match '^\s*(\S+?\.exe)') { return $Matches[1] }
}
# The default browser, when it is one that opens --app windows; $null for any other.
function DocketAppBrowser {
  try {
    $prog = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction Stop).ProgId
    $exe = ExeOf (Get-ItemProperty "Registry::HKEY_CLASSES_ROOT\$prog\shell\open\command" -ErrorAction Stop).'(default)'
  } catch { return $null }
  if ($exe -and (Test-Path -LiteralPath $exe) -and $DocketAppBrowsers.ContainsKey((Split-Path $exe -Leaf).ToLower())) { $exe }
}
function BrowserBaseId($exe) {
  $shell = New-Object -ComObject Shell.Application; $w = New-Object -ComObject WScript.Shell
  foreach ($d in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')) {
    foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter *.lnk -ErrorAction SilentlyContinue)) {
      try {
        if ($w.CreateShortcut($f.FullName).TargetPath -ne $exe) { continue }
        $id = [string]$shell.Namespace($f.DirectoryName).ParseName($f.Name).ExtendedProperty('System.AppUserModel.ID')
        if ($id -and $id -notmatch 'localhost_') { return $id -replace '\.[A-Z2-7]{26}$', '' }
      } catch {}
    }
  }
  $DocketAppBrowsers[(Split-Path $exe -Leaf).ToLower()]
}
# The browser's User Data folder: <its folder under Program Files or AppData\Local>\User Data, in AppData\Local
# (C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe: ...\Local\BraveSoftware\Brave-Browser\User Data).
function BrowserUserData($exe) {
  $app = Split-Path (Split-Path $exe)
  foreach ($root in $env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) {
    if ($root -and $app.StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
      return Join-Path (Join-Path $env:LOCALAPPDATA $app.Substring($root.TrimEnd('\').Length + 1)) 'User Data'
    }
  }
}
function BrowserProfile($userData) {
  if (-not $userData -or (Test-Path -LiteralPath (Join-Path $userData 'Default'))) { return 'Default' }
  try { $p = (Get-Content -LiteralPath (Join-Path $userData 'Local State') -Raw | ConvertFrom-Json).profile.last_used; if ($p) { return [string]$p } } catch {}
  'Default'
}
# The app ID an --app window gets, from the parts above (a test runs it with made-up parts).
function AppWindowId($baseId, $userData, $prof) {
  $id = "$baseId.localhost_/"
  if ($prof -and $prof -ne 'Default') { $id += '.' + (((Split-Path $userData -Leaf) + '.' + $prof) -replace '[^A-Za-z0-9.]', '') }
  $id -replace ' ', '_'
}
# Docket's window: Browser (its program, or $null for a plain tab in another browser), Profile and Id ('' with no --app).
function DocketWindow {
  $exe = DocketAppBrowser
  if (-not $exe) { return [pscustomobject]@{ Browser = $null; Profile = $null; Id = '' } }
  $data = BrowserUserData $exe; $prof = BrowserProfile $data
  [pscustomobject]@{ Browser = $exe; Profile = $prof; Id = AppWindowId (BrowserBaseId $exe) $data $prof }
}

# Gives a shortcut an app ID ('' clears it). Windows keeps it in the .lnk's property store, which WScript.Shell cannot reach.
function Set-ShortcutAppId([string]$Path, [string]$Id) {
  if (-not ('DocketLnk' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DocketLnk {
  [StructLayout(LayoutKind.Sequential, Pack = 4)] public struct PropertyKey { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit)] public struct PropVariant {
    [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; [FieldOffset(16)] public IntPtr pad; // 24 bytes, as on 64-bit Windows
  }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out uint c); void GetAt(uint i, out PropertyKey k); void GetValue(ref PropertyKey k, out PropVariant v);
    void SetValue(ref PropertyKey k, ref PropVariant v); void Commit();
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHGetPropertyStoreFromParsingName(string path, IntPtr bc, int flags, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
  public static void SetAppId(string path, string id) {
    Guid iid = typeof(IPropertyStore).GUID; IPropertyStore store;
    SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 2 /* GPS_READWRITE */, ref iid, out store);
    try {
      PropertyKey key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 }; // System.AppUserModel.ID
      PropVariant v = new PropVariant();
      if (!string.IsNullOrEmpty(id)) { v.vt = 31 /* VT_LPWSTR */; v.p = Marshal.StringToCoTaskMemUni(id); }
      try { store.SetValue(ref key, ref v); store.Commit(); } finally { PropVariantClear(ref v); }
    } finally { Marshal.ReleaseComObject(store); }
  }
}
'@
  }
  [DocketLnk]::SetAppId($Path, $Id)
}
# The app ID a shortcut carries ('' for none).
function Get-ShortcutAppId([string]$Path) {
  try { [string](New-Object -ComObject Shell.Application).Namespace((Split-Path $Path)).ParseName((Split-Path $Path -Leaf)).ExtendedProperty('System.AppUserModel.ID') } catch { '' }
}
