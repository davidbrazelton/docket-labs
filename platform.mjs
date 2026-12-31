// What differs between Windows and macOS: showing a file, opening a terminal, finding file paths in a
// session's text, where installed programs live, and the example folders in error messages. Each takes the
// platform, so the tests can try every one on any computer. Linux gets the macOS answers, with xdg-open.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CLEARED } from './company-env.mjs';

// The program that opens a file in its default program (how 'open') or shows it in its folder (how 'folder').
// Windows: explorer.exe, whose /select, takes the path in quotes as one argument. macOS: open, or open -R to
// show it in Finder. Linux has no "show in folder", so it opens the folder.
export function openCommand(file, how, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [how === 'folder' ? `/select,"${file}"` : `"${file}"`], opts: { windowsVerbatimArguments: true } };
  if (platform === 'darwin') return { cmd: 'open', args: how === 'folder' ? ['-R', file] : [file], opts: {} };
  return { cmd: 'xdg-open', args: [how === 'folder' ? path.posix.dirname(file) : file], opts: {} };
}

// The person's Downloads folder, where a copy of a remote desk's file is saved (#1232), under Docket\<desk>.
// Windows: %USERPROFILE%\Downloads (a Downloads folder moved elsewhere is not followed). macOS and Linux: ~/Downloads.
export function downloadsFolder({ platform = process.platform, home, env = process.env }) {
  if (platform === 'win32') return path.win32.join(env.USERPROFILE || home, 'Downloads');
  return path.posix.join(home, 'Downloads');
}

// The per-user folder for Docket's throwaway files that must not sit in Docket's folder or its data, such as the
// private browser's snapshots and screenshots (#1284): a session's tool writing into Docket's data looks to Claude
// Code's Auto mode like one tampering with its overseer. Windows: %LOCALAPPDATA%\Docket. macOS: ~/Library/Caches/Docket.
// Linux: $XDG_CACHE_HOME/docket, or ~/.cache/docket.
export function userCacheFolder({ platform = process.platform, home, env = process.env }) {
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA || path.win32.join(env.USERPROFILE || home, 'AppData', 'Local'), 'Docket');
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'Docket');
  return path.posix.join(env.XDG_CACHE_HOME || path.posix.join(home, '.cache'), 'docket');
}

// The program that opens a web address in the default browser. Windows: rundll32's FileProtocolHandler, which takes the
// address as it is (explorer.exe and start both mangle an address with & in it). macOS: open. Linux: xdg-open.
export function urlOpenCommand(url, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], opts: {} };
  return { cmd: platform === 'darwin' ? 'open' : 'xdg-open', args: [url], opts: {} };
}

// The browsers a desk can open its links in (#1862), where each is installed and where it keeps its profiles: a
// Chromium browser's User Data folder (its Local State file lists the profiles), Firefox's profiles.ini. Windows looks in
// both Program Files and the per-user folder; macOS in /Applications. Other systems have none: links go to xdg-open.
export function linkBrowserPlaces(platform = process.platform, env = process.env, home = '') {
  if (platform === 'win32') {
    const w = path.win32, local = env.LOCALAPPDATA || w.join(home, 'AppData', 'Local'), roaming = env.APPDATA || w.join(home, 'AppData', 'Roaming');
    const progs = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', local];
    const at = (rel) => progs.map((p) => w.join(p, rel));
    return [
      { id: 'chrome', name: 'Chrome', kind: 'chromium', exes: at('Google\\Chrome\\Application\\chrome.exe'), data: w.join(local, 'Google', 'Chrome', 'User Data') },
      { id: 'edge', name: 'Edge', kind: 'chromium', exes: at('Microsoft\\Edge\\Application\\msedge.exe'), data: w.join(local, 'Microsoft', 'Edge', 'User Data') },
      { id: 'brave', name: 'Brave', kind: 'chromium', exes: at('BraveSoftware\\Brave-Browser\\Application\\brave.exe'), data: w.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { id: 'vivaldi', name: 'Vivaldi', kind: 'chromium', exes: at('Vivaldi\\Application\\vivaldi.exe'), data: w.join(local, 'Vivaldi', 'User Data') },
      { id: 'firefox', name: 'Firefox', kind: 'firefox', exes: at('Mozilla Firefox\\firefox.exe'), data: w.join(roaming, 'Mozilla', 'Firefox', 'profiles.ini') },
    ];
  }
  if (platform === 'darwin') {
    const p = path.posix, sup = p.join(home, 'Library', 'Application Support');
    return [
      { id: 'chrome', name: 'Chrome', kind: 'chromium', exes: ['/Applications/Google Chrome.app'], data: p.join(sup, 'Google', 'Chrome') },
      { id: 'edge', name: 'Edge', kind: 'chromium', exes: ['/Applications/Microsoft Edge.app'], data: p.join(sup, 'Microsoft Edge') },
      { id: 'brave', name: 'Brave', kind: 'chromium', exes: ['/Applications/Brave Browser.app'], data: p.join(sup, 'BraveSoftware', 'Brave-Browser') },
      { id: 'vivaldi', name: 'Vivaldi', kind: 'chromium', exes: ['/Applications/Vivaldi.app'], data: p.join(sup, 'Vivaldi') },
      { id: 'firefox', name: 'Firefox', kind: 'firefox', exes: ['/Applications/Firefox.app'], data: p.join(sup, 'Firefox', 'profiles.ini') },
    ];
  }
  return [];
}

// Opens a web address in one browser profile (#1862). exe: the program (Windows) or the .app (macOS); kind: chromium
// takes the profile's folder name, Firefox its profile name. The address goes last and must be http(s), checked by the
// caller, so it can never be read as a switch. macOS: open -na hands the switches to the running browser.
export function linkOpenCommand(url, { exe, kind, profile }, platform = process.platform) {
  const args = kind === 'firefox' ? ['-P', profile, '-new-tab', url] : [`--profile-directory=${profile}`, url];
  if (platform === 'darwin') return { cmd: 'open', args: ['-na', exe, '--args', ...args], opts: {} };
  return { cmd: exe, args, opts: {} };
}

// The setup wizard's install lines for each program it needs (claude, the AWS CLI, grok, codex): shown to paste in the
// shell, and run by Install for me (#1815). index.html's OS.install has the same lines (test/install-command.test.mjs).
export const INSTALL_LINES = {
  win32: {
    claude: 'irm https://claude.ai/install.ps1 | iex',
    aws: 'winget install -e --id Amazon.AWSCLI',
    grok: 'irm https://x.ai/cli/install.ps1 | iex',
    codex: 'winget install -e --id OpenAI.Codex',
  },
  darwin: {
    claude: 'curl -fsSL https://claude.ai/install.sh | bash',
    aws: 'curl "https://awscli.amazonaws.com/AWSCLIV2.pkg" -o AWSCLIV2.pkg && sudo installer -pkg AWSCLIV2.pkg -target /',
    grok: 'curl -fsSL https://x.ai/cli/install.sh | bash',
    codex: 'npm install -g @openai/codex',
  },
};
// Install for me (#1815): the same line, run by the app with no window and nothing to answer (winget told to accept its
// agreements). null where it cannot run that way: the AWS CLI on a Mac, whose installer needs sudo's password.
export function installCommand({ platform = process.platform, tool }) {
  const win = platform === 'win32', line = (win ? INSTALL_LINES.win32 : INSTALL_LINES.darwin)[tool];
  if (!line || (!win && /\bsudo\b/.test(line))) return null;
  if (!win) return { cmd: '/bin/bash', args: ['-lc', line] };
  const run = /^winget /.test(line) ? `${line} --silent --accept-source-agreements --accept-package-agreements --disable-interactivity` : line;
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', run] };
}
// Where an installer puts a program that may not be on the PATH Docket started with.
// WinGet\Links is where winget puts a program like Codex (winget install OpenAI.Codex): under LOCALAPPDATA for the
// person, under Program Files from an admin shell or --scope machine (#1706). AppData\Roaming\npm is where
// npm install -g puts one, which is on no PATH when Node.js came with Docket-Setup.exe rather than its own installer.
// Homebrew uses /opt/homebrew/bin on Apple silicon and /usr/local/bin on Intel, and a launchd start has neither on its PATH.
export function toolFolders({ platform = process.platform, home, env = process.env }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (platform !== 'win32') return [p.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return [p.join(home, '.local', 'bin'), p.join(env.ProgramFiles || 'C:\\Program Files', 'Amazon', 'AWSCLIV2'),
    ...(env.LOCALAPPDATA ? [p.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
    p.join(env.ProgramFiles || 'C:\\Program Files', 'WinGet', 'Links'),
    ...(env.APPDATA ? [p.join(env.APPDATA, 'npm')] : [])];
}
// Where winget unpacks a portable program, one folder per package (OpenAI.Codex_<source>): for the person, and for the
// computer (--scope machine). Without Developer Mode winget may make no link in WinGet\Links at all (#1706). None elsewhere.
export function wingetPackageFolders({ platform = process.platform, env = process.env }) {
  if (platform !== 'win32') return [];
  return [...(env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages')] : []),
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'WinGet', 'Packages')];
}

// A full file path with an extension, as written in a session's text. Windows: a drive letter (C:\… or C:/…).
// Elsewhere: a path from / (/Users/…, /tmp/…), not the tail of a web address or of a relative path.
const END = String.raw`\.[A-Za-z0-9]{1,5}(?=[\s"'\x60<>|),;:\]]|\.(?:\s|$)|$)`;
const WIN_PATH_RE = new RegExp(String.raw`[A-Za-z]:[\\/][^\s"'\x60<>|*?\r\n]+?` + END, 'g');
const POSIX_PATH_RE = new RegExp(String.raw`(?<![\w.:/~\\-])\/[^\s"'\x60<>|*?\r\n]+?` + END, 'g');
export const pathRe = (platform = process.platform) => platform === 'win32' ? WIN_PATH_RE : POSIX_PATH_RE;
// A path written relative to a folder (#1459): docs/setup/README.md, README.md, ./docs/a.md, docs\a.md. Not the tail
// of a full path or of a web address: nothing may come right before it that a path or an address would have.
const REL_PATH_RE = new RegExp(String.raw`(?<![\w.:/~\\@%-])(?:\.{1,2}[\\/])?(?:[\w.-]+[\\/])*[\w-][\w.-]*?` + END, 'g');
export const relPathRe = () => REL_PATH_RE;
// The full path a relative one names: the first of the folders it is inside and exists in, or null (#1459).
export function resolveRel(ref, folders, exists, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  for (const f of folders) {
    const full = p.resolve(f, ref);
    if (fileKey(full, platform).startsWith(fileKey(p.join(f, p.sep), platform)) && exists(full)) return full;
  }
  return null;
}
// A Git Bash path (/c/Projects/x) as Windows writes it (C:\Projects\x); anything else as it is.
const nativePath = (d, platform) => platform === 'win32' ? d.replace(/^\/([A-Za-z])(?=\/|$)/, (_, l) => l.toUpperCase() + ':').replace(/\//g, '\\') : d;
// The git worktrees a command adds (git worktree add [-b name] <path> ...), each with the folder it belongs to (#1459):
// where the command ran (after a cd <dir>, or git -C <dir>), else the session's folder.
export function worktreeAdds(command, cwd, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const unq = (t) => nativePath(t.replace(/^(["'])(.*)\1$/, '$2'), platform);
  const out = [];
  let dir = cwd;
  for (const part of String(command || '').split(/&&|\|\||;|\r?\n/)) {
    const words = part.trim().match(/"[^"]*"|'[^']*'|\S+/g) || [];
    if (/^(cd|Set-Location|pushd)$/i.test(words[0] || '') && words[1]) { dir = p.resolve(dir, unq(words[1])); continue; }
    const g = words.indexOf('git');
    if (g < 0) continue;
    let i = g + 1, at = dir;
    if (words[i] === '-C' && words[i + 1]) { at = p.resolve(dir, unq(words[i + 1])); i += 2; }
    if (words[i] !== 'worktree' || words[i + 1] !== 'add') continue;
    for (i += 2; i < words.length; i++) {
      if (/^-[bB]$|^--reason$/.test(words[i])) { i++; continue; }
      if (words[i].startsWith('-')) continue;
      out.push({ root: p.resolve(at, unq(words[i])), main: at });
      break;
    }
  }
  return out;
}
// The worktree a file is in and the folder it belongs to (#1459): from the worktrees a session added, or Claude Code's
// own <repo>/.claude/worktrees/<name>. rel is the file's path inside it, the same in the folder the work merged into.
export function worktreeOf(file, adds, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix, n = p.normalize(file), key = fileKey(n, platform);
  for (const w of adds) {
    const r = fileKey(p.join(w.root, p.sep), platform);
    if (key.startsWith(r)) return { root: w.root, main: w.main, rel: n.slice(r.length) };
  }
  const m = n.match(/^(.*?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+(?=[\\/])/);
  return m ? { root: m[0], main: m[1], rel: n.slice(m[0].length + 1) } : null;
}
// Claude Code's scratch space (#1459): its home folders and the temp folder, each in every form it is written in. On
// Windows os.tmpdir() can be an 8.3 short path (C:\Users\PAT~1.LEE\...) while Claude Code's tools write the long one,
// so the server passes both. A session's scratchpad (<temp>\claude\<project>\<session id>\scratchpad) counts wherever it is.
const SCRATCHPAD = /[\\/]claude(?:-\d+)?[\\/][^\\/]+[\\/][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[\\/]scratchpad(?:[\\/]|$)/i;
export function scratchRoots(folders, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return [...new Set(folders.filter(Boolean).map((f) => fileKey(p.join(p.resolve(f), p.sep), platform)))];
}
export const isScratchPath = (file, roots, platform = process.platform) => {
  const key = fileKey(file, platform);
  return roots.some((r) => key.startsWith(r)) || SCRATCHPAD.test(file);
};

// Where an @path line in a CLAUDE.md points (#1021): ~/ from the home folder, anything else from the importing file's
// folder. On Windows a path from \ or / with no drive letter (@/Acme/x.md) is on the importing file's drive.
export function importTarget(ref, fromFile, { home = '', platform = process.platform } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (/^~[\\/]/.test(ref)) return p.join(home, ref.slice(2));
  return p.resolve(p.dirname(fromFile), ref);
}
// One key per file however it is written: Windows and macOS ignore letter case in paths.
export const fileKey = (f, platform = process.platform) => {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const n = p.normalize(f);
  return platform === 'win32' || platform === 'darwin' ? n.toLowerCase() : n;
};
// Whether a path given by a tool (Write, present_file) is a full one on this platform.
export const isFullPath = (p, platform = process.platform) =>
  typeof p === 'string' && (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(p) : p.startsWith('/'));

// What the present_file tool tells a session: where the user can show a file, and what a full path is here.
export function presentFileText(platform = process.platform) {
  const where = platform === 'win32' ? 'show it in File Explorer' : platform === 'darwin' ? 'show it in Finder' : 'show its folder';
  return `Show the user files you produced. They appear in the portal's Files list for this session and as a card in the chat, where the user can open each one or ${where}. `
    + (platform === 'win32' ? 'Use full Windows paths.' : 'Use full paths, starting with /.');
}

// An example folder for an error message: C:\Work\… on Windows, ~/Work/… (written out) elsewhere.
export function exampleFolder(platform, home, ...parts) {
  return platform === 'win32' ? path.win32.join('C:\\Work', ...parts) : path.posix.join(home || '/Users/you', 'Work', ...parts);
}

// A terminal clears the variables whose names start as CLEARED says (company-env.mjs): Claude's, Codex's and Grok's
// own, and Docket's, which would make its hooks act as if a claude run in the terminal were a Docket session.

// The zsh script a macOS terminal runs: it clears Claude's own variables, sets the company's sign-ins (vars: name ->
// value, or empty to unset), goes to the folder and prints what it is. Terminal.app opens a .command file as a
// script in a new window (so does iTerm2, macTerminalOpen); the script deletes itself once read, and then leaves the
// login shell ($SHELL: zsh, or bash for someone who chose it) open. run: { exe, args }, an AI program to start first
//; its Ctrl+C does not end the script, so the shell is still left open when it exits. admin (Run as root, #1502): the
// program and the shell left open run through sudo, which asks for the password once; -E keeps the company's
// variables, which sudo would otherwise drop (an admin's sudoers rule of ALL allows it). command (Run in Terminal on
// a code block, #1543): shell lines to run before the shell is left open, shown first. They run at once: the login
// shell that is left open is a new one, so nothing can be typed at its prompt for you. Run in this zsh with eval, so
// a cd in them still holds in the shell left open; as root, in a zsh of its own through sudo.
export function macTerminalScript({ dir, vars, name, note, run, admin, command }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const su = admin ? 'sudo -E ' : '';
  const cmd = command && String(command).replace(/\r\n?/g, '\n');
  return [
    '#!/bin/zsh',
    'rm -f "$0"',
    `for v in ${'${'}(k)parameters[(I)(${CLEARED.join('|')})*]}; do unset $v; done`,
    ...Object.entries(vars).map(([k, v]) => v ? `export ${k}=${q(v)}` : `unset ${k}`),
    `cd ${q(dir)} || exit 1`,
    `printf '\\033]0;%s\\007' ${q('Docket · ' + name)}`,
    `print -P ${q('%F{8}' + note.replace(/%/g, '%%') + '%f')}`,
    ...(admin ? [`print -P ${q('%F{8}As root: sudo asks for your password.%f')}`] : []),
    ...(run ? [`trap : INT; ${su}${[run.exe, ...(run.args || [])].map(q).join(' ')}; trap - INT`] : []),
    ...(cmd ? [`print -r -- ${q(cmd.split('\n').map((l) => '$ ' + l).join('\n'))}`,
      `trap : INT; ${admin ? `sudo -E /bin/zsh -c ${q(cmd)}` : `eval ${q(cmd)}`}; trap - INT`] : []),
    admin ? 'exec sudo -E -s' : 'exec "${SHELL:-/bin/zsh}" -l',
    '',
  ].join('\n');
}

// The Terminal menu's Run as Administrator, in the platform's words (#1502).
export const terminalAdminLabel = (platform = process.platform) => platform === 'win32' ? 'Run as Administrator' : 'Run as root (sudo)';

// How a Mac opens that script: Terminal or iTerm2 opens a .command file in a new window. Linux: x-terminal-emulator.
export function macTerminalOpen(shell, file, platform = process.platform) {
  if (platform === 'darwin') return { cmd: 'open', args: ['-a', shell === 'iterm' ? 'iTerm' : 'Terminal', file] };
  return { cmd: 'x-terminal-emulator', args: ['-e', file] };
}

// The terminals Docket can open, as [{ id, name }], the first being the default; found says which optional
// ones are installed here. Windows: Windows PowerShell 5, PowerShell 7 (pwsh) when installed, which reads its own
// profile (Documents\PowerShell) where 5 reads Documents\WindowsPowerShell, and Command Prompt. macOS: Terminal
// and, when installed, iTerm2, each running the login shell. Linux: whatever x-terminal-emulator is.
export function terminalShells(platform = process.platform, found = {}) {
  if (platform === 'win32') return [{ id: 'powershell', name: 'Windows PowerShell 5' }, ...(found.pwsh ? [{ id: 'pwsh', name: 'PowerShell 7' }] : []), { id: 'cmd', name: 'Command Prompt' }];
  if (platform === 'darwin') return [{ id: 'terminal', name: 'Terminal' }, ...(found.iterm ? [{ id: 'iterm', name: 'iTerm2' }] : [])];
  return [{ id: 'terminal', name: 'Terminal' }];
}

// The file names a program can have in a folder on the PATH: name.exe, or name.cmd as npm installs it, on Windows;
// the bare name elsewhere.
export const exeNames = (name, platform = process.platform) => platform === 'win32' ? [name + '.exe', name + '.cmd'] : [name];

// What brings a Windows terminal to the front, in PowerShell, for the window titled $t. Windows keeps a window that
// a background program (Docket) opens behind the one in use, so the window is found by a one-off title and comes
// forward by borrowing the front window's input.
const FRONT_API = `$w = Add-Type -PassThru -Name Front -Namespace Docket -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);'`;
const FRONT_RAISE = `if ($h -ne [IntPtr]::Zero) { $a = $w::GetCurrentThreadId(); $b = $w::GetWindowThreadProcessId($w::GetForegroundWindow(), [IntPtr]::Zero); [void]$w::AttachThreadInput($a, $b, $true); [void]$w::SetForegroundWindow($h); [void]$w::AttachThreadInput($a, $b, $false) }`;
const FRONT_PS = [
  `try { ${FRONT_API}`,
  // [NullString]::Value, because PowerShell passes $null to a string as '', which matches no window;
  // and an empty handle is true in PowerShell, so it is compared with Zero.
  `  for ($i = 0; $i -lt 30 -and ($h = $w::FindWindow([NullString]::Value, $t)) -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 100 }`,
  `  ${FRONT_RAISE} } catch {}`,
];

// Opens a folder in the file manager and brings its window to the front. On Windows, explorer.exe started
// by Docket opens the folder behind the window in use, or reuses a window already showing it and leaves that
// behind, so a PowerShell opens it and then raises its window: the folder's window is found through
// Shell.Application (a new one if one appears within a second or so, else the one already open) and un-minimized.
// Borrowing the front window's input, as FRONT_PS does for a terminal, is not enough from a hidden PowerShell that
// Docket starts: Windows lets it take the front only once it has sent the last input, so it first moves the mouse
// by nothing (no key, which could leave the browser's menu selected). Not detached: a PowerShell started with no
// console at all runs nothing. Elsewhere it is openCommand's open.
export function folderOpenCommand(dir, platform = process.platform) {
  if (platform !== 'win32') return openCommand(dir, 'open', platform);
  const script = [
    `$p = ${psq(dir)}; $d = $p.TrimEnd('\\')`,
    `$s = New-Object -ComObject Shell.Application`,
    `$f = { @($s.Windows() | ForEach-Object { try { if ($_.Document.Folder.Self.Path.TrimEnd('\\') -eq $d) { [IntPtr][long]$_.HWND } } catch {} }) }`,
    `$old = & $f`,
    `& explorer.exe $p`,
    `try { ${FRONT_API}`,
    `  $h = [IntPtr]::Zero`,
    `  for ($i = 0; $i -lt 50 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 100; $now = & $f; $new = @($now | Where-Object { $old -notcontains $_ }); if ($new.Count) { $h = $new[0] } elseif ($i -ge 12 -and $now.Count) { $h = $now[0] } }`,
    `  if ($h -ne [IntPtr]::Zero -and $w::IsIconic($h)) { [void]$w::ShowWindow($h, 9) }`,
    `  $w::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)`,
    `  ${FRONT_RAISE} } catch {}`,
  ].join('\n');
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(script)], opts: { windowsHide: true, detached: false } };
}
const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
const encodePs = (script) => Buffer.from(script, 'utf16le').toString('base64');

// The PowerShell (5 or 7) a Windows terminal runs: it clears Claude's own variables, sets the company's sign-ins
// (vars: name -> value, or empty to unset), goes to the folder, comes to the front and says what it is, then starts
// run ({ exe, args }, an AI program) if given. -NoExit keeps the shell open after it. command (Run in Terminal on a code
// block, #1543): shell lines typed in at the first prompt, not run, for you to read and press Enter; PSReadLine puts
// them there when it first waits for a key (PowerShell.OnIdle), several lines as one multi-line entry. Without
// PSReadLine (a screen reader turns it off in PowerShell 5) they go on the clipboard instead.
const TYPED_NOTE = 'Run in Terminal: the command is typed in below. Read it, then press Enter to run it.';
export function psTerminalScript({ dir, vars, name, note, run, command }) {
  const cmd = command && String(command).replace(/\r\n?/g, '\n');
  return [
    `Get-ChildItem env: | Where-Object Name -match '^(${CLEARED.join('|')})' | ForEach-Object { Remove-Item ('env:' + $_.Name) -ErrorAction SilentlyContinue }`,
    ...Object.entries(vars).map(([k, v]) => v ? `$env:${k} = ${psq(v)}` : `Remove-Item env:${k} -ErrorAction SilentlyContinue`),
    `Set-Location -LiteralPath ${psq(dir)}`,
    `$t = 'Docket ' + [guid]::NewGuid(); $Host.UI.RawUI.WindowTitle = $t`,
    ...FRONT_PS,
    `$Host.UI.RawUI.WindowTitle = ${psq('Docket · ' + name)}`,
    `Remove-Variable t, w, h, a, b, i -ErrorAction SilentlyContinue`,
    `Write-Host ${psq(note)} -ForegroundColor DarkGray`,
    ...(run ? [`& ${[run.exe, ...(run.args || [])].map(psq).join(' ')}`] : []),
    ...(cmd ? [`if (Get-Module -ListAvailable PSReadLine) { Write-Host ${psq(TYPED_NOTE)} -ForegroundColor DarkGray; $null = Register-EngineEvent -SourceIdentifier PowerShell.OnIdle -MaxTriggerCount 1 -Action { [Microsoft.PowerShell.PSConsoleReadLine]::Insert(${psq(cmd)}) } }`
      + ` else { Set-Clipboard -Value ${psq(cmd)}; Write-Host 'Run in Terminal: the command is on the clipboard. Paste it with a right-click, then press Enter.' -ForegroundColor DarkGray }`] : []),
  ].join('\n');
}

// What types text at a Windows console's prompt, in PowerShell: [Docket.Keys]::Type(text) puts a key press for each
// character in the console's input, which the shell reading it next (cmd, once its batch file ends) takes as typed.
const TYPE_PS = `Add-Type -Name Keys -Namespace Docket -MemberDefinition '[StructLayout(LayoutKind.Explicit, Size = 20, CharSet = CharSet.Unicode)] public struct Rec { [FieldOffset(0)] public ushort Type; [FieldOffset(4)] public int Down; [FieldOffset(8)] public ushort Repeat; [FieldOffset(14)] public char Ch; } [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr p, uint c, uint f, IntPtr t); [DllImport("kernel32.dll")] static extern bool WriteConsoleInputW(IntPtr h, Rec[] r, uint n, out uint w); public static bool Type(string s) { IntPtr h = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); var r = new Rec[s.Length * 2]; for (int i = 0; i < s.Length; i++) { r[2 * i].Type = 1; r[2 * i].Down = 1; r[2 * i].Repeat = 1; r[2 * i].Ch = s[i]; r[2 * i + 1] = r[2 * i]; r[2 * i + 1].Down = 0; } uint w; return WriteConsoleInputW(h, r, (uint)r.Length, out w); }'`;

// The batch file a Command Prompt terminal runs: the same steps. cmd cannot bring its window forward, so a
// PowerShell in the same window does that part, for the one-off title tag. The file is read as UTF-8, for a folder
// or company name outside the code page, which is put back after; it deletes itself once run, and cmd /k leaves the
// prompt open. run ({ exe, args }, an AI program) starts on the same line as the deleting, after the batch file has
// ended, so its Ctrl+C does not ask "Terminate batch job?". command (Run in Terminal, #1543): shell lines that the same
// PowerShell types in (TYPE_PS) for the prompt cmd /k shows once the batch file ends, not run, for you to read and
// press Enter; cmd takes one line, so several are joined with &.
export function cmdTerminalScript({ dir, vars, name, note, tag, run, command }) {
  const pct = (s) => String(s).replace(/%/g, '%%');
  const bare = (s) => pct(s).replace(/[\^&|<>()]/g, '^$&'); // outside quotes, for title and echo
  const typed = command && String(command).split(/\r\n?|\n/).map((l) => l.trim()).filter(Boolean).join(' & ');
  return [
    '@echo off',
    `for /f "tokens=2 delims=:." %%c in ('chcp') do set "OLDCP=%%c"`,
    'chcp 65001 >nul',
    ...CLEARED.map((p) => `for /f "delims==" %%v in ('set ${p} 2^>nul') do set "%%v="`),
    ...Object.entries(vars).map(([k, v]) => `set "${k}=${v ? pct(v) : ''}"`),
    `cd /d "${pct(dir)}"`,
    `title ${tag}`,
    `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encodePs([`$t = ${psq(tag)}`, ...FRONT_PS, ...(typed ? [TYPE_PS, `$null = [Docket.Keys]::Type(${psq(typed)})`] : [])].join('\n'))}`,
    `title ${bare('Docket · ' + name)}`,
    `echo ${bare(note)}`,
    ...(typed ? [`echo ${bare(TYPED_NOTE)}`] : []),
    'chcp %OLDCP% >nul',
    'set "OLDCP="',
    '(goto) 2>nul & del "%~f0"' + (run ? ' & ' + [`"${pct(run.exe)}"`, ...(run.args || []).map((a) => /[\s&|<>^()]/.test(a) ? `"${pct(a)}"` : pct(a))].join(' ') : ''),
    '',
  ].join('\r\n');
}

// The command line, for cmd's start (run through `cmd.exe /d /c`), that opens a Windows terminal: shell 'cmd' runs
// the batch file (file); 'powershell' and 'pwsh' run the script as an encoded command, which keeps the folder name
// out of the command line. exe: where pwsh is, when it is not on the PATH. wt: Windows Terminal is installed. It may
// hand the window to a copy of itself already running, which does not pass the environment along, so each script
// sets it itself.
export function windowsTerminalCommand({ shell, script, file, exe, wt }) {
  const run = shell === 'cmd' ? `cmd.exe /k "${file}"`
    : `${shell === 'pwsh' ? (exe ? `"${exe}"` : 'pwsh.exe') : 'powershell.exe'} -NoLogo -NoExit -EncodedCommand ${encodePs(script)}`;
  return `start "" ${wt ? 'wt.exe -w new -d . ' : ''}${run}`;
}

// The same window as Administrator (#1502): a hidden PowerShell asks Windows for it with Start-Process -Verb RunAs, which
// shows the UAC prompt. An elevated window starts in System32 and takes no environment from Docket, so the folder is
// passed to Windows Terminal itself, and the scripts go there and set the variables as they always do. A folder ending
// in \ (a drive) gets a . so the \ does not escape the closing quote. Run with execFile, not through cmd.
export function windowsAdminCommand({ shell, script, file, exe, wt, dir }) {
  const [prog, args] = shell === 'cmd' ? ['cmd.exe', `/k "${file}"`]
    : [shell === 'pwsh' ? exe || 'pwsh.exe' : 'powershell.exe', `-NoLogo -NoExit -EncodedCommand ${encodePs(script)}`];
  const d = String(dir).replace(/\\$/, '\\.');
  const [run, list] = wt ? ['wt.exe', `-w new -d "${d}" ${/\s/.test(prog) ? `"${prog}"` : prog} ${args}`] : [prog, args];
  const ps = `Start-Process -FilePath ${psq(run)} -ArgumentList ${psq(list)} -WorkingDirectory ${psq(dir)} -Verb RunAs`;
  return { cmd: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps] }; // not encoded again: that would double its length
}

// Every running program with its parent, memory and the processor time it has used so far, for ☰ > Memory and disk
// and the gauges. Windows: one PowerShell call (WorkingSetSize is in bytes; KernelModeTime and
// UserModeTime in 100-nanosecond steps). macOS and Linux: ps, whose rss is in kilobytes, whose time is
// [[dd-]hh:]mm:ss[.ss], and whose last column is the program path, which may hold spaces ("Google Chrome for
// Testing Helper (Renderer)"). commands: each program's command line too, for the breakdown in the window (only
// while it is open: the lines are long and hold the sessions' settings, so they never leave the app). On a Mac
// that is a second ps in the same call, after a line of its own, since comm and args both may hold spaces.
export const PS_SPLIT = '--docket-args--';
export function processListCommand(platform = process.platform, { commands = false } = {}) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime${commands ? ',CommandLine' : ''} | ConvertTo-Json -Compress`] };
  if (commands) return { cmd: '/bin/sh', args: ['-c', `ps -axo pid=,ppid=,rss=,time=,comm= && echo ${PS_SPLIT} && ps -axww -o pid=,args=`] };
  return { cmd: 'ps', args: ['-axo', 'pid=,ppid=,rss=,time=,comm='] };
}
// ps's time column in seconds.
const psSeconds = (t) => {
  const [d, rest] = t.includes('-') ? t.split('-') : [0, t];
  return rest.split(':').reduce((a, x) => a * 60 + Number(x), 0) + Number(d) * 86400 || 0;
};
// The output of processListCommand as [{ pid, ppid, name, mem, cpu }]: name is the program's own name in lower
// case, without its folder or .exe; mem is in bytes; cpu is the processor time used so far, in seconds; cmd, only
// when the command lines were asked for, is the command line ('' where the system does not say).
export function parseProcessList(text, platform = process.platform) {
  const name = (s) => String(s || '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
  if (platform === 'win32') {
    let l; try { l = JSON.parse(text); } catch { return []; }
    return (Array.isArray(l) ? l : [l]).filter(Boolean)
      .map((p) => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), name: name(p.Name), mem: Number(p.WorkingSetSize) || 0,
        cpu: ((Number(p.KernelModeTime) || 0) + (Number(p.UserModeTime) || 0)) / 1e7, ...('CommandLine' in p ? { cmd: p.CommandLine || '' } : {}) }));
  }
  const [list, args] = String(text).split(new RegExp(`^${PS_SPLIT}\\r?$`, 'm'));
  const cmds = new Map();
  for (const line of String(args ?? '').split('\n')) { const m = line.match(/^\s*(\d+)\s(.*?)\s*$/); if (m) cmds.set(Number(m[1]), m[2].trim()); }
  return list.split('\n').map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+?)\s*$/)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), name: name(m[5]), mem: Number(m[3]) * 1024, cpu: psSeconds(m[4]),
      ...(args !== undefined ? { cmd: cmds.get(Number(m[1])) || '' } : {}) }));
}

// Memory the computer can hand out now, for the low-memory rest rule and the gauges (#1623). Windows and Linux: os.freemem(),
// which already counts it (null here: no command). macOS: os.freemem() counts only truly free pages, so a Mac that is fine
// often shows a few hundred MB; vm_stat's free + inactive + speculative + purgeable pages are what it can hand out.
export const availMemCommand = (platform = process.platform) => (platform === 'darwin' ? { cmd: 'vm_stat', args: [] } : null);
// vm_stat's output in bytes, at the page size its first line names; null when it does not say the page size or free pages.
export function parseVmStat(text) {
  const size = Number(String(text).match(/page size of (\d+) bytes/)?.[1]);
  const pages = (name) => Number(String(text).match(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm'))?.[1]);
  const free = pages('free');
  if (!size || !Number.isFinite(free)) return null;
  return ['inactive', 'speculative', 'purgeable'].reduce((a, n) => a + (pages(n) || 0), free) * size;
}

// The helper that hears the computer go to sleep, wake, or shut down: Node cannot hear these itself.
// Windows: a hidden PowerShell running power-watch.ps1 (SystemEvents), which writes to stdout. macOS:
// osascript running power-watch-mac.js (NSWorkspace), whose console.log writes to stderr. Elsewhere: none,
// and the clock check in server.mjs stands in. Each ends by itself when the Docket app (parentPid) is gone.
export function powerWatchCommand({ root, parentPid, platform = process.platform }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', p.join(root, 'power-watch.ps1'), '-ParentPid', String(parentPid)], stream: 'stdout' };
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-l', 'JavaScript', p.join(root, 'power-watch-mac.js'), String(parentPid)], stream: 'stderr' };
  return null;
}
// One line from the helper: 'sleep', 'wake', 'shutdown' (or 'ready' when it started), or null for anything else.
export function powerEvent(line) {
  const w = String(line).trim().toLowerCase();
  return ['sleep', 'wake', 'shutdown', 'ready'].includes(w) ? w : null;
}

// The helper that keeps the computer from sleeping while sessions work (#1491). The screen still locks and the
// display still turns off: only system sleep waits. Windows: a hidden PowerShell that asks for
// ES_CONTINUOUS | ES_SYSTEM_REQUIRED (SetThreadExecutionState, listed under SYSTEM in powercfg /requests), then waits
// on its stdin; when Docket closes that (release, or Docket gone, which closes it too) it clears the request and ends.
// macOS: caffeinate -i, which ends by itself when Docket (-w) is gone; release kills it. Elsewhere: none.
// release: 'stdin' (end its stdin) or 'kill'.
export const KEEP_AWAKE_PS = [
  "Add-Type -Namespace DocketAwake -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint esFlags);'",
  '[void][DocketAwake.Power]::SetThreadExecutionState([uint32]2147483649)', // 0x80000001: ES_CONTINUOUS | ES_SYSTEM_REQUIRED
  "[Console]::Out.WriteLine('ready')",
  'while ($null -ne [Console]::In.ReadLine()) {}',
  '[void][DocketAwake.Power]::SetThreadExecutionState([uint32]2147483648)', // 0x80000000: ES_CONTINUOUS, the request cleared
].join('\n');
export function keepAwakeCommand({ parentPid, platform = process.platform }) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-EncodedCommand', Buffer.from(KEEP_AWAKE_PS, 'utf16le').toString('base64')], release: 'stdin' };
  if (platform === 'darwin') return { cmd: 'caffeinate', args: ['-i', '-w', String(parentPid)], release: 'kill' };
  return null;
}

// Where LiteLLM's `lite` program is, for a gateway company that doesn't name it. Its installer puts it in
// %USERPROFILE%\.litellm-cli\Scripts\lite.exe on Windows; on a Mac uv puts it in ~/.local/bin/lite. Else the PATH.
// PORTAL_LITE_EXE names the tests' stand-in. exists: whether a file is there (fs.existsSync, or a stand-in in tests).
export function findLite({ platform = process.platform, home, env = process.env, exists }) {
  if (env.PORTAL_LITE_EXE) return env.PORTAL_LITE_EXE;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const spots = platform === 'win32' ? [p.join(env.USERPROFILE || home, '.litellm-cli', 'Scripts', 'lite.exe')] : [p.join(home, '.local', 'bin', 'lite'), '/opt/homebrew/bin/lite', '/usr/local/bin/lite'];
  return spots.find((f) => exists(f)) || (platform === 'win32' ? 'lite.exe' : 'lite');
}

// Where VS Code may be installed, first match wins. Windows: Code.exe itself, for the user's install, the
// one for every user, and beside a code.cmd on the PATH (its bin folder sits in the install folder); running
// Code.exe spares a trip through cmd, which mangles a folder name holding & or %. macOS: the app, opened with
// open -a. Linux: code on the PATH.
export function vsCodePaths({ platform = process.platform, home, env = process.env }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  if (platform === 'darwin') return [p.join('/Applications', 'Visual Studio Code.app'), ...(home ? [p.join(home, 'Applications', 'Visual Studio Code.app')] : [])];
  if (platform !== 'win32') return dirs.map((d) => p.join(d, 'code'));
  return [...(env.LOCALAPPDATA ? [p.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')] : []),
    p.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe'),
    ...dirs.filter((d) => p.basename(d).toLowerCase() === 'bin' && /code/i.test(d)).map((d) => p.join(p.dirname(d), 'Code.exe'))];
}
// The Visual Studio installer's own finder (Windows only): it prints the newest devenv.exe's full path.
export function vswhereCommand(env = process.env) {
  return { cmd: path.win32.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    args: ['-latest', '-property', 'productPath', '-utf8', '-nologo'] };
}
// What Visual Studio opens for a folder: its one solution (.sln or .slnx) at the top, or else the folder itself.
export function solutionIn(names) {
  const sln = names.filter((n) => /\.slnx?$/i.test(n));
  return sln.length === 1 ? sln[0] : null;
}
// The command that opens a folder (or, for Visual Studio, a solution) in an editor found by vsCodePaths or vswhere.
// The path is one argument; on a Mac, open -a starts the app on it.
export function editorCommand({ exe, target, platform = process.platform }) {
  if (platform === 'darwin') return { cmd: 'open', args: ['-a', exe, target] };
  return { cmd: exe, args: [target] };
}

// Sends files and folders to the Recycle Bin (Windows) or the Trash (macOS), never deleting them for good (the
// Undo of Bring in past sessions, and the recycle tool). Windows: one PowerShell call, with the paths inside the
// encoded script so no name can break the command line, that never shows a dialog. Each path is first renamed to a
// sibling name and back, which fails while any program has a file in it open or works in it (a session's folder);
// such a path is left alone and reported "locked". The rest go through SHFileOperation with FOF_ALLOWUNDO
// (Recycle Bin), FOF_NOCONFIRMATION, FOF_NOERRORUI and FOF_SILENT, plus FOF_WANTNUKEWARNING so nothing too big for
// the Recycle Bin is deleted for good without asking. A drive with no Recycle Bin (a network share, a removable
// drive) is reported "nobin". One line per path comes back, "<status>\t<path>": parseTrashOutput reads them.
// macOS: Finder, which asks once for permission to be driven; the paths are osascript's arguments. Linux: gio trash.
const RECYCLE_PS = [
  '$ErrorActionPreference = "Stop"',
  "Add-Type -TypeDefinition @'",
  'using System; using System.Runtime.InteropServices;',
  'public static class DocketBin {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
  '  struct Op { public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags; public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle; }',
  '  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref Op op);',
  // FO_DELETE = 3; FOF_SILENT 0x4 | FOF_NOCONFIRMATION 0x10 | FOF_ALLOWUNDO 0x40 | FOF_NOERRORUI 0x400 | FOF_WANTNUKEWARNING 0x4000
  '  public static int Recycle(string p) { var op = new Op { wFunc = 3, pFrom = p + "\\0\\0", fFlags = 0x4454 }; int r = SHFileOperation(ref op); return r != 0 ? r : op.fAnyOperationsAborted ? -1 : 0; }',
  '}',
  "'@",
  'function Send-ToBin([string]$p) {',
  '  if (-not (Test-Path -LiteralPath $p)) { return "gone" }',
  '  $root = [IO.Path]::GetPathRoot($p)',
  '  if ($root.StartsWith("\\\\") -or ([IO.DriveInfo]::new($root)).DriveType -ne "Fixed") { return "nobin" }',
  '  $dir = Test-Path -LiteralPath $p -PathType Container',
  '  $p = $p.TrimEnd("\\"); $probe = "$p.docket-check-$PID"',
  '  try { if ($dir) { [IO.Directory]::Move($p, $probe) } else { [IO.File]::Move($p, $probe) } } catch { return "locked" }',
  '  try { if ($dir) { [IO.Directory]::Move($probe, $p) } else { [IO.File]::Move($probe, $p) } } catch { $p = $probe }',
  '  $r = [DocketBin]::Recycle($p)',
  '  if (Test-Path -LiteralPath $p) { return "failed $r" }',
  '  return "recycled"',
  '}',
];
export function trashCommand(paths, platform = process.platform) {
  if (platform === 'win32') {
    const one = (p) => `try { $s = Send-ToBin ${psq(p)} } catch { $s = 'failed' }; [Console]::Out.WriteLine($s + [char]9 + ${psq(p)})`;
    const script = [...RECYCLE_PS, ...paths.map(one)].join('\n');
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(script)] };
  }
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', 'on run argv', '-e', 'repeat with p in argv', '-e', 'tell application "Finder" to delete (POSIX file (p as text) as alias)', '-e', 'end repeat', '-e', 'end run', ...paths] };
  return { cmd: 'gio', args: ['trash', '--', ...paths] };
}
// What became of each path given to trashCommand: [{ path, status }], status 'recycled', 'gone' (was not there),
// 'locked' (in use: try again later), 'nobin' (that drive has no Recycle Bin) or 'failed'. Windows says per path;
// on a Mac or Linux the command either worked for all of them (ok) or not.
export function parseTrashOutput(paths, { ok, out = '' }, platform = process.platform) {
  if (platform !== 'win32') return paths.map((p) => ({ path: p, status: ok ? 'recycled' : 'failed' }));
  const said = new Map();
  for (const line of String(out).split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab > 0) said.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[0]);
  }
  return paths.map((p) => ({ path: p, status: said.get(p) || 'failed' }));
}
// Sends paths to the Recycle Bin (the Trash on a Mac), never deleting anything for good: trashCommand run through
// run(cmd, args), which resolves { ok, out }, and read by parseTrashOutput. [{ path, status }].
export async function trash(paths, run, platform = process.platform) {
  if (!paths.length) return [];
  const { cmd, args } = trashCommand(paths, platform);
  let r; try { r = await run(cmd, args); } catch (e) { r = { ok: false, out: String(e?.message || e) }; }
  return parseTrashOutput(paths, r || { ok: false }, platform);
}

// Brings paths back out of the Recycle Bin (the Trash on a Mac) to where they were: the Undo of Delete (#1340).
// [{ path, status }], status 'restored', 'missing' (not in the bin any more), 'exists' (something is at that path
// again, so nothing is moved over it) or 'failed'. Windows keeps each item as $R<name> beside a $I<name> that holds
// its old path (binRecord); the newest one with that path comes back. macOS's Trash keeps the name (or adds " 2"
// before the extension); Linux's has a .trashinfo per item. bins: the folders to look in, for the tests.
export function binRecord(buf) {
  if (!buf || buf.length < 28) return null;
  const version = Number(buf.readBigInt64LE(0));
  const ft = buf.readBigInt64LE(16);
  const at = Number(ft / 10000n) - 11644473600000;
  const raw = version === 2 ? buf.subarray(28, 28 + buf.readInt32LE(24) * 2) : version === 1 ? buf.subarray(24, 24 + 520) : null;
  if (!raw) return null;
  return { path: raw.toString('utf16le').replace(/\0[\s\S]*$/, ''), at };
}
export function binFolders(file, platform = process.platform, home = process.env.HOME || process.env.USERPROFILE || '') {
  if (platform === 'win32') {
    const top = path.win32.parse(path.win32.resolve(file)).root + '$Recycle.Bin';
    try { return fs.readdirSync(top).map((d) => path.win32.join(top, d)); } catch { return []; }
  }
  if (platform === 'darwin') return [path.posix.join(home, '.Trash')];
  return [path.posix.join(home, '.local/share/Trash')];
}
function findInBin(file, bins, platform) {
  const same = platform === 'win32' ? (a, b) => a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;
  let best = null;
  for (const dir of bins) {
    let names; try { names = fs.readdirSync(platform === 'linux' ? path.join(dir, 'info') : dir); } catch { continue; } // another user's: not ours
    for (const n of names) {
      let hit = null;
      if (platform === 'win32' && n.startsWith('$I')) {
        let rec; try { rec = binRecord(fs.readFileSync(path.join(dir, n))); } catch { continue; }
        if (rec && same(rec.path, file)) hit = { from: path.join(dir, '$R' + n.slice(2)), info: path.join(dir, n), at: rec.at };
      } else if (platform === 'darwin') {
        const base = path.basename(file), ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
        if (n === base || (n.startsWith(stem + ' ') && n.endsWith(ext))) {
          try { hit = { from: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }; } catch {}
        }
      } else if (platform === 'linux' && n.endsWith('.trashinfo')) {
        let text; try { text = fs.readFileSync(path.join(dir, 'info', n), 'utf8'); } catch { continue; }
        const was = /^Path=(.*)$/m.exec(text)?.[1], when = /^DeletionDate=(.*)$/m.exec(text)?.[1];
        if (was && decodeURIComponent(was) === file) hit = { from: path.join(dir, 'files', n.slice(0, -10)), info: path.join(dir, 'info', n), at: Date.parse(when) || 0 };
      }
      if (hit && fs.existsSync(hit.from) && (!best || hit.at > best.at)) best = hit;
    }
  }
  return best;
}
export function restoreFromBin(paths, { platform = process.platform, home, bins } = {}) {
  return paths.map((p) => {
    if (fs.existsSync(p)) return { path: p, status: 'exists' };
    const hit = findInBin(p, bins || binFolders(p, platform, home), platform);
    if (!hit) return { path: p, status: 'missing' };
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.renameSync(hit.from, p);
      if (hit.info) fs.rmSync(hit.info, { force: true });
      return { path: p, status: 'restored' };
    } catch { return { path: p, status: 'failed' }; }
  });
}

// Whether Docket starts again after this computer restarts. Three things count, each named Docket and each
// pointing at THIS folder (one from an old or moved folder does not count): signIn starts it at sign-in, startMenu
// and desktop open it, starting it first if needed. Windows: the scheduled task "Docket (<user name>)" that runs at
// sign-in (Task), or, where Windows would not make one, Docket.lnk in the Startup folder (which Windows runs only after
// every sign-in Run entry, minutes late on a busy computer); Docket.lnk in the Start menu (Programs), and Start
// Docket.lnk on the desktop, where a browser may have put its own Docket.lnk for a pinned page (the old desktop icon,
// Docket.lnk running start-docket.cmd, counts too). install-windows.ps1 makes them; they are read through PowerShell,
// which asks Windows where each folder is (the desktop may be in OneDrive). The sign-in one runs signin-launcher.ps1
// from %LOCALAPPDATA%\Docket, which waits for a Docket folder on a drive that connects late, so the same script also
// gives that copy (Launcher), the first line of the task-refused marker the install leaves beside it when Windows
// would not make the task (Refused: the TASK_SETUP it was refused at), and what kind of drive root is on (Drive, and
// Subst for a subst drive). port: a test copy's (install-windows.ps1 -Port), whose task and shortcuts carry the port
// in their names. macOS: the LaunchAgent install-mac.sh writes, and the Docket.command it puts in ~/Applications and
// on the desktop, read as files (startupFiles). Windows also gives the taskbar (#1335, taskbarState): the app ID the
// Start menu Docket.lnk carries (MenuId), the one Docket's window gets now (WantId, from app-window.ps1 in root), and
// each taskbar pin (Pins: name, id, target, args).
export function startupReadCommand(platform = process.platform, root = '', port = 4400) {
  if (platform !== 'win32') return null;
  const n = Number(port) !== 4400 ? ` ${Number(port)}` : '';
  const script = [
    `$ProgressPreference = 'SilentlyContinue'; $s = New-Object -ComObject WScript.Shell; $r = @{}; $q = [IO.Path]::GetPathRoot(${psq(root)})`,
    "$f = Join-Path $env:LOCALAPPDATA 'Docket\\signin-launcher.ps1'; $r.Launcher = if (Test-Path -LiteralPath $f) { [IO.File]::ReadAllText($f) } else { $null }",
    `$f = Join-Path $env:LOCALAPPDATA 'Docket\\task-refused${n}.txt'; $r.Refused = if (Test-Path -LiteralPath $f) { [string](Get-Content -LiteralPath $f -TotalCount 1) } else { $null }`,
    `$r.Task = try { $t = Get-ScheduledTask -TaskPath '\\' -TaskName "Docket${n} ($env:USERNAME)" -ErrorAction Stop; if ([string]$t.State -ne 'Disabled') { ($t.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join "\`n" } } catch { $null }`,
    "$r.Drive = if ($q -like '\\\\*') { 'Network' } else { try { [string][IO.DriveInfo]::new($q).DriveType } catch { $null } }",
    "$r.Subst = [bool](subst | Where-Object { $q -and $_ -like ($q.Substring(0, 2) + '\\: =>*') })",
    "foreach ($k in 'Startup', 'Programs', 'Desktop') {",
    `  $l = @(if ($k -eq 'Desktop') { 'Start Docket${n}.lnk', 'Docket${n}.lnk' } else { 'Docket${n}.lnk' }) | ForEach-Object { Join-Path ([Environment]::GetFolderPath($k)) $_ } |`,
    "    Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { $x = $s.CreateShortcut($_); $x.TargetPath + ' ' + $x.Arguments }",
    "  $r[$k] = if ($l) { $l -join \"`n\" } else { $null } }",
    "$sh = New-Object -ComObject Shell.Application; $id = { param($f) try { [string]$sh.Namespace((Split-Path $f)).ParseName((Split-Path $f -Leaf)).ExtendedProperty('System.AppUserModel.ID') } catch { '' } }",
    `$f = Join-Path ([Environment]::GetFolderPath('Programs')) 'Docket${n}.lnk'; $r.MenuId = if (Test-Path -LiteralPath $f) { & $id $f } else { $null }`,
    `$r.WantId = try { . ${psq(path.win32.join(root || '.', 'app-window.ps1'))}; (DocketWindow).Id } catch { $null }`,
    "$f = Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'",
    "$r.Pins = @(Get-ChildItem -LiteralPath $f -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object { $x = $s.CreateShortcut($_.FullName); @{ name = $_.BaseName; id = & $id $_.FullName; target = $x.TargetPath; args = $x.Arguments } })",
    // As UTF-8 in base64, so a folder name outside the console's code page arrives whole.
    '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($r | ConvertTo-Json -Compress -Depth 4)))',
  ].join('\n');
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(script)] };
}
// What that prints, as { signIn, startMenu, desktop }: each the program and arguments a shortcut runs, or null
// (signIn is the Startup shortcut); task, the same for the sign-in task; and launcher, refused, drive and subst, as above.
export function parseStartupRead(text) {
  let r; try { r = JSON.parse(Buffer.from(String(text).trim(), 'base64').toString('utf8')); } catch { r = null; }
  return { signIn: r?.Startup || null, task: r?.Task || null, startMenu: r?.Programs || null, desktop: r?.Desktop || null,
    launcher: typeof r?.Launcher === 'string' ? r.Launcher : null, refused: r?.Refused ? String(r.Refused).trim() : null,
    drive: r?.Drive || null, subst: !!r?.Subst, menuId: typeof r?.MenuId === 'string' ? r.MenuId : null,
    wantId: typeof r?.WantId === 'string' ? r.WantId : null, pins: Array.isArray(r?.Pins) ? r.Pins : r?.Pins ? [r.Pins] : [] };
}
// The taskbar, on Windows (#1335), from what startupReadCommand found. Docket's window (an --app window of the
// default browser) has no icon or relaunch command of its own, so pinning the open window saves a plain browser
// shortcut with the window's app ID ("Brave.localhost_/", maybe with a profile part after it) and no --app: strayPin,
// it shows the browser's icon and opens the bare browser (strayNames: those pins' names). pinned: a pin runs start-hidden.ps1 in root (Docket's own,
// from the Start menu); pinStale: that pin lacks the app ID Docket's window gets now (pinned before #1335, or the
// default browser changed), so the window does not group under it: Windows copied the shortcut when it was pinned, so
// only pinning it again from the Start menu mends it, and Docket never changes a pin itself. stamp: the Start menu Docket.lnk does not carry the app ID Docket's window gets now (made
// before #1335, or the default browser changed), so it is given it again. opens: the sign-in start opens the window too.
const PIN_BROWSERS = /\\(chrome|msedge|brave|vivaldi)\.exe$/i;
export function strayPins(pins) {
  return (pins || []).filter((p) => /\.localhost_\/(\.|$)/i.test(p?.id || '') && PIN_BROWSERS.test(p?.target || '') && !/(^|\s)--app[=\s]/i.test(p?.args || ''));
}
export function taskbarState({ platform = process.platform, root, found }) {
  if (platform !== 'win32' || !found) return { strayPin: false, strayNames: [], pinned: false, pinStale: false, stamp: false, opens: false };
  const start = path.win32.join(String(root || '').replace(/\//g, '\\').replace(/(?<!:)\\$/, ''), 'start-hidden.ps1').toLowerCase();
  const ours = (found.pins || []).filter((p) => `${p?.target || ''} ${p?.args || ''}`.toLowerCase().includes(start));
  const sign = `${found.task || ''}\n${found.signIn || ''}`.toLowerCase();
  const stray = strayPins(found.pins);
  return { strayPin: stray.length > 0, strayNames: stray.map((p) => String(p.name || '')).filter(Boolean), pinned: ours.length > 0,
    pinStale: found.wantId != null && ours.length > 0 && !ours.some((p) => (p.id || '') === found.wantId),
    stamp: !!found.startMenu && found.wantId != null && (found.menuId || '') !== found.wantId,
    opens: /signin-launcher\.ps1"[^\n]* -open\b/.test(sign) };
}
// What gives the Start menu Docket.lnk (the test copy's own, on its port) the app ID Docket's window gets now.
export function appIdStampCommand({ root, port = 4400 }) {
  const n = Number(port) !== 4400 ? ` ${Number(port)}` : '';
  const script = `. ${psq(path.win32.join(root, 'app-window.ps1'))}; Set-ShortcutAppId (Join-Path ([Environment]::GetFolderPath('Programs')) 'Docket${n}.lnk') (DocketWindow).Id`;
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(script)] };
}
export function startupFiles(home) {
  const p = path.posix;
  return { signIn: p.join(home, 'Library', 'LaunchAgents', 'local.docket.plist'), startMenu: p.join(home, 'Applications', 'Docket.command'), desktop: p.join(home, 'Desktop', 'Docket.command') };
}
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// A test copy: a working copy in docket-work, or any Docket on a port other than 4400. It must never set up
// how Docket starts: its install would point the Start menu and sign-in at the test copy, which has none of the
// person's desks or groups, so Docket would look wiped. Either path style, so the tests try both on any computer.
export function isTestCopy({ root, port = 4400 }) {
  const parts = String(root || '').split(/[\\/]+/).filter(Boolean);
  return Number(port) !== 4400 || (parts.length > 1 && parts[parts.length - 2].toLowerCase() === 'docket-work');
}
// The sign-in task's setup, as install-windows.ps1 has it ($taskSetup; a test checks they agree). A computer where
// Windows refused the task at this setup keeps the Startup shortcut without trying again at every start; raising it
// tries again everywhere once.
export const TASK_SETUP = '1';
// found:{ signIn, startMenu, desktop, and on Windows task, launcher, refused, drive, subst }, what startupReadCommand
// or startupFiles found (null for none). launcher: what signin-launcher.ps1 in root holds now, so an older copy counts
// as out of date. Gives which of them point at root and work, and mode: 'signin' (starts at sign-in), 'shortcut' (only
// a shortcut) or 'neither'. repair: the install is run again, because a sign-in start points at root but will not
// work (its launcher copy is missing or out of date, or a Startup shortcut runs start-hidden.ps1 straight from a folder
// on a drive that connects late: network, mapped or subst, where it fails before the drive is there), or because it
// starts through the Startup shortcut instead of the task (old: it works, only late; also when the task is there too,
// so it would start twice). A Startup shortcut kept because Windows refused the task at this TASK_SETUP is left alone.
export function startupState({ platform = process.platform, root, found, launcher = null }) {
  let here, signIn, repair = false, old = false;
  if (platform === 'win32') {
    const low = (s) => String(s || '').replace(/\//g, '\\').toLowerCase();
    const dir = low(path.win32.normalize(root)).replace(/(?<!:)\\$/, '');
    const files = ['start-hidden.ps1', 'start-docket.cmd'].map((f) => path.win32.join(dir, f));
    here = (s) => files.some((f) => low(s).includes(f));
    const late = dir.startsWith('\\\\') || found?.drive === 'Network' || !!found?.subst;
    const viaLauncher = (s) => low(s).includes('signin-launcher.ps1') && low(s).includes(`-folder "${dir}"`);
    const same = (a, b) => String(a).replace(/\r/g, '').trim() === String(b).replace(/\r/g, '').trim();
    const launcherOk = typeof found?.launcher === 'string' && (launcher == null || same(found.launcher, launcher));
    const taskHere = viaLauncher(found?.task), task = taskHere && launcherOk;
    const lnkHere = viaLauncher(found?.signIn) || here(found?.signIn);
    const lnk = viaLauncher(found?.signIn) ? launcherOk : here(found?.signIn) && !late;
    const refused = !taskHere && found?.refused === TASK_SETUP;
    signIn = task || lnk;
    old = lnk && !refused;
    repair = (taskHere && !task) || (lnkHere && !(lnk && refused));
  } else {
    const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const plist = `<string>${xml(path.posix.join(root, 'supervisor.mjs'))}</string>`, cmd = shq(path.posix.join(root, 'start-docket.sh'));
    here = (s, k) => typeof s === 'string' && s.includes(k === 'signIn' ? plist : cmd);
    signIn = here(found?.signIn, 'signIn');
  }
  const startMenu = here(found?.startMenu), desktop = here(found?.desktop);
  return { signIn, startMenu, desktop, repair, old, mode: signIn ? 'signin' : startMenu || desktop ? 'shortcut' : 'neither' };
}
// What to do about it. choice is the person's answer, kept in portal-state.json: 'signin', 'shortcut' (shortcuts
// only: no banner, and missing ones are made again) or 'none' (don't ask again). ask: show the banner. remake: the
// install to run again by itself, 'signin' for a repair (whatever the choice: that install was made on purpose; but
// a Startup shortcut that works, only late, stays when the person chose shortcuts or none) or 'shortcut' for missing
// shortcuts; null for none.
export function startupNeeds(now, choice) {
  if (!now?.mode) return { ask: false, remake: null };
  if (now.repair && !(now.old && (choice === 'shortcut' || choice === 'none'))) return { ask: false, remake: 'signin' };
  return { ask: now.mode === 'neither' && choice !== 'none' && choice !== 'shortcut',
    remake: choice === 'shortcut' && now.mode !== 'signin' && !(now.startMenu && now.desktop) ? 'shortcut' : null };
}
// The script, in root, that makes it so: to 'signin' (start at sign-in, plus the Start menu or Applications entry),
// 'shortcut' (no start at sign-in; the Start menu or Applications entry and one on the desktop) or 'off' (the remove
// script: neither). port: a test copy's own, so its shortcuts start that copy. open: the sign-in start on Windows opens
// Docket's window too (#1335). Null where there is none.
export function startupScriptCommand({ platform = process.platform, root, to, port = 4400, open = false }) {
  // remove-mac.sh has one LaunchAgent to remove whatever the port; remove-windows.ps1 removes the port's own task and shortcuts.
  const portArgs = (flag) => (to !== 'off' || flag === '-Port') && port !== 4400 ? [flag, String(port)] : [];
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.win32.join(root, to === 'off' ? 'remove-windows.ps1' : 'install-windows.ps1'), ...(to === 'shortcut' ? ['-ShortcutOnly'] : []),
    ...(to === 'signin' && open ? ['-OpenAtSignIn'] : []), ...portArgs('-Port')] };
  if (platform === 'darwin') return { cmd: '/bin/bash', args: [path.posix.join(root, to === 'off' ? 'remove-mac.sh' : 'install-mac.sh'),
    ...(to === 'shortcut' ? ['--shortcut-only'] : []), ...portArgs('--port')] };
  return null;
}

// The docket:// link (docket-link.ps1, #1275): what Windows runs for it, read from this account's registry, and
// whether that starts the Docket in root on port, so the page may offer Start Docket when this Docket stops
// answering. Not on a Mac yet (install-mac.sh registers no link), so null there.
export function startLinkReadCommand(platform = process.platform) {
  if (platform !== 'win32') return null;
  return { cmd: 'reg.exe', args: ['query', 'HKCU\\Software\\Classes\\docket\\shell\\open\\command', '/ve'] };
}
export function startLinkHere({ text, root, port = 4400 }) {
  const low = String(text || '').replace(/\//g, '\\').toLowerCase();
  const dir = String(root || '').replace(/\//g, '\\').toLowerCase().replace(/(?<!:)\\$/, '');
  if (!dir || !low.includes(`"${dir}\\docket-link.ps1"`)) return false;
  return Number(low.match(/-port (\d+)/)?.[1] || 4400) === Number(port);
}

// The Browse… button beside a folder box: the computer's own folder picker, starting in start (a folder that
// exists, or '' for the picker's own choice), printing the chosen folder, or nothing on Cancel. Windows: the modern
// picker (IFileOpenDialog with FOS_PICKFOLDERS, which has an address bar; the .NET FolderBrowserDialog is the old
// tree), from a hidden PowerShell. A program in the background cannot take the front, so the dialog's owner is a
// window too small to see, kept on top, that borrows the front window's input first, as FRONT_PS does. macOS:
// choose folder in osascript, brought forward with activate, giving the POSIX path. Linux: zenity.
const PICK_CS = String.raw`
using System; using System.Runtime.InteropServices;
public static class DocketPick {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner); void SetFileTypes(uint n, IntPtr t); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
    void Advise(IntPtr e, out uint c); void Unadvise(uint c); void SetOptions(uint o); void GetOptions(out uint o);
    void SetDefaultFolder(IShellItem i); void SetFolder(IShellItem i); void GetFolder(out IShellItem i); void GetCurrentSelection(out IShellItem i);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t); void GetResult(out IShellItem i);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr c, ref Guid h, ref Guid r, out IntPtr p); void GetParent(out IShellItem i);
    void GetDisplayName(uint f, [MarshalAs(UnmanagedType.LPWStr)] out string n); void GetAttributes(uint m, out uint a); void Compare(IShellItem i, uint h, out int o);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string p, IntPtr c, [MarshalAs(UnmanagedType.LPStruct)] Guid r, out IShellItem i);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  public static void Front(IntPtr h) {
    uint a = GetCurrentThreadId(), b = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    AttachThreadInput(a, b, true); SetForegroundWindow(h); AttachThreadInput(a, b, false);
  }
  public static string Pick(IntPtr owner, string start, string title) {
    IFileDialog d = (IFileDialog)new FileOpenDialog();
    uint o; d.GetOptions(out o); d.SetOptions(o | 0x20 | 0x40 | 0x8 | 0x800); // folders, real ones only, keep the current folder, must exist
    d.SetTitle(title);
    if (!string.IsNullOrEmpty(start)) { try { IShellItem s; SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out s); d.SetFolder(s); } catch {} }
    if (d.Show(owner) != 0) return ""; // Cancel, or the window closed
    IShellItem r; d.GetResult(out r); string p; r.GetDisplayName(0x80058000, out p); return p; // SIGDN_FILESYSPATH
  }
}`;
export function folderPickCommand({ start = '', title = 'Choose a folder', platform = process.platform } = {}) {
  if (platform === 'win32') {
    const script = [
      `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'`,
      `[Console]::OutputEncoding = [Text.Encoding]::UTF8`,
      `Add-Type -AssemblyName System.Windows.Forms, System.Drawing`,
      `Add-Type -TypeDefinition @'${PICK_CS}\n'@`,
      // the owner, on top in the middle of the screen the mouse is on, so the dialog opens there in front
      `$f = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0; Width = 1; Height = 1; StartPosition = 'Manual' }`,
      `$a = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea`,
      `$f.Location = New-Object System.Drawing.Point([int]($a.X + $a.Width / 2), [int]($a.Y + $a.Height / 3))`,
      `$f.Show(); [DocketPick]::Front($f.Handle); $f.Activate()`,
      `$p = [DocketPick]::Pick($f.Handle, ${psq(start)}, ${psq(title)})`,
      `$f.Close()`,
      `[Console]::Out.Write($p)`,
    ].join('\n');
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encodePs(script)] };
  }
  if (platform === 'darwin') {
    const at = start ? ' default location (POSIX file (item 1 of argv))' : '';
    return { cmd: 'osascript', args: ['-e', 'on run argv', '-e', 'activate', '-e', `set f to choose folder with prompt (item 2 of argv)${at}`,
      '-e', 'return POSIX path of f', '-e', 'end run', start, title] };
  }
  return { cmd: 'zenity', args: ['--file-selection', '--directory', `--title=${title}`, ...(start ? [`--filename=${start.replace(/\/?$/, '/')}`] : [])] };
}
// What the picker said, from its exit (ok), what it printed (out) and its error text (err): { folder }, { cancelled },
// or { error }. Windows prints nothing on Cancel; a Mac's Cancel is error -128, and zenity's is exit 1 saying nothing.
// A Mac ends a folder's path with /, which is taken off (but not from / itself).
export function parseFolderPick({ ok, out = '', err = '' }, platform = process.platform) {
  const folder = String(out).replace(/[\r\n]+$/, '');
  if (ok && folder) return { folder: platform === 'win32' || folder === '/' ? folder : folder.replace(/\/+$/, '') };
  if (ok || /-128|User cancel/i.test(err) || (platform !== 'win32' && platform !== 'darwin' && !String(err).trim())) return { cancelled: true };
  return { error: String(err).trim().split(/\r?\n/)[0] || 'The folder picker did not open' };
}
// Where the picker starts for what is typed: that folder, or the nearest one above it that exists (exists(path)
// says), or '' when none does or what is typed is not a full path, for the picker's own choice.
export function folderPickStart(typed, exists, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let dir = String(typed || '').trim().replace(/^"(.*)"$/, '$1');
  if (platform === 'win32') dir = dir.replace(/\//g, '\\'); // the picker reads C:\Work, not C:/Work
  if (!isFullPath(dir, platform) && !(platform === 'win32' && /^\\\\[^\\]+\\[^\\]+/.test(dir))) return '';
  for (let i = 0; i < 64; i++) {
    if (exists(dir)) return dir;
    const up = p.dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  return '';
}

// ☰ > Restart Docket stops everything the app and the runner started, at any depth: the session programs, their
// connected services and the private browser. The list is read once, before anything is stopped, so a program whose
// parent goes first is still found. Windows: one PowerShell call, with each program's start time (Windows keeps a
// dead parent's number on its children, and a new program may get that number, so a child counts only if it started
// after its parent). macOS and Linux: ps (a program whose parent ends goes to launchd, so numbers are not reused).
export function treeListCommand(platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='Start';e={if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }}} | ConvertTo-Json -Compress"] };
  return { cmd: 'ps', args: ['-axo', 'pid=,ppid='] };
}
// The output of treeListCommand as [{ pid, ppid, start }]; start is 0 where it is not known.
export function parseTreeList(text, platform = process.platform) {
  if (platform === 'win32') {
    let l; try { l = JSON.parse(text); } catch { return []; }
    return (Array.isArray(l) ? l : [l]).filter(Boolean).map((p) => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), start: Number(p.Start) || 0 }));
  }
  return String(text).split('\n').map((line) => line.match(/^\s*(\d+)\s+(\d+)\s*$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), start: 0 }));
}
// Every program below the roots (process numbers) in a parseTreeList list, at any depth, not the roots themselves.
export function descendants(list, roots, skip = new Set()) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const kids = new Map();
  for (const p of list) if (p.pid !== p.ppid) (kids.get(p.ppid) || kids.set(p.ppid, []).get(p.ppid)).push(p);
  const found = new Set(), todo = roots.filter((r) => byPid.has(r));
  const seen = new Set(todo);
  while (todo.length) {
    const parent = byPid.get(todo.shift());
    for (const c of kids.get(parent.pid) || []) {
      if (seen.has(c.pid) || (c.start && parent.start && c.start < parent.start)) continue; // started before its "parent": not its child
      if (skip.has(c.pid)) continue; // left out, and what it started with it
      seen.add(c.pid); found.add(c.pid); todo.push(c.pid);
    }
  }
  return [...found];
}
// The command that stops these programs at once, without waiting for them to close: taskkill /F on Windows (not
// /T, which goes by parent numbers alone; the caller lists again for anything started meanwhile), else kill -9.
export function killCommand(pids, platform = process.platform) {
  if (!pids.length) return null;
  if (platform === 'win32') return { cmd: 'taskkill.exe', args: ['/F', ...pids.flatMap((p) => ['/PID', String(p)])] };
  return { cmd: 'kill', args: ['-9', ...pids.map(String)] };
}
// The command line of the program that started the app (pid), to tell whether it starts the app again when it
// exits with the restart code: supervisor.mjs (Windows sign-in, the shortcuts, launchd on a Mac) or start-docket.cmd
// (its console window) do; `node server.mjs` typed by hand, or a test copy, does not.
export function commandLineCommand(pid, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`] };
  return { cmd: 'ps', args: ['-o', 'command=', '-p', String(Number(pid))] };
}
export const relaunchesApp = (commandLine) => /supervisor\.mjs|start-docket\.cmd/i.test(String(commandLine || ''));
// Started by supervisor.mjs, which ☰ > Restart Docket replaces with a new one; start-docket.cmd's window is kept.
export const supervisedBy = (commandLine) => /supervisor\.mjs/i.test(String(commandLine || ''));
// A second list, read after the first stop, for anything left: a program stopped then that is still running (the
// same number and start time), and a program whose parent was stopped and that started after it (started while
// the rest went). stopped: the numbers stopped; before: the first list, which has their start times.
export function leftBehind(before, after, stopped) {
  const was = new Map(before.map((p) => [p.pid, p]));
  return after.filter((p) => {
    if (stopped.has(p.pid)) return !p.start || p.start === was.get(p.pid)?.start;
    const parent = stopped.has(p.ppid) && was.get(p.ppid);
    return !!parent && (!p.start || !parent.start || p.start >= parent.start);
  }).map((p) => p.pid);
}

// stop-docket (#1707) stops this folder's Docket from the command line, without the app's help: its supervisor.mjs,
// server.mjs and runner.mjs, then everything below them (descendants above). The list is treeListCommand's with each
// program's command line, to tell which are this folder's. macOS and Linux: ps with args last (it may hold spaces).
export function stopListCommand(platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{n='Start';e={if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }}} | ConvertTo-Json -Compress"] };
  return { cmd: 'ps', args: ['-axww', '-o', 'pid=,ppid=,args='] };
}
// The output of stopListCommand as [{ pid, ppid, start, cmd }]; cmd is '' where the system does not say.
export function parseStopList(text, platform = process.platform) {
  if (platform === 'win32') {
    let l; try { l = JSON.parse(text); } catch { return []; }
    return (Array.isArray(l) ? l : [l]).filter(Boolean).map((p) => ({ pid: Number(p.ProcessId), ppid: Number(p.ParentProcessId), start: Number(p.Start) || 0, cmd: p.CommandLine || '' }));
  }
  return String(text).split('\n').map((line) => line.match(/^\s*(\d+)\s+(\d+)\s?(.*?)\s*$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), start: 0, cmd: m[3] }));
}
// A command line split into its words, as Windows and a shell quote them ("C:\Program Files\nodejs\node.exe" "x").
const commandWords = (line) => [...String(line || '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
// Which of Docket's three programs a command line runs, and the script as written: { kind: 'supervisor' | 'app' |
// 'runner', script }, or null for anything else. Only node running the script counts (node flags may come between),
// never a line that only names it (an editor with server.mjs open, a grep).
const DOCKET_SCRIPTS = { 'supervisor.mjs': 'supervisor', 'server.mjs': 'app', 'runner.mjs': 'runner' };
export function docketScript(commandLine) {
  const [exe, ...rest] = commandWords(commandLine);
  if (!exe || !/^node(\.exe)?$/i.test(exe.split(/[\\/]/).pop())) return null;
  const script = rest.find((w) => !w.startsWith('-'));
  const kind = script && DOCKET_SCRIPTS[script.split(/[\\/]/).pop().toLowerCase()];
  return kind ? { kind, script } : null;
}
// The programs of the Docket in folder root, from a parseStopList list: [{ pid, kind }], supervisors first. A script
// written as a full path counts when it is in root (case aside on Windows). One written relative (start-docket.cmd's
// `node server.mjs`, start-docket.sh's `node supervisor.mjs`) counts when its working folder is root (cwds, a Map
// from parseCwds; macOS and Linux only), when its number is in known (app-run.json and supervisor.json of this
// folder's data folders), or, on Windows, when its parent is this folder's start-docket.cmd. Never another folder's
// Docket (a test copy in a working copy beside it), whatever its port, and never a claude or codex outside Docket.
export function ownDocket(list, { root, known = [], cwds = new Map(), platform = process.platform }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (f) => { const r = p.resolve(f).replace(/[\\/]+$/, ''); return platform === 'win32' ? r.toLowerCase() : r; };
  const home = norm(root), byPid = new Map(list.map((x) => [x.pid, x])), mine = new Set(known.map(Number));
  const starter = norm(p.join(root, 'start-docket.cmd'));
  const found = [];
  for (const x of list) {
    const d = docketScript(x.cmd);
    if (!d) continue;
    let ours;
    if (isFullPath(d.script, platform)) ours = norm(p.dirname(d.script)) === home;
    else if (cwds.has(x.pid)) ours = norm(p.dirname(p.resolve(cwds.get(x.pid), d.script))) === home;
    else {
      const parent = byPid.get(x.ppid);
      ours = mine.has(x.pid)
        || (platform === 'win32' && !!parent && parent.cmd.replace(/\//g, '\\').toLowerCase().includes(starter) && (!x.start || !parent.start || x.start >= parent.start));
    }
    if (ours) found.push({ pid: x.pid, kind: d.kind });
  }
  const order = { supervisor: 0, app: 1, runner: 2 };
  return found.sort((a, b) => order[a.kind] - order[b.kind]);
}
// The working folder of these programs, for ownDocket's relative scripts: lsof on macOS and Linux; Windows does not
// say (null), and the records and start-docket.cmd stand in for it there.
export function cwdCommand(pids, platform = process.platform) {
  if (platform === 'win32' || !pids.length) return null;
  return { cmd: 'lsof', args: ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')] };
}
export function parseCwds(text) {
  const cwds = new Map(); let pid = 0;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) cwds.set(pid, line.slice(1).trim());
  }
  return cwds;
}

// labs:start
// ---------- screen and mouse control (#822) ----------
// A session sees and acts on the desktop through one small script per platform, run once per action: it takes a
// request (what to do, in the screen's own coordinates) and prints one line of JSON. Windows: PowerShell with
// user32 SendInput and System.Drawing, nothing to build. macOS: JavaScript for Automation (osascript) with
// CoreGraphics events, screencapture and sips; Docket's program needs Screen Recording and Accessibility in
// System Settings > Privacy & Security. Screen coordinates are physical pixels on Windows (the script is DPI aware,
// so 125% or 150% scaling and mixed monitors line up) and points on a Mac (CoreGraphics' own unit).

// Keys by name: [Windows virtual-key code, macOS key code (ANSI layout)]. Letters, digits and F keys are added below.
const KEYS = {
  enter: [0x0d, 36], return: [0x0d, 36], tab: [0x09, 48], escape: [0x1b, 53], esc: [0x1b, 53], space: [0x20, 49],
  backspace: [0x08, 51], delete: [0x2e, 117], del: [0x2e, 117], insert: [0x2d, 114], home: [0x24, 115], end: [0x23, 119],
  pageup: [0x21, 116], pagedown: [0x22, 121], left: [0x25, 123], right: [0x27, 124], up: [0x26, 126], down: [0x28, 125],
  ctrl: [0x11, 59], control: [0x11, 59], shift: [0x10, 56], alt: [0x12, 58], option: [0x12, 58],
  win: [0x5b, 55], cmd: [0x5b, 55], command: [0x5b, 55], meta: [0x5b, 55], super: [0x5b, 55],
  capslock: [0x14, 57], printscreen: [0x2c, 105], menu: [0x5d, 110],
  minus: [0xbd, 27], '-': [0xbd, 27], plus: [0xbb, 24], equal: [0xbb, 24], '=': [0xbb, 24], comma: [0xbc, 43], ',': [0xbc, 43],
  period: [0xbe, 47], '.': [0xbe, 47], slash: [0xbf, 44], '/': [0xbf, 44], semicolon: [0xba, 41], ';': [0xba, 41],
  quote: [0xde, 39], "'": [0xde, 39], backquote: [0xc0, 50], '`': [0xc0, 50], '[': [0xdb, 33], ']': [0xdd, 30], backslash: [0xdc, 42], '\\': [0xdc, 42],
};
const MAC_ORDER = 'asdfhgzxcv_bqweryt123465=97-80]ou[ip_lj\'k;\\,/nm.'; // a macOS key code is its place here (ANSI layout)
for (let i = 0; i < 26; i++) { const ch = String.fromCharCode(97 + i); KEYS[ch] = [0x41 + i, MAC_ORDER.indexOf(ch)]; }
for (let d = 0; d <= 9; d++) KEYS[String(d)] = [0x30 + d, MAC_ORDER.indexOf(String(d))];
[122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111].forEach((mac, i) => { KEYS['f' + (i + 1)] = [0x70 + i, mac]; });
const MODIFIERS = new Set(['ctrl', 'control', 'shift', 'alt', 'option', 'win', 'cmd', 'command', 'meta', 'super']);

// A key or combination as people write it ("ctrl+s", "Ctrl+Shift+Esc", "enter", "cmd+v") as the key codes pressed in
// order (and let go in reverse), and whether it types a character (no modifier but Shift), which counts as typing for
// the password-field check. Throws on a key it does not know.
export function keyCodes(combo, platform = process.platform) {
  const text = String(combo || '').toLowerCase().trim();
  const names = (text === '+' ? 'plus' : text.replace(/\+\s*\+$/, '+plus')).split('+').map((k) => k.trim()).filter(Boolean);
  if (!names.length) throw new Error('No key given. Write keys like enter, ctrl+s or ctrl+shift+esc.');
  const col = platform === 'darwin' ? 1 : 0;
  const codes = names.map((k) => {
    const c = KEYS[k];
    if (!c) throw new Error(`Unknown key "${k}". Use names like enter, tab, esc, backspace, delete, up, f5, ctrl, shift, alt, ${platform === 'darwin' ? 'cmd' : 'win'}, or one letter or digit; use key_type for text.`);
    return c[col];
  });
  const typesText = names.every((k) => k === 'shift' || !MODIFIERS.has(k)) && names.some((k) => k.length === 1 || k === 'space' || k === 'plus');
  return { codes, names, typesText };
}

// The size a screenshot is scaled to for the model: at most 1568 pixels on its long side and about 1.15 megapixels
// (what the model reads without scaling it again), never larger than it is.
export function fitShot(w, h, { maxSide = 1568, maxPixels = 1150000 } = {}) {
  const k = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), scale: k };
}
// The screen area of a screenshot: every monitor (the box round them all), one monitor (1 is the first listed),
// or a region given in an earlier screenshot's image pixels (zooming in on it). screens: [{ x, y, w, h }].
export function shotArea(screens, { monitor, region, from } = {}) {
  if (!screens?.length) throw new Error('No monitor found');
  if (region) {
    if (!from) throw new Error('A region is given in an earlier screenshot\'s pixels: take a screen_shot without one first.');
    const [ix, iy, iw, ih] = region.map(Number);
    if (![ix, iy, iw, ih].every(Number.isFinite) || iw < 1 || ih < 1) throw new Error('A region is [x, y, width, height] in the last screenshot\'s pixels.');
    const a = toScreen(from, ix, iy), b = toScreen(from, ix + iw, iy + ih);
    return { x: a.x, y: a.y, w: Math.max(1, b.x - a.x), h: Math.max(1, b.y - a.y) };
  }
  if (monitor !== undefined) {
    const m = screens[Number(monitor) - 1];
    if (!m) throw new Error(`There is no monitor ${monitor}: this computer has ${screens.length}.`);
    return { x: m.x, y: m.y, w: m.w, h: m.h };
  }
  const x = Math.min(...screens.map((s) => s.x)), y = Math.min(...screens.map((s) => s.y));
  return { x, y, w: Math.max(...screens.map((s) => s.x + s.w)) - x, h: Math.max(...screens.map((s) => s.y + s.h)) - y };
}
// A point in a screenshot's image on the screen. shot: { x, y, w, h } (the screen area) and { iw, ih } (the image size).
export function toScreen(shot, ix, iy) {
  return { x: Math.round(shot.x + Number(ix) * shot.w / shot.iw), y: Math.round(shot.y + Number(iy) * shot.h / shot.ih) };
}

// The script each platform runs, written to Docket's data folder on first use; null where screen control does not work.
export function screenScript(platform = process.platform) {
  if (platform === 'win32') return { file: 'screen-control.ps1', text: WIN_SCREEN };
  if (platform === 'darwin') return { file: 'screen-control.js', text: MAC_SCREEN };
  return null;
}
// How one request runs. Windows gets it as base64 JSON, so no quoting can break it.
export function screenCommand(script, req, platform = process.platform) {
  const json = JSON.stringify(req);
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, Buffer.from(json, 'utf8').toString('base64')] };
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-l', 'JavaScript', script, json] };
  throw new Error('Screen control works on Windows and macOS only');
}

// The requests both scripts take, in screen coordinates: screens; shot { x, y, w, h, tw, th, file } (the area, the
// size to scale it to, and a .png or .jpg to save); move { x, y }; click { x, y, button, count, before };
// drag { x, y, x2, y2, button, before }; scroll { x, y, dx, dy } (notches; dy > 0 is down, dx > 0 right);
// type { text }; keys { codes, guard }. before: a shot saved first, for the log. guard (and always for type): refuse
// with { error: 'password' } when the focused field is a password field. Each answers { ok: true } (and screens:
// [{ x, y, w, h, primary, scale }] for screens) or { error }.
const WIN_SCREEN = String.raw`param([string]$Req)
$ErrorActionPreference = 'Stop'
try {
$r = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Req)) | ConvertFrom-Json
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading;
public static class DocketScreen {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MONITORINFOEX { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  delegate bool MonitorProc(IntPtr h, IntPtr hdc, ref RECT r, IntPtr data);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorProc cb, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr h, ref MONITORINFOEX mi);
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr h, int type, out uint x, out uint y);
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize, flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT rcCaret; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO g);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  // A classic Edit control with the keyboard that hides what is typed (ES_PASSWORD, or a password character set).
  public static bool PasswordEdit() {
    var g = new GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (!GetGUIThreadInfo(0, ref g) || g.focus == IntPtr.Zero) return false;
    var cls = new System.Text.StringBuilder(256); GetClassName(g.focus, cls, 256);
    if (cls.ToString().IndexOf("edit", StringComparison.OrdinalIgnoreCase) < 0) return false;
    if ((GetWindowLong(g.focus, -16) & 0x20) != 0) return true;
    IntPtr ch; SendMessageTimeout(g.focus, 0xD2, IntPtr.Zero, IntPtr.Zero, 2, 300, out ch); // EM_GETPASSWORDCHAR
    return ch != IntPtr.Zero;
  }
  public static void Aware() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
  public static string Monitors() {
    var list = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr h, IntPtr hdc, ref RECT rc, IntPtr d) {
      var mi = new MONITORINFOEX(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)); GetMonitorInfo(h, ref mi);
      uint dx = 96, dy = 96; try { GetDpiForMonitor(h, 0, out dx, out dy); } catch { }
      var m = mi.rcMonitor;
      list.Add(String.Format(System.Globalization.CultureInfo.InvariantCulture, "{{\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3},\"primary\":{4},\"scale\":{5}}}",
        m.Left, m.Top, m.Right - m.Left, m.Bottom - m.Top, (mi.dwFlags & 1) == 1 ? "true" : "false", dx / 96.0));
      return true; }, IntPtr.Zero);
    return "[" + String.Join(",", list) + "]";
  }
  static void Send(params INPUT[] a) { SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT Mouse(uint flags, int data) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = (uint)data; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }
  static uint Down(string b) { return b == "right" ? 0x8u : b == "middle" ? 0x20u : 0x2u; }
  public static void Move(int x, int y) { SetCursorPos(x, y); Send(Mouse(1, 0)); }
  public static void Click(int x, int y, string b, int count) {
    Move(x, y); Thread.Sleep(30);
    for (int n = 0; n < count; n++) { Send(Mouse(Down(b), 0)); Thread.Sleep(20); Send(Mouse(Down(b) * 2, 0)); Thread.Sleep(40); }
  }
  public static void Drag(int x, int y, int x2, int y2, string b) {
    Move(x, y); Thread.Sleep(50); Send(Mouse(Down(b), 0)); Thread.Sleep(80);
    for (int s = 1; s <= 20; s++) { Move(x + (x2 - x) * s / 20, y + (y2 - y) * s / 20); Thread.Sleep(15); }
    Thread.Sleep(80); Send(Mouse(Down(b) * 2, 0));
  }
  public static void Scroll(int x, int y, int dx, int dy) {
    Move(x, y); Thread.Sleep(30);
    if (dy != 0) Send(Mouse(0x800, -dy * 120));
    if (dx != 0) Send(Mouse(0x1000, dx * 120));
  }
  static uint Ext(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D ? 1u : 0u; }
  public static void Keys(int[] vks) {
    foreach (var vk in vks) { Send(Key((ushort)vk, 0, Ext(vk))); Thread.Sleep(15); }
    for (int i = vks.Length - 1; i >= 0; i--) { Send(Key((ushort)vks[i], 0, Ext(vks[i]) | 2u)); Thread.Sleep(15); }
  }
  public static void Type(string text) {
    foreach (char c in text.Replace("\r\n", "\n")) {
      if (c == '\n') { Keys(new[] { 0x0D }); continue; }
      if (c == '\t') { Keys(new[] { 0x09 }); continue; }
      Send(Key(0, c, 4), Key(0, c, 6)); Thread.Sleep(8);
    }
  }
}
'@
[DocketScreen]::Aware()
function Save-Shot($s) {
  $src = New-Object Drawing.Bitmap ([int]$s.w), ([int]$s.h)
  $g = [Drawing.Graphics]::FromImage($src); $g.CopyFromScreen([int]$s.x, [int]$s.y, 0, 0, $src.Size); $g.Dispose()
  if ($s.tw -ne $s.w -or $s.th -ne $s.h) {
    $dst = New-Object Drawing.Bitmap ([int]$s.tw), ([int]$s.th)
    $g = [Drawing.Graphics]::FromImage($dst); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($src, 0, 0, [int]$s.tw, [int]$s.th); $g.Dispose(); $src.Dispose(); $src = $dst
  }
  $fmt = if ($s.file -like '*.jpg') { [Drawing.Imaging.ImageFormat]::Jpeg } else { [Drawing.Imaging.ImageFormat]::Png }
  $src.Save($s.file, $fmt); $src.Dispose()
}
function Test-Password {
  # A classic Windows password box, then UI Automation (browsers and newer programs say IsPassword themselves)
  if ([DocketScreen]::PasswordEdit()) { return $true }
  try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; return [bool][Windows.Automation.AutomationElement]::FocusedElement.Current.IsPassword } catch { return $false }
}
if ($r.before) { Save-Shot $r.before }
switch ($r.op) {
  'screens' { '{"ok":true,"screens":' + [DocketScreen]::Monitors() + '}'; break }
  'shot' { Save-Shot $r; '{"ok":true}'; break }
  'move' { [DocketScreen]::Move($r.x, $r.y); '{"ok":true}'; break }
  'click' { [DocketScreen]::Click($r.x, $r.y, [string]$r.button, [int]$r.count); '{"ok":true}'; break }
  'drag' { [DocketScreen]::Drag($r.x, $r.y, $r.x2, $r.y2, [string]$r.button); '{"ok":true}'; break }
  'scroll' { [DocketScreen]::Scroll($r.x, $r.y, $r.dx, $r.dy); '{"ok":true}'; break }
  'type' { if (Test-Password) { '{"error":"password"}' } else { [DocketScreen]::Type([string]$r.text); '{"ok":true}' }; break }
  'keys' { if ($r.guard -and (Test-Password)) { '{"error":"password"}' } else { [DocketScreen]::Keys([int[]]$r.codes); '{"ok":true}' }; break }
  default { '{"error":"unknown request"}' }
}
} catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
`;

const MAC_SCREEN = String.raw`ObjC.import('AppKit'); ObjC.import('CoreGraphics'); ObjC.import('Carbon');
function run(argv) {
  const r = JSON.parse(argv[0]);
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const post = (e) => { $.CGEventPost(0, e); delay(0.02); };
  const mouse = (type, x, y, button, clicks) => {
    const e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), button);
    if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks); // kCGMouseEventClickState: 2 makes a double click
    post(e);
  };
  const BTN = { left: [1, 2, 0, 6], right: [3, 4, 1, 7], middle: [25, 26, 2, 27] }; // down, up, button number, dragged
  const shot = (s) => {
    app.doShellScript('screencapture -x -t ' + (s.file.endsWith('.jpg') ? 'jpg' : 'png') + ' -R' + [s.x, s.y, s.w, s.h].join(',') + ' ' + q(s.file));
    app.doShellScript('sips -z ' + s.th + ' ' + s.tw + ' ' + q(s.file) + ' >/dev/null');
  };
  const secure = () => !!$.IsSecureEventInputEnabled(); // a password field has the keyboard
  try {
    if (r.before) shot(r.before);
    if (r.op === 'screens') {
      const list = $.NSScreen.screens, main = list.objectAtIndex(0).frame, out = [];
      for (let i = 0; i < list.count; i++) {
        const s = list.objectAtIndex(i), f = s.frame;
        out.push({ x: f.origin.x, y: main.size.height - f.origin.y - f.size.height, w: f.size.width, h: f.size.height, primary: i === 0, scale: s.backingScaleFactor });
      }
      return JSON.stringify({ ok: true, screens: out });
    }
    if (r.op === 'shot') { shot(r); return '{"ok":true}'; }
    if (r.op === 'move') { mouse(5, r.x, r.y, 0); return '{"ok":true}'; }
    if (r.op === 'click') {
      const b = BTN[r.button] || BTN.left; mouse(5, r.x, r.y, 0);
      for (let n = 1; n <= r.count; n++) { mouse(b[0], r.x, r.y, b[2], n); mouse(b[1], r.x, r.y, b[2], n); }
      return '{"ok":true}';
    }
    if (r.op === 'drag') {
      const b = BTN[r.button] || BTN.left; mouse(5, r.x, r.y, 0); mouse(b[0], r.x, r.y, b[2], 1);
      for (let s = 1; s <= 20; s++) mouse(b[3], r.x + (r.x2 - r.x) * s / 20, r.y + (r.y2 - r.y) * s / 20, b[2]);
      mouse(b[1], r.x2, r.y2, b[2], 1); return '{"ok":true}';
    }
    if (r.op === 'scroll') { mouse(5, r.x, r.y, 0); post($.CGEventCreateScrollWheelEvent2(null, 1, 2, -r.dy, -r.dx, 0)); return '{"ok":true}'; }
    if (r.op === 'type') { if (secure()) return '{"error":"password"}'; Application('System Events').keystroke(r.text); return '{"ok":true}'; }
    if (r.op === 'keys') {
      if (r.guard && secure()) return '{"error":"password"}';
      const FLAG = { 55: 0x100000, 56: 0x20000, 59: 0x40000, 58: 0x80000 }; // cmd, shift, ctrl, option
      const key = (k, down, flags) => { const e = $.CGEventCreateKeyboardEvent(null, k, down); $.CGEventSetFlags(e, flags); post(e); };
      let flags = 0;
      for (const k of r.codes) { flags |= FLAG[k] || 0; key(k, true, flags); }
      for (const k of r.codes.slice().reverse()) { flags &= ~(FLAG[k] || 0); key(k, false, flags); }
      return '{"ok":true}';
    }
    return '{"error":"unknown request"}';
  } catch (e) { return JSON.stringify({ error: String(e.message || e) }); }
}
`;

// The badge shown on the screen itself while a session controls it, on top of every window, with a Stop button that
// prints "stop" (the person may be watching the other program, not Docket). It never takes the keyboard from the
// program being worked on, and closes when Docket's process (owner) is gone. Windows only for now: on a Mac the
// indicator is Docket's own page.
export function screenBadgeCommand(script, text, platform = process.platform, owner = process.pid) {
  if (platform !== 'win32') return null;
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, Buffer.from(String(text), 'utf8').toString('base64'), String(owner)] };
}
export const SCREEN_BADGE = { file: 'screen-badge.ps1', text: String.raw`param([string]$Text, [int]$Owner)
$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Text))
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Windows.Forms;
public class DocketBadge : Form {
  public DocketBadge(string text) {
    FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual;
    BackColor = Color.FromArgb(196, 64, 24);
    var row = new FlowLayoutPanel(); row.AutoSize = true; row.WrapContents = false; row.BackColor = BackColor;
    var label = new Label(); label.Text = text; label.ForeColor = Color.White; label.AutoSize = true; label.Font = new Font("Segoe UI", 10f, FontStyle.Bold); label.Margin = new Padding(0, 7, 10, 0);
    var stop = new Button(); stop.Text = "Stop"; stop.AutoSize = true; stop.FlatStyle = FlatStyle.Flat; stop.BackColor = Color.White; stop.ForeColor = Color.Black; stop.Font = new Font("Segoe UI", 10f);
    stop.Click += delegate { Console.Out.WriteLine("stop"); Console.Out.Flush(); };
    row.Controls.Add(label); row.Controls.Add(stop); Controls.Add(row);
    row.Location = new Point(10, 4); ClientSize = new Size(row.PreferredSize.Width + 14, row.PreferredSize.Height + 8);
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; return p; } } // no activate, tool window, topmost
  protected override void OnShown(EventArgs e) { base.OnShown(e); var a = Screen.PrimaryScreen.WorkingArea; Location = new Point(a.Left + (a.Width - Width) / 2, a.Top + 6); }
}
'@
$f = New-Object DocketBadge $t
# Gone with the Docket that showed it, even one that crashed.
$timer = New-Object Windows.Forms.Timer; $timer.Interval = 2000
$timer.add_Tick({ if (-not (Get-Process -Id $Owner -ErrorAction SilentlyContinue)) { $f.Close() } }); $timer.Start()
[Windows.Forms.Application]::Run($f)
` };
// labs:end

// ---------- the profile folder (profile-sync.mjs) ----------
// The cloud folders a setup and a backup (#1788) can be kept in, in the order ☰ > Docket settings > Backup & restore suggests them:
// Google Drive for desktop first, then OneDrive, Dropbox, Box and iCloud Drive. Each service's own app moves the file; Docket only sees a
// folder. exists(path): whether a folder is there; list(dir): the names in a folder ([] when it can't be read).
// Windows: Google Drive streams to a drive letter (G: unless another was taken) with My Drive at its top, or mirrors to
// ~\My Drive; OneDrive sets %OneDrive% (and %OneDriveCommercial% for a work account); Dropbox is ~\Dropbox, or
// ~\Dropbox (Company) for a team; Box Drive is ~\Box; iCloud for Windows uses ~\iCloudDrive. macOS: each lives in
// ~/Library/CloudStorage (GoogleDrive-<account>/My Drive, OneDrive-<name>, Dropbox, Box-Box), older Dropbox in ~/Dropbox,
// iCloud in Mobile Documents.
export function cloudFolders({ platform = process.platform, home, env = process.env, exists, list = () => [] }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  const add = (kind, name, dir) => { if (dir && !out.some((x) => x.path.toLowerCase() === dir.toLowerCase()) && exists(dir)) out.push({ kind, name, path: dir }); };
  const named = (dir, re) => list(dir).filter((n) => re.test(n)).sort().map((n) => p.join(dir, n));
  if (platform === 'win32') {
    for (const l of 'GHIJKLMNOPQRSTUVWXYZDEF') add('google', 'Google Drive', `${l}:\\My Drive`);
    add('google', 'Google Drive', p.join(home, 'My Drive'));
    for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) add('onedrive', k === 'OneDriveCommercial' ? 'OneDrive (work)' : 'OneDrive', env[k]);
    for (const d of named(home, /^OneDrive( - .+)?$/)) add('onedrive', p.basename(d) === 'OneDrive' ? 'OneDrive' : 'OneDrive (work)', d);
    for (const d of named(home, /^Dropbox( \(.+\))?$/)) add('dropbox', 'Dropbox', d);
    add('box', 'Box', p.join(home, 'Box'));
    add('icloud', 'iCloud Drive', p.join(home, 'iCloudDrive'));
    return out;
  }
  const cs = p.join(home, 'Library', 'CloudStorage');
  for (const d of named(cs, /^GoogleDrive-/)) { add('google', 'Google Drive', p.join(d, 'My Drive')); const x = out.find((f) => f.path === p.join(d, 'My Drive')); if (x) x.account = p.basename(d).slice('GoogleDrive-'.length); }
  for (const d of named(cs, /^OneDrive/)) add('onedrive', ['OneDrive', 'OneDrive-Personal'].includes(p.basename(d)) ? 'OneDrive' : 'OneDrive (work)', d);
  for (const d of named(cs, /^Dropbox/)) add('dropbox', 'Dropbox', d);
  add('dropbox', 'Dropbox', p.join(home, 'Dropbox'));
  for (const d of named(cs, /^Box/)) add('box', 'Box', d);
  add('icloud', 'iCloud Drive', p.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  return out;
}

// Which Google account each Google Drive letter is, on Windows (#1813), so a computer signed in to two can tell them
// apart: Google Drive for desktop logs each account's id as it mounts it ("Account persistable_token: "<id>"" and then
// "mounted at 'G:'"), and keeps a folder per account id, where a company-managed account has emm_device_resource_id.
// logText: the log (%LOCALAPPDATA%\Google\DriveFS\Logs\drive_fs.txt); exists(path). Gives { 'G:': { id, managed } },
// the last mount of each letter winning. On a Mac the account is in the folder's name instead (cloudFolders).
export function googleDriveAccounts({ logText = '', driveFs = '', exists = () => false }) {
  const out = {};
  for (const m of String(logText).matchAll(/persistable_token: "(\d+)"\s*\r?\n\s*mounted at '([A-Za-z]:)'/g)) {
    out[m[2].toUpperCase()] = { id: m[1], managed: !!driveFs && exists(path.win32.join(driveFs, m[1], 'emm_device_resource_id')) };
  }
  return out;
}

// A folder path written on another computer, as this one might have it, best guess first, for a profile import to try
// in turn (the first that exists wins; when none does, the person is asked, with the first as the suggestion).
// from: { platform, home } of the computer that wrote it. A path in that home goes to the same place in this home
// (C:\Users\pat\Work\x <-> /Users/pat/Work/x); one elsewhere on a Windows drive goes to the same folder in this home on
// a Mac (C:\Projects\x -> ~/Projects/x); a Mac one outside the home goes on the C: drive (/opt/x -> C:\opt\x).
export function profilePathCandidates(file, { from, platform = process.platform, home }) {
  const fromWin = from?.platform === 'win32', p = platform === 'win32' ? path.win32 : path.posix;
  const src = String(file || '').trim();
  if (!src) return [];
  const norm = fromWin ? src.replace(/\//g, '\\') : src;
  const out = [];
  const add = (x) => { if (x && !out.includes(x)) out.push(x); };
  const fromHome = !from?.home ? '' : fromWin ? from.home.replace(/\//g, '\\').replace(/\\+$/, '') : from.home.replace(/\/+$/, '');
  const sep = fromWin ? '\\' : '/', low = (s) => fromWin ? s.toLowerCase() : s;
  const inHome = fromHome && (low(norm) === low(fromHome) || low(norm).startsWith(low(fromHome) + sep));
  const parts = (rest) => rest.split(sep).filter(Boolean);
  if (inHome) add(p.join(home, ...parts(norm.slice(fromHome.length))));
  if (fromWin === (platform === 'win32') && p.isAbsolute(norm)) add(src); // as written: C:/Work stays C:/Work
  const drive = /^[A-Za-z]:\\(.*)$/.exec(norm);
  if (!inHome && fromWin && platform !== 'win32' && drive) add(p.join(home, ...parts(drive[1])));
  if (!inHome && !fromWin && platform === 'win32' && norm.startsWith('/')) add(p.join('C:\\', ...parts(norm)));
  return out;
}

// Whether this computer runs on its battery, how full that is, and its power mode plugged in and on battery, for
// ☰ > Gauges > Performance (#935, #1117). Windows: one PowerShell call to Win32_Battery (a desktop has none) and the
// power mode overlay Settings > System > Power & battery > Power mode sets, kept per power source in the registry.
// macOS: pmset -g batt, whose first line says what it draws from ('AC Power', 'Battery Power' or 'UPS Power'), then
// pmset -g custom for Low Power Mode per power source. Elsewhere: none.
const POWER_SCHEMES = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes';
export function batteryCommand(platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command',
    '$b = @(Get-CimInstance Win32_Battery | Select-Object BatteryStatus,EstimatedChargeRemaining); ' +
    `$p = Get-ItemProperty '${POWER_SCHEMES}' -ErrorAction SilentlyContinue; ` +
    '[pscustomobject]@{ b = $b; ac = $p.ActiveOverlayAcPowerScheme; dc = $p.ActiveOverlayDcPowerScheme } | ConvertTo-Json -Compress -Depth 3'] };
  if (platform === 'darwin') return { cmd: 'sh', args: ['-c', 'pmset -g batt; pmset -g custom'] };
  return null;
}
// Windows' power mode overlays: none or all zeros is Balanced; another GUID (a maker's own mode) is 'other'.
const OVERLAYS = { '961cc777-2547-4f9d-8174-7d86181b8a7a': 'efficiency', '00000000-0000-0000-0000-000000000000': 'balanced',
  'ded574b5-45a0-4f42-8737-46345c09c238': 'performance' };
export const powerOverlay = (guid) => guid == null || guid === '' ? 'balanced' : OVERLAYS[String(guid).toLowerCase()] || 'other';
// pmset -g custom's mode in one section: lowpowermode 1 (or powermode 1) is Low Power Mode, powermode 2 High Power Mode.
function macMode(section) {
  if (!section) return null;
  const low = /^\s*lowpowermode\s+(\d)/m.exec(section)?.[1], mode = /^\s*powermode\s+(\d)/m.exec(section)?.[1];
  if (low == null && mode == null) return null;
  return low === '1' || mode === '1' ? 'efficiency' : mode === '2' ? 'performance' : 'balanced';
}
// The output of batteryCommand as { battery, onBattery, percent, acMode, dcMode }: battery false (and onBattery and
// percent null) when the computer has none. Win32_Battery's BatteryStatus is 1 while discharging, 4 or 5 when low or
// critical (still discharging), and 2, 3 or 6–11 on mains power; with two batteries, either discharging means on
// battery. acMode and dcMode are 'efficiency', 'balanced', 'performance' or 'other', null when not known.
export function parseBattery(text, platform = process.platform) {
  const none = { battery: false, onBattery: null, percent: null, acMode: null, dcMode: null };
  if (platform === 'win32') {
    let l; try { l = JSON.parse(String(text).trim() || 'null'); } catch { return none; }
    let modes = {};
    if (l && !Array.isArray(l) && 'b' in l) { modes = { acMode: powerOverlay(l.ac), dcMode: powerOverlay(l.dc) }; l = l.b; }
    const list = (Array.isArray(l) ? l : [l]).filter(Boolean);
    if (!list.length) return { ...none, ...modes };
    const pcts = list.map((b) => Number(b.EstimatedChargeRemaining)).filter((n) => Number.isFinite(n));
    return { ...none, battery: true, onBattery: list.some((b) => [1, 4, 5].includes(Number(b.BatteryStatus))),
      percent: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null, ...modes };
  }
  if (platform === 'darwin') {
    const t = String(text);
    const from = /drawing from '([^']+)'/i.exec(t)?.[1] || '';
    const pct = /InternalBattery[^\n]*?(\d{1,3})%/.exec(t);
    const section = (name) => new RegExp(`^${name}:[ \\t]*\\n((?:[ \\t]+\\S.*(?:\\n|$))*)`, 'm').exec(t)?.[1];
    const modes = { acMode: macMode(section('AC Power')), dcMode: macMode(section('Battery Power')) };
    if (!pct) return { ...none, ...modes }; // a desktop Mac (a UPS line alone does not count as a battery here)
    return { battery: true, onBattery: /battery/i.test(from), percent: Number(pct[1]), ...modes };
  }
  return none;
}
// The power mode in effect now: the battery one while on battery, else the plugged-in one.
export const powerModeNow = (p) => (p?.onBattery ? p.dcMode : p?.acMode) ?? null;
// What each mode is called where it is set.
export function powerModeName(mode, platform = process.platform) {
  const names = platform === 'darwin' ? { efficiency: 'Low Power Mode', balanced: 'Automatic', performance: 'High Power Mode', other: 'another mode' }
    : { efficiency: 'Best power efficiency', balanced: 'Balanced', performance: 'Best performance', other: 'a mode of its own' };
  return names[mode] || null;
}
// Whether the screen is locked, so Read aloud keeps quiet (#1173). Asked every few seconds, so it stays cheap and
// starts no PowerShell. Windows: the lock screen is LogonUI.exe, which runs only while a session is locked (or at
// Ctrl+Alt+Del); tasklist lists it with its session number, and session is this app's own (from sessionCommand), so
// another user's lock screen does not count. macOS: ioreg's IOConsoleUsers, where this user's entry has
// CGSSessionScreenIsLocked while locked, and kCGSSessionOnConsoleKey false while another user has the screen.
// Elsewhere: none, and the screen counts as unlocked.
export function lockCommand(platform = process.platform) {
  if (platform === 'win32') return { cmd: 'tasklist.exe', args: ['/FI', 'IMAGENAME eq LogonUI.exe', '/FO', 'CSV', '/NH'] };
  if (platform === 'darwin') return { cmd: 'ioreg', args: ['-n', 'Root', '-d1', '-a'] };
  return null;
}
// This app's own Windows session number, from tasklist's row for its process. Elsewhere none is needed.
export function sessionCommand(pid = process.pid, platform = process.platform) {
  return platform === 'win32' ? { cmd: 'tasklist.exe', args: ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'] } : null;
}
// tasklist's CSV rows ("name","pid","session name","session#","memory") as { name, pid, session }. Its "no tasks"
// line is in the computer's language and has no quotes, so it gives no rows.
const csvRows = (text) => String(text || '').split(/\r?\n/).map((l) => l.match(/"([^"]*)"/g)?.map((c) => c.slice(1, -1))).filter((c) => c && c.length >= 4)
  .map((c) => ({ name: c[0], pid: Number(c[1]), session: Number(c[3]) }));
export const parseSession = (text) => csvRows(text)[0]?.session ?? null;
// The output of lockCommand as true (locked), false (not), or null (it says neither: count it as unlocked).
// session: this app's Windows session (null: any LogonUI.exe counts); uid: this user's id on a Mac (null: the first user).
export function parseLocked(text, platform = process.platform, { session = null, uid = null } = {}) {
  if (platform === 'win32') return csvRows(text).some((r) => /^logonui\.exe$/i.test(r.name) && (session == null || r.session === session));
  if (platform !== 'darwin') return null;
  const t = String(text || '');
  if (!/IOConsoleUsers/.test(t)) return null;
  // Each console user is a <dict> (ioreg -a) or a {...} (plain ioreg).
  const users = [...t.matchAll(/<dict>((?:(?!<\/?dict>)[\s\S])*?)<\/dict>/g), ...t.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((u) => /kCGSSessionUserIDKey/.test(u));
  const val = (u, key) => {
    const m = new RegExp(`<key>${key}</key>\\s*<(true|false|integer>(\\d+))`).exec(u) || new RegExp(`"${key}"=(Yes|No|(\\d+))`).exec(u);
    return m ? (m[2] != null ? Number(m[2]) : /^(true|Yes)$/.test(m[1])) : null;
  };
  const user = users.find((u) => uid != null && val(u, 'kCGSSessionUserIDKey') === uid) || users[0];
  if (!user) return null;
  return val(user, 'CGSSessionScreenIsLocked') === true || val(user, 'kCGSSessionOnConsoleKey') === false;
}
// The one hint, while on battery in the slowest mode (#1117): what it does, and where to change it. Null otherwise.
export function powerHint(p, platform = process.platform) {
  if (!p?.onBattery || p.dcMode !== 'efficiency') return null;
  return platform === 'darwin' ? 'Low Power Mode is on while on battery, which slows Docket a lot. Change it in System Settings > Battery > Low Power Mode.'
    : 'Windows is set to Best power efficiency on battery, which slows Docket a lot. Change it in Settings > System > Power & battery > Power mode.';
}

// On battery Windows slows background programs down (power throttling, EcoQoS), and the app's event loop stalled for
// seconds at a time while the processor sat mostly idle (#1061). This opts programs out of that, the way a program
// asks for itself: SetProcessInformation(ProcessPowerThrottling) with EXECUTION_SPEED in the control mask and not in
// the state mask. One hidden PowerShell call: pids are done as given, and the direct children of each of parents (the
// runner's session programs) are found and done too, all but skip (done before) and the PowerShell itself. on false
// hands them back to Windows (an empty control mask: Windows decides again). Each line it prints is
// "<pid> <name> ok <control> <state>" (the masks read back afterwards) or "<pid> <name> fail <Windows error>".
// macOS has no such throttling for a program to opt out of, and elsewhere there is none: null.
const UNTHROTTLE_CS = `using System; using System.Runtime.InteropServices;
public static class DocketPower {
  [StructLayout(LayoutKind.Sequential)] public struct PT { public uint Version; public uint ControlMask; public uint StateMask; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetProcessInformation(IntPtr h, int cls, ref PT info, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessInformation(IntPtr h, int cls, ref PT info, int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string Set(int pid, uint control) {
    IntPtr h = OpenProcess(0x1200, false, pid); // PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION
    if (h == IntPtr.Zero) return "fail " + Marshal.GetLastWin32Error();
    try {
      PT p = new PT(); p.Version = 1; p.ControlMask = control; p.StateMask = 0; // ProcessPowerThrottling = 4, EXECUTION_SPEED = 1
      if (!SetProcessInformation(h, 4, ref p, Marshal.SizeOf(p))) return "fail " + Marshal.GetLastWin32Error();
      PT q = new PT(); q.Version = 1;
      return GetProcessInformation(h, 4, ref q, Marshal.SizeOf(q)) ? "ok " + q.ControlMask + " " + q.StateMask : "ok";
    } finally { CloseHandle(h); }
  }
}`;
export function unthrottleCommand({ pids = [], parents = [], skip = [], on = true } = {}, platform = process.platform) {
  if (platform !== 'win32') return null;
  const nums = (l) => [...new Set(l.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const own = nums(pids), up = nums(parents), done = nums(skip);
  if (!own.length && !up.length) return null;
  const script = [
    `Add-Type -TypeDefinition @'\n${UNTHROTTLE_CS}\n'@`,
    `$pids = @(${own.join(',')}); $skip = @(${done.join(',')}, $PID)`,
    up.length ? `$pids += @(Get-CimInstance Win32_Process -Filter "${up.map((p) => `ParentProcessId=${p}`).join(' OR ')}" | ForEach-Object { [int]$_.ProcessId })` : '',
    `foreach ($p in ($pids | Select-Object -Unique)) { if ($skip -contains $p) { continue }`,
    `  $n = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName; if (-not $n) { continue }`,
    `  "$p $n " + [DocketPower]::Set($p, ${on ? 1 : 0}) }`,
  ].filter(Boolean).join('\n');
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(script)] };
}
// The output of unthrottleCommand as [{ pid, name, ok, error }]: ok when the opt-out took (and, where Windows read
// it back, the state mask no longer holds EXECUTION_SPEED); error is Windows' error number when it did not.
export function parseUnthrottle(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim().match(/^(\d+) (\S+) (ok|fail)(?: (\d+))?(?: (\d+))?$/)).filter(Boolean)
    .map((m) => m[3] === 'fail' ? { pid: Number(m[1]), name: m[2], ok: false, error: Number(m[4]) || 0 }
      : { pid: Number(m[1]), name: m[2], ok: m[5] === undefined || !(Number(m[5]) & 1) });
}

// ---------- a fresh environment for each app start (supervisor.mjs) ----------
// supervisor.mjs can run for days, and what it was started with would otherwise reach every app and runner it
// starts, however often Docket restarts. So on each app start it reads the person's variables as Windows keeps them
// (HKCU\Environment, HKLM's Session Manager\Environment for the computer's, and HKCU\Volatile Environment for the
// sign-in's own, such as USERNAME and USERPROFILE), unexpanded, as JSON in UTF-8.
// Other systems have nothing like it: on a Mac the launchd job's variables are what Docket gets (null here).
export function envReadCommand(platform = process.platform) {
  if (platform !== 'win32') return null;
  return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "function Get-EnvValues($k) { $key = Get-Item -LiteralPath $k; @($key.GetValueNames() | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{ name = $_; kind = $key.GetValueKind($_).ToString(); value = [string]$key.GetValue($_, '', 'DoNotExpandEnvironmentNames') } }) }",
    "ConvertTo-Json -Depth 3 -Compress @{ user = Get-EnvValues 'HKCU:\\Environment'; volatile = Get-EnvValues 'HKCU:\\Volatile Environment'; system = Get-EnvValues 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment' }"].join('; ')] };
}
// envReadCommand's output as { user, system, volatile }, each [{ name, kind, value }]; null when it cannot be read.
export function parseEnvRead(text) {
  let j; try { j = JSON.parse(String(text).trim()); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const list = (l) => (Array.isArray(l) ? l : l ? [l] : []).filter((v) => v && v.name).map((v) => ({ name: String(v.name), kind: String(v.kind || 'String'), value: String(v.value ?? '') }));
  return { user: list(j.user), system: list(j.system), volatile: list(j.volatile) };
}
// The environment to start the app with, built as Windows builds it at sign-in: current (the supervisor's own) with
// the computer's variables over it, then the sign-in's (its USERNAME over the computer's USERNAME=SYSTEM), then the
// person's, REG_EXPAND_SZ values expanded, and the person's Path added after the computer's. Windows hands out TEMP
// and TMP as short (8.3) paths: when samePath(current, new) says they are one folder, the current value stays. managed: the names
// (upper case) the registry gave before; one gone from the registry since was deleted, so it is dropped. Any
// other name that is not in the registry was set for this Docket alone (PORTAL_PORT for a test copy, say) and stays.
// extraPath goes at the end of Path (the runtime\ folders of a copy from Docket-Setup.exe, as start-hidden.ps1 does).
// Gives { env, names (managed for next time), changed, dropped }. Not Windows, or nothing read: current as it is.
export function freshEnv({ current, read, managed = [], extraPath = [], samePath = (a, b) => a === b, platform = process.platform }) {
  if (platform !== 'win32' || !read) return { env: { ...current }, names: [...managed], changed: [], dropped: [] };
  const up = (n) => n.toUpperCase();
  const volatile = read.volatile || [];
  const regNames = new Set([...read.system, ...volatile, ...read.user].map((v) => up(v.name)));
  const gone = new Set(managed.map(up).filter((n) => !regNames.has(n)));
  const env = {};
  for (const [k, v] of Object.entries(current)) if (!gone.has(up(k)) && !regNames.has(up(k))) env[k] = v;
  const keyOf = (n) => Object.keys(env).find((k) => up(k) === up(n));
  const set = (n, v) => { const k = keyOf(n); if (k !== undefined) delete env[k]; env[n] = v; };
  const expand = (s) => s.replace(/%([^%;\\/]+)%/g, (m, n) => { const k = keyOf(n); return k === undefined ? m : env[k]; });
  let systemPath = '';
  for (const [list, user] of [[read.system, false], [volatile, false], [read.user, true]]) {
    // Plain values first, so an expanding one can use any of them, as Windows does.
    for (const v of [...list.filter((x) => x.kind !== 'ExpandString'), ...list.filter((x) => x.kind === 'ExpandString')]) {
      let value = v.kind === 'ExpandString' ? expand(v.value) : v.value;
      if (up(v.name) === 'PATH') {
        if (!user) systemPath = value;
        else value = [systemPath.replace(/;+$/, ''), value].filter(Boolean).join(';');
      }
      set(v.name, value);
    }
  }
  if (extraPath.length) { const k = keyOf('PATH') || 'Path'; env[k] = [String(env[k] || '').replace(/;+$/, ''), ...extraPath].filter(Boolean).join(';'); }
  const was = (n) => { const k = Object.keys(current).find((x) => up(x) === up(n)); return k === undefined ? undefined : current[k]; };
  for (const n of ['TEMP', 'TMP']) { const k = keyOf(n), old = was(n); if (k !== undefined && old !== undefined && old !== env[k] && samePath(old, env[k])) env[k] = old; }
  return { env, names: [...new Set([...managed.map(up), ...regNames])], changed: Object.keys(env).filter((k) => was(k) !== env[k]), dropped: Object.keys(current).filter((k) => gone.has(up(k))) };
}
// The folders on the PATH Windows keeps now (envReadCommand's read, the computer's Path then the person's, expanded as
// freshEnv does) that current's PATH lacks, in order. An installer that adds its folder to the person's Path (winget
// without Developer Mode, #1706) does not change the PATH of a program already running. Not Windows, or nothing read: [].
export function savedPathAdds({ current, read, platform = process.platform }) {
  if (platform !== 'win32' || !read) return [];
  const pathOf = (env) => { const k = Object.keys(env).find((x) => x.toUpperCase() === 'PATH'); return String(k ? env[k] : ''); };
  const clean = (d) => d.trim().replace(/^"(.*)"$/, '$1');
  const key = (d) => clean(d).replace(/[\\/]+$/, '').toLowerCase();
  const have = new Set(pathOf(current).split(';').map(key));
  const adds = [];
  for (const d of pathOf(freshEnv({ current, read, platform }).env).split(';')) {
    const k = key(d);
    if (!k || k.includes('%') || have.has(k)) continue;
    have.add(k); adds.push(clean(d));
  }
  return adds;
}
// The node to start the app with: the first one on env's PATH, so a Node.js upgrade that moved it is picked up;
// fallback (the supervisor's own) when none is found. exists(file) says whether a file is there.
export function findNode({ env, exists, fallback, platform = process.platform }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const k = Object.keys(env).find((x) => (platform === 'win32' ? x.toUpperCase() : x) === 'PATH');
  for (const dir of String(k ? env[k] : '').split(platform === 'win32' ? ';' : ':')) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!d || !p.isAbsolute(d)) continue;
    const file = p.join(d, platform === 'win32' ? 'node.exe' : 'node');
    if (exists(file)) return file;
  }
  return fallback;
}

// Where Claude Code keeps a home's sign-in (the Vanilla desk copies it, vanilla.mjs). Windows and Linux: the
// .credentials.json file in the home. macOS: the login keychain, under "Claude Code-credentials", with the first 8
// hex digits of the SHA-256 of the home's path added for a home other than the standard ~/.claude (CLAUDE_CONFIG_DIR
// set), stored for the user's account name. Not yet checked on a Mac (#1210).
export function claudeSignInStore({ home, standard = false, platform = process.platform, user = '' }) {
  if (platform !== 'darwin') return { kind: 'file', file: path.join(home, '.credentials.json') };
  const service = 'Claude Code-credentials' + (standard ? '' : '-' + createHash('sha256').update(home).digest('hex').slice(0, 8));
  return { kind: 'keychain', service, account: user };
}
// The commands that read and write one keychain entry (macOS's security program). Writing replaces it (-U).
export const keychainReadCommand = ({ service }) => ({ cmd: 'security', args: ['find-generic-password', '-s', service, '-w'] });
export const keychainWriteCommand = ({ service, account }, secret) => ({ cmd: 'security', args: ['add-generic-password', '-U', '-a', account, '-s', service, '-w', secret] });

// ---------- the backup passphrase (#1788) ----------
// Kept on this computer so nightly backups can lock fresh sign-ins without asking. Windows: protected for this Windows
// user by DPAPI (ConvertFrom-SecureString), and the protected text kept in Docket's state; it goes in and out through
// a variable, never on a command line. macOS: the login Keychain. Elsewhere: not kept (null).
export const BACKUP_KEYCHAIN = { service: 'Docket backup passphrase', account: 'docket' };
export function passphraseKeepCommand(pass, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', 'ConvertFrom-SecureString (ConvertTo-SecureString -String $env:DOCKET_PASS -AsPlainText -Force)'], env: { DOCKET_PASS: pass }, stored: 'output' };
  if (platform === 'darwin') return { ...keychainWriteCommand(BACKUP_KEYCHAIN, pass), env: {}, stored: 'keychain' };
  return null;
}
export function passphraseReadCommand(blob, platform = process.platform) {
  if (platform === 'win32') return blob ? { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', '$s = ConvertTo-SecureString $env:DOCKET_BLOB; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))'], env: { DOCKET_BLOB: blob } } : null;
  if (platform === 'darwin') return { ...keychainReadCommand(BACKUP_KEYCHAIN), env: {} };
  return null;
}
export const passphraseForgetCommand = (platform = process.platform) => platform === 'darwin' ? { cmd: 'security', args: ['delete-generic-password', '-s', BACKUP_KEYCHAIN.service], env: {} } : null;

// ---------- the Azure DevOps token (#1270) ----------
// Where Docket keeps AZURE_DEVOPS_EXT_PAT for the user, so the next start has it too. Windows: the user variable
// (HKCU\Environment), which the supervisor hands each app start (freshEnv). macOS: the LaunchAgent install-mac.sh
// writes, whose EnvironmentVariables launchd gives Docket. The token reaches the command in the variable named
// secretVar, never on Windows' command line; plutil takes it as an argument (as keychainWriteCommand does).
// null where Docket has no such place (it is then kept only until Docket restarts). needs: a file that must exist.
export const macLaunchAgent = (home) => path.posix.join(home, 'Library', 'LaunchAgents', 'local.docket.plist');
export function adoPatSaveCommand({ platform = process.platform, home } = {}) {
  if (platform === 'win32') return { cmd: 'powershell.exe', secretVar: 'DOCKET_ADO_PAT', args: ['-NoProfile', '-NonInteractive', '-Command',
    "[Environment]::SetEnvironmentVariable('AZURE_DEVOPS_EXT_PAT', $env:DOCKET_ADO_PAT, 'User')"] };
  if (platform === 'darwin') return { cmd: '/bin/sh', secretVar: 'DOCKET_ADO_PAT', needs: macLaunchAgent(home), args: ['-c',
    'plutil -replace EnvironmentVariables.AZURE_DEVOPS_EXT_PAT -string "$DOCKET_ADO_PAT" "$1"', 'sh', macLaunchAgent(home)] };
  return null;
}
// Reading it back, for a token saved after Docket started: the command, and its answer as the token ('' for none).
export function adoPatReadCommand({ platform = process.platform, home } = {}) {
  if (platform === 'win32') return { cmd: 'reg', args: ['query', 'HKCU\\Environment', '/v', 'AZURE_DEVOPS_EXT_PAT'] };
  if (platform === 'darwin') return { cmd: 'plutil', args: ['-extract', 'EnvironmentVariables.AZURE_DEVOPS_EXT_PAT', 'raw', '-o', '-', macLaunchAgent(home)] };
  return null;
}
export function parseAdoPatRead(text, platform = process.platform) {
  if (platform === 'win32') return String(text || '').match(/AZURE_DEVOPS_EXT_PAT\s+REG_(?:EXPAND_)?SZ\s+(\S+)/)?.[1] || '';
  return platform === 'darwin' ? String(text || '').trim() : '';
}
// The user's own Azure DevOps sign-in, borrowed only when a desk turns it on: git's (Git Credential Manager keeps an
// Entra token or a PAT for dev.azure.com, in Windows' Credential Manager or the macOS keychain) and the Azure CLI's.
// Neither may ask anything: git and its helper are told never to prompt. az is a .cmd file on Windows, which Node
// starts only through cmd.exe. 499b84ac-... is Azure DevOps' own resource id.
export const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6aa798d';
export function adoSignInCommands(org, platform = process.platform) {
  const az = ['account', 'get-access-token', '--resource', ADO_RESOURCE, '--output', 'json'];
  return [
    { kind: 'git', cmd: 'git', args: ['credential', 'fill'], input: `protocol=https\nhost=dev.azure.com\npath=${org}\n\n`,
      env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' } },
    platform === 'win32' ? { kind: 'az', cmd: 'cmd.exe', args: ['/d', '/s', '/c', 'az', ...az] } : { kind: 'az', cmd: 'az', args: az },
  ];
}

// ---------- Git, when the PATH has none (#1393) ----------
// IT can take Git for Windows off a computer while a Docket cloned with git still needs it: for its own updates, the
// borrowed Azure DevOps sign-in, repo details on rows and plugins from git sources. Then Docket uses a Git found
// elsewhere: its own (runtime\git beside the Docket folder, where Docket-Setup.exe puts MinGit and where ☰ > About >
// Get Docket's own Git unpacks PortableGit), Visual Studio's, or Git for Windows taken off the PATH. With none of those,
// the app gets its own by itself (#1438). On a Mac only the PATH's git counts; ☰ points to the Xcode command line tools.
export const GIT_SOURCES = { path: 'on the PATH', own: "Docket's own", vs: "Visual Studio's", gfw: 'Git for Windows, not on the PATH' };
export const MAC_GIT_HINT = 'Install the Xcode command line tools (xcode-select --install in Terminal), then restart Docket.';
export const ownGitFolder = (root) => path.win32.join(path.win32.dirname(root), 'runtime', 'git');
// vswhere listing every Visual Studio, Build Tools and previews too, newest first, one installation folder a line.
export function vsInstallsCommand(env = process.env) {
  return { cmd: vswhereCommand(env).cmd, args: ['-all', '-prerelease', '-sort', '-products', '*', '-property', 'installationPath', '-utf8', '-nologo'] };
}
// Visual Studio in its usual folders, for when vswhere is not there: <Program Files>\Microsoft Visual Studio\<year or
// version>\<edition>, newest first. list(dir) gives a folder's names, [] when there is none.
export function vsUsualInstalls({ env = process.env, list }) {
  const out = [];
  for (const pf of new Set([env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'])) {
    const base = path.win32.join(pf, 'Microsoft Visual Studio');
    for (const year of list(base).filter((n) => /^\d+$/.test(n)).sort((a, b) => b - a)) {
      for (const ed of list(path.win32.join(base, year))) out.push(path.win32.join(base, year, ed));
    }
  }
  return out;
}
const VS_GIT = ['Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'TeamFoundation', 'Team Explorer', 'Git', 'cmd'];
// The folders Git for Windows installs in (each holding a Git folder): for everyone, 32-bit, or for one person.
const gfwParents = (env) => [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean);
// The folders holding a git.exe to try after the PATH's, in order: [{ dir, source }].
export function gitPlaces({ root, env = process.env, vsInstalls = [] }) {
  const p = path.win32, gfw = gfwParents(env);
  const places = [{ dir: p.join(ownGitFolder(root), 'cmd'), source: 'own' }, ...vsInstalls.map((d) => ({ dir: p.join(d, ...VS_GIT), source: 'vs' })),
    ...gfw.map((d) => ({ dir: p.join(d, 'Git', 'cmd'), source: 'gfw' }))];
  const seen = new Set();
  return places.filter((x) => !seen.has(x.dir.toLowerCase()) && seen.add(x.dir.toLowerCase()));
}
// Which Git a folder on the PATH is: Docket's own, Visual Studio's (the supervisor puts either there), or the PATH's.
export function gitSourceOf(dir, { root }) {
  const d = String(dir || '').toLowerCase(), own = ownGitFolder(root).toLowerCase();
  if (d === own || d.startsWith(own + '\\')) return 'own';
  return /\\microsoft visual studio\\/.test(d) ? 'vs' : 'path';
}
// A failure to run git in words. e: the error spawn gave (code ENOENT: not there), or { out } from a git that started
// and failed. Windows refuses a program blocked by AppLocker or Software Restriction Policies with access denied
// (EACCES, EPERM) or an unknown error, or the program says it is blocked by group policy.
export function gitErrorWords(e) {
  const text = `${e?.message || ''} ${e?.out || ''}`;
  if (e?.code === 'ENOENT') return 'not found';
  if (['EACCES', 'EPERM', 'UNKNOWN'].includes(e?.code) || /group policy|blocked by|administrator has blocked|software restriction|applocker/i.test(text))
    return 'Windows would not run it: blocked by company policy (AppLocker, Software Restriction Policies or antivirus)';
  return `it did not run: ${text.trim().split('\n')[0] || 'no answer'}`.slice(0, 300);
}
// The folder of the first git.exe (git on a Mac) on env's PATH, '' for none.
function gitOnPath(env, exists, platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const k = Object.keys(env).find((x) => (platform === 'win32' ? x.toUpperCase() : x) === 'PATH');
  for (const dir of String(k ? env[k] : '').split(platform === 'win32' ? ';' : ':')) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (d && p.isAbsolute(d) && exists(p.join(d, platform === 'win32' ? 'git.exe' : 'git'))) return d;
  }
  return '';
}
// The Git to use. run(file, args, env) runs a program and gives { ok, out } or { ok: false, error }; exists(file);
// vsInstalls() lists Visual Studio's installation folders, asked only when the PATH's git can't be run. Gives
// { ok, source, label, dir, exe, version, onPath, tried: [{ dir, source, error }], note }. onPath false: dir must go on
// the PATH (withGitOnPath) for a plain `git` to be this one.
export function findGit({ root, env = process.env, platform = process.platform, run, exists, vsInstalls = () => [] }) {
  const version = (out) => String(out || '').match(/git version (\S+)/)?.[1] || '';
  const tried = [], pathDir = gitOnPath(env, exists, platform);
  const first = run('git', ['--version'], env);
  if (first.ok) {
    const source = platform === 'win32' ? gitSourceOf(pathDir, { root }) : 'path';
    return { ok: true, source, label: GIT_SOURCES[source], dir: pathDir, exe: 'git', version: version(first.out), onPath: true, tried };
  }
  tried.push({ dir: pathDir || 'PATH', source: 'path', error: gitErrorWords(first.error) });
  const none = { ok: false, source: '', label: '', dir: '', exe: '', version: '', onPath: false, tried };
  if (platform !== 'win32') return { ...none, note: MAC_GIT_HINT };
  let installs = [];
  try { installs = vsInstalls() || []; } catch {}
  for (const place of gitPlaces({ root, env, vsInstalls: installs })) {
    const exe = path.win32.join(place.dir, 'git.exe');
    if (!exists(exe)) continue;
    const r = run(exe, ['--version'], env);
    if (r.ok) return { ok: true, source: place.source, label: GIT_SOURCES[place.source], dir: place.dir, exe, version: version(r.out), onPath: false, tried };
    tried.push({ dir: place.dir, source: place.source, error: gitErrorWords(r.error) });
  }
  return { ...none, note: "Docket gets its own Git (PortableGit, from Git for Windows on GitHub, or Docket's signed copy of it) into a folder beside the Docket folder by itself." };
}
// run, exists and vsInstalls for findGit and findBash on this computer: programs run for real, Visual Studio found with
// vswhere and in its usual folders.
function thisComputer(env) {
  const run = (file, args, e) => {
    try { return { ok: true, out: execFileSync(file, args, { env: e, encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }) }; }
    catch (error) { return { ok: false, out: '', error: { code: error.code, message: error.message, out: String(error.stderr || '') } }; }
  };
  const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  const vsInstalls = () => {
    const c = vsInstallsCommand(env), r = fs.existsSync(c.cmd) ? run(c.cmd, c.args, env) : { ok: false };
    return [...(r.ok ? r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []), ...vsUsualInstalls({ env, list })];
  };
  return { run, exists: (f) => fs.existsSync(f), vsInstalls };
}
// findGit on this computer, for the app and the supervisor.
export function lookForGit({ root, env = process.env, platform = process.platform }) {
  return findGit({ root, env, platform, ...thisComputer(env) });
}
// env with dir first on its PATH (whatever case the name has), so a plain `git` finds that one.
export function withGitOnPath(env, dir, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const k = Object.keys(env).find((x) => (platform === 'win32' ? x.toUpperCase() : x) === 'PATH') || 'PATH';
  return { ...env, [k]: [dir, ...String(env[k] || '').split(sep).filter((d) => d && d.toLowerCase() !== dir.toLowerCase())].join(sep) };
}
// Docket's own Git: the newest 64-bit PortableGit from Git for Windows' latest release, checked against the SHA-256
// GitHub lists for it. Unlike MinGit (what Docket-Setup.exe carries) it has bash, so one download gives Docket its git
// and Claude sessions their Bash tool (#1408).
export const GIT_RELEASE = 'https://api.github.com/repos/git-for-windows/git/releases/latest';
export function pickPortableGit(release) {
  const asset = (release?.assets || []).find((a) => /^PortableGit-[\d.]+(\.windows\.\d+)?-64-bit\.7z\.exe$/.test(a.name));
  if (!asset) throw new Error(`No 64-bit PortableGit in Git for Windows ${release?.tag_name || '(no release found)'}`);
  const sha256 = String(asset.digest || '').match(/^sha256:([0-9a-f]{64})$/i)?.[1]?.toLowerCase();
  if (!sha256) throw new Error(`GitHub lists no SHA-256 for ${asset.name}, so it was not downloaded`);
  return { name: asset.name, url: asset.browser_download_url, sha256, tag: release.tag_name || '' };
}
// PortableGit is a self-unpacking 7-Zip program: -o the folder to unpack into, -y with no questions asked.
export const portableGitCommand = (exe, dest) => ({ cmd: exe, args: [`-o${dest}`, '-y'] });

// ---------- a bash for Claude sessions, when Git for Windows is missing (#1408) ----------
// Claude Code's Bash tool on Windows runs Git's bash: CLAUDE_CODE_GIT_BASH_PATH (a bash.exe or sh.exe), else Git for
// Windows in Program Files or beside the PATH's git. With Git for Windows removed, Docket gives the Claude sessions it
// starts one found elsewhere: Docket's own Git (PortableGit has bash, MinGit has none), Visual Studio's (it carries
// only usr\bin\sh.exe, the same bash), or Git for Windows taken off the PATH. A CLAUDE_CODE_GIT_BASH_PATH of the
// person's own is left as it is. A Mac has its own bash, so nothing is needed there.
export const BASH_SOURCES = { user: 'your own CLAUDE_CODE_GIT_BASH_PATH', path: "the PATH's Git", own: "Docket's own Git", vs: "Visual Studio's Git", gfw: 'Git for Windows, not on the PATH' };
const BASH_IN_GIT = [['bin', 'bash.exe'], ['usr', 'bin', 'bash.exe'], ['usr', 'bin', 'sh.exe']];
// The Git folders to look in for a bash, in order: [{ root, source }]. pathGit: the folder of the PATH's git.exe when
// it is the person's own Git (gitSourceOf 'path'), so the bash Claude Code would find by itself still comes first.
export function bashPlaces({ root, env = process.env, vsInstalls = [], pathGit = '' }) {
  const p = path.win32, gitRoot = (dir) => dir.replace(/\\(cmd|bin|mingw(32|64)\\bin)\\?$/i, '');
  const places = [...(pathGit ? [{ root: gitRoot(pathGit), source: 'path' }] : []), { root: ownGitFolder(root), source: 'own' },
    ...vsInstalls.map((d) => ({ root: p.join(d, ...VS_GIT.slice(0, -1)), source: 'vs' })), ...gfwParents(env).map((d) => ({ root: p.join(d, 'Git'), source: 'gfw' }))];
  const seen = new Set();
  return places.filter((x) => !seen.has(x.root.toLowerCase()) && seen.add(x.root.toLowerCase()));
}
// The bash for Claude sessions; null on a Mac. run, exists and vsInstalls as for findGit. Gives { ok, source, label,
// exe, version, tried: [{ exe, source, error }], note }; exe goes in the sessions' CLAUDE_CODE_GIT_BASH_PATH.
export function findBash({ root, env = process.env, platform = process.platform, run, exists, vsInstalls = () => [], pathGit = '' }) {
  if (platform !== 'win32') return null;
  const yours = env.CLAUDE_CODE_GIT_BASH_PATH, tried = [];
  if (yours) return { ok: exists(yours), source: 'user', label: BASH_SOURCES.user, exe: yours, version: '', tried,
    note: exists(yours) ? '' : `${yours} is not there, so Claude Code looks for Git's bash by itself. Docket leaves your setting as it is.` };
  let installs = [];
  try { installs = vsInstalls() || []; } catch {}
  for (const place of bashPlaces({ root, env, vsInstalls: installs, pathGit })) {
    const exe = BASH_IN_GIT.map((f) => path.win32.join(place.root, ...f)).find((f) => exists(f));
    if (!exe) continue;
    const r = run(exe, ['--version'], env);
    if (r.ok) return { ok: true, source: place.source, label: BASH_SOURCES[place.source], exe, version: String(r.out || '').match(/version (\d[^\s(]*)/)?.[1] || '', tried, note: '' };
    tried.push({ exe, source: place.source, error: gitErrorWords(r.error) });
  }
  return { ok: false, source: '', label: '', exe: '', version: '', tried,
    note: 'Docket can get its own Git with bash (PortableGit, from Git for Windows on GitHub) into a folder beside the Docket folder, when you choose to.' };
}
// Claude Code takes CLAUDE_CODE_GIT_BASH_PATH as the Bash tool's shell only when the path has "bash" in it; else the
// tool runs the first bash on the PATH, on many computers WSL's System32\bash.exe, and fails. So for a Git with only
// usr\bin\sh.exe (MinGit, Visual Studio's) the path given is one that has: in Docket's own Git, a bash.exe copied beside
// sh.exe (copy: from where); in a Git Docket can't write to, the same sh.exe through a junction named bash-<source>
// beside Docket's own Git (link, pointing at target, that Git's folder), so the shell still finds its own files.
// Your own setting is given as it is. Gives { exe, copy?, link?, target? }.
export function bashForClaude(found, { root }) {
  if (!found?.ok || found.source === 'user' || found.exe.includes('bash')) return { exe: found?.exe || '' };
  const p = path.win32, gitRoot = found.exe.replace(/\\usr\\bin\\sh\.exe$/i, '');
  if (found.source === 'own') return { exe: p.join(p.dirname(found.exe), 'bash.exe'), copy: found.exe };
  const link = p.join(p.dirname(ownGitFolder(root)), `bash-${found.source}`);
  return { exe: p.join(link, p.relative(gitRoot, found.exe)), link, target: gitRoot };
}
// findBash on this computer, for the app.
export function lookForBash({ root, env = process.env, platform = process.platform, pathGit = '' }) {
  return platform === 'win32' ? findBash({ root, env, platform, pathGit, ...thisComputer(env) }) : null;
}
// The shared folder signed updates can come from (#1438): a full path, on Windows a drive (C:\Updates\Docket) or a share
// (\\server\share\Docket), on a Mac /Volumes/... . Its files are laid out as on updates.docket.center:
// <folder>/v1/<copy>/latest.json and the bundle that names.
export const shareOk = (share, platform = process.platform) => (platform === 'win32' ? path.win32 : path.posix).isAbsolute(String(share || '').trim());
export function shareFile(share, copy, file, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.join(String(share).trim(), 'v1', copy, file);
}
// A failed download in words: no way through to GitHub, GitHub's limit, or the error as it came.
export function downloadErrorWords(e) {
  const code = String(e?.cause?.code || e?.code || ''), text = `${e?.message || ''} ${e?.cause?.message || ''}`.trim();
  if (e?.name === 'TimeoutError' || /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT|CERT|certificate|fetch failed/i.test(`${code} ${text}`))
    return `Could not reach GitHub to download it: the network, a proxy or company policy blocks it (${code || text})`;
  if (/\b403\b|rate limit/i.test(text)) return 'GitHub turned the download down for now (its limit for this address); try again in an hour';
  return text || 'the download failed';
}

// The folders a computer's managed policy lives in (managed-settings.json and managed-settings.d/*.json): set by the
// company's IT, not by the person or Docket (#1392).
export const managedSettingsDirs = (platform = process.platform) => platform === 'win32'
  ? ['C:\\Program Files\\ClaudeCode', 'C:\\ProgramData\\ClaudeCode']
  : platform === 'darwin' ? ['/Library/Application Support/ClaudeCode'] : ['/etc/claude-code'];
// The managed settings files in those folders, existing or not: managed-settings.json, then managed-settings.d/*.json.
export function managedSettingsFiles(platform = process.platform, list = (d) => fs.readdirSync(d)) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return managedSettingsDirs(platform).flatMap((dir) => {
    const out = [p.join(dir, 'managed-settings.json')];
    try { out.push(...list(p.join(dir, 'managed-settings.d')).filter((n) => n.endsWith('.json')).sort().map((n) => p.join(dir, 'managed-settings.d', n))); } catch {}
    return out;
  });
}
// Who set the hooks in a settings file: 'company' (the managed policy), 'docket' (Docket's own plugin, pluginDir) or
// 'yours' (user, project and local settings, other plugins). Windows paths are compared without case.
export function hookSourceOf(file, { platform = process.platform, pluginDir = '' } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (f) => { const r = p.normalize(String(f)).replace(/[\\/]+$/, ''); return platform === 'win32' ? r.toLowerCase() : r; };
  const inside = (dir) => { const d = norm(dir), f = norm(file); return f === d || f.startsWith(d + p.sep); };
  if (managedSettingsDirs(platform).some(inside)) return 'company';
  if (pluginDir && inside(pluginDir)) return 'docket';
  return 'yours';
}

// ---------- the gh in front of the real one (#1496) ----------
// Docket puts a gh first on a session's PATH that hands each command to gh-shim.mjs, which picks the GitHub account
// for the repo it touches. On Windows it is a small gh.exe, built once with the C# compiler that ships with Windows:
// a gh.cmd would lose everything after a line break in an argument (cmd.exe ends the command there), so a pull
// request body typed in PowerShell would be cut. It hands on its own command line as it got it. Elsewhere, a sh script.
export const ghShimName = (platform = process.platform) => platform === 'win32' ? 'gh.exe' : 'gh';
export const ghShimSh = () => '#!/bin/sh\nexec "$DOCKET_NODE" "$DOCKET_GH_SHIM" "$@"\n';
export const GH_SHIM_CS = `using System; using System.Diagnostics;
class DocketGh {
  static int Main() {
    string line = Environment.CommandLine; int i = 0;
    if (line.StartsWith("\\"")) { i = line.IndexOf('"', 1); i = i < 0 ? line.Length : i + 1; }
    else while (i < line.Length && line[i] != ' ' && line[i] != '\\t') i++;
    string rest = line.Substring(i).TrimStart(' ', '\\t');
    string node = Environment.GetEnvironmentVariable("DOCKET_NODE"), shim = Environment.GetEnvironmentVariable("DOCKET_GH_SHIM");
    if (String.IsNullOrEmpty(node) || String.IsNullOrEmpty(shim)) { Console.Error.WriteLine("gh: Docket's gh needs DOCKET_NODE and DOCKET_GH_SHIM"); return 1; }
    try { Console.CancelKeyPress += (s, e) => { e.Cancel = true; }; } catch { }
    var p = Process.Start(new ProcessStartInfo(node, "\\"" + shim + "\\" " + rest) { UseShellExecute = false });
    p.WaitForExit(); return p.ExitCode;
  }
}
`;
export const cscPath = (env = process.env) => path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
// The real gh: the first on the PATH that is not Docket's own (in skip).
export function realGh({ env = process.env, platform = process.platform, skip = '', exists }) {
  const p = platform === 'win32' ? path.win32 : path.posix, key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const same = (a, b) => platform === 'win32' ? p.resolve(a).toLowerCase() === p.resolve(b).toLowerCase() : p.resolve(a) === p.resolve(b);
  for (const dir of String(env[key] || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    if (skip && same(dir, skip)) continue;
    const f = p.join(dir, platform === 'win32' ? 'gh.exe' : 'gh');
    if (exists(f)) return f;
  }
  return '';
}
// env with dir first on its PATH, under the name the PATH already has (Path on Windows).
export function withPathFirst(env, dir, platform = process.platform) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...env, [key]: env[key] ? dir + (platform === 'win32' ? ';' : ':') + env[key] : dir };
}

// How a script schedule's command runs (#1721): in PowerShell on Windows, the shell people type commands into there, and
// in the login shell's sh on a Mac. The command is the user's own, confirmed in the Schedules editor.
export function scriptCommand(command, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command] };
  return { cmd: '/bin/sh', args: ['-c', command] };
}
