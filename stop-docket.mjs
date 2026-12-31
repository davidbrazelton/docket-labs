// Quits this folder's Docket from the command line, whatever state it is in (#1707): the page stuck behind a box that
// covers ☰ > Quit Docket, the app hung or not answering, a half-finished restart, or the app gone with the runner still
// up. stop-docket.cmd (Windows) and stop-docket.sh (Mac) run it; `--restart` starts Docket again afterwards.
// 1. It asks the app to quit the way ☰ > Quit Docket does (/api/restart-docket with quit), and waits for it.
// 2. Whatever is left it stops itself, without the app: this folder's supervisor.mjs, server.mjs and runner.mjs and
//    everything below them, at any depth (session programs, connected services, private browsers), as ☰ > Restart
//    Docket does (platform.mjs: ownDocket picks the three, descendants the rest). Never another folder's Docket (a
//    test copy), never a claude or codex outside Docket, and never what runs this (a session that typed it).
// 3. When it had to stop the app or the runner itself, it leaves a note in the data folder, so the next start shows the
//    sessions it cut off under "Open when the portal stopped" with Continue, as after Quit Docket, and the runner's
//    backstop (runner-revive.mjs) and the supervisor never start it again.
// --restart then starts Docket the usual way (start-hidden.ps1 on Windows, start-docket.sh on a Mac) with the
// environment as it is now (on Windows read from the registry, platform.mjs freshEnv), so programs installed while it
// ran (a new PATH) are found.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopListCommand, parseStopList, ownDocket, docketScript, cwdCommand, parseCwds, descendants, killCommand, isFullPath, envReadCommand, parseEnvRead, freshEnv } from './platform.mjs';
import { keeperFiles, readJson, writeJson } from './app-keeper.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const RESTART = args.includes('--restart');
const DRY = args.includes('--dry-run');
const win = process.platform === 'win32';
if (args.some((a) => /^(-h|--help|\/\?)$/.test(a))) {
  console.log(`stop-docket${win ? '.cmd' : '.sh'} [--restart]\nQuits the Docket in ${ROOT}: asks it to quit as ☰ > Quit Docket does, then stops whatever is left.\n--restart  starts it again afterwards, with the environment as it is now.\n--dry-run  only says what it would stop.`);
  process.exit(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (c) => { try { return execFileSync(c.cmd, c.args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20, timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return String(e.stdout || ''); } };
const same = (a, b) => (win ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
const event = (what, detail = '') => {
  const indented = detail ? '\n  ' + String(detail).trim().replace(/\n/g, '\n  ') : '';
  try { fs.appendFileSync(path.join(ROOT, 'portal-events.log'), `${new Date().toISOString()}  stop-docket (pid ${process.pid}): ${what}${indented}\n`); } catch {}
};

// This folder's data folders (data, data-dev, PORTAL_DATA) with their records, kept only where the app or supervisor
// that wrote them ran from this folder.
function records() {
  const dirs = new Set();
  try { for (const d of fs.readdirSync(ROOT, { withFileTypes: true })) if (d.isDirectory()) dirs.add(path.join(ROOT, d.name)); } catch {}
  if (process.env.PORTAL_DATA) dirs.add(path.resolve(ROOT, process.env.PORTAL_DATA));
  const recs = [];
  for (const dir of dirs) {
    const f = keeperFiles(dir), app = readJson(f.app), sup = readJson(f.supervisor);
    const mine = (r) => r && r.root && same(r.root, ROOT);
    if (mine(app) || mine(sup)) recs.push({ dir, files: f, app: mine(app) ? app : null, sup: mine(sup) ? sup : null });
  }
  return recs;
}
const recs = records();
const known = recs.flatMap((r) => [r.app?.pid, r.sup?.pid, r.sup?.appPid]).filter(Boolean);

// What runs this, up the chain of parents: never stopped (a session that typed stop-docket keeps going until it ends).
function chainOf(list) {
  const byPid = new Map(list.map((p) => [p.pid, p])), chain = new Set();
  for (let p = byPid.get(process.pid); p && !chain.has(p.pid); p = byPid.get(p.ppid)) chain.add(p.pid);
  chain.add(process.pid);
  return chain;
}
const nameOf = (cmd) => { const m = String(cmd || '').match(/^\s*(?:"([^"]+)"|(\S+))/); return m ? (m[1] || m[2]).split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase() : '?'; };
// The list now, this folder's three programs in it, and everything below them.
function look() {
  const list = parseStopList(out(stopListCommand()));
  const chain = chainOf(list);
  let cwds = new Map();
  const relative = list.filter((p) => { const d = docketScript(p.cmd); return d && !isFullPath(d.script); }).map((p) => p.pid);
  const c = cwdCommand(relative);
  if (c) cwds = parseCwds(out(c));
  const roots = ownDocket(list, { root: ROOT, known, cwds }).filter((r) => !chain.has(r.pid));
  const below = descendants(list, roots.map((r) => r.pid), chain).filter((p) => !roots.some((r) => r.pid === p));
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const all = new Set(descendants(list, roots.map((r) => r.pid)));
  return { roots, below, byPid, skipped: [...chain].filter((p) => p !== process.pid && all.has(p)) };
}

const first = look();
const lines = [];
if (DRY) {
  for (const r of first.roots) console.log(`${r.kind.padEnd(10)} pid ${r.pid}  ${first.byPid.get(r.pid)?.cmd}`);
  for (const p of first.below) console.log(`  below    pid ${p}  ${String(first.byPid.get(p)?.cmd).slice(0, 160)}`);
  console.log(first.roots.length ? `Would stop ${first.roots.length + first.below.length} program(s) of the Docket in ${ROOT}.` : `No Docket from ${ROOT} is running.`);
  process.exit(0);
}
if (!first.roots.length) {
  lines.push(`No Docket from ${ROOT} is running.`);
} else {
  // 1. Ask each of this folder's apps that answers to quit, as ☰ > Quit Docket does.
  const apps = recs.filter((r) => r.app && first.roots.some((x) => x.kind === 'app' && x.pid === r.app.pid));
  let quitting = 0;
  for (const r of apps) {
    const port = Number(r.app.port) || 4400;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/restart-docket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quit: true }), signal: AbortSignal.timeout(5000) });
      if (res.ok || res.status === 409) quitting++;
      lines.push(res.ok ? `Asked Docket on port ${port} to quit, as ☰ > Quit Docket does.` : res.status === 409 ? `Docket on port ${port} was already restarting or quitting.` : `Docket on port ${port} would not quit (it said ${res.status}).`);
    } catch { lines.push(`Docket on port ${port} did not answer, so it is stopped without its help.`); }
  }
  if (!apps.length) lines.push(first.roots.some((x) => x.kind === 'app') ? 'The app left no record of its port, so it is stopped without its help.' : 'The app is not running; what is left of Docket is stopped.');
  // Give one that took it time: Quit Docket stops the runner and every program, waits a second or more, then exits.
  if (quitting) for (let i = 0; i < 20 && look().roots.some((x) => x.kind === 'app'); i++) await sleep(1000);
  // 2. Whatever is left, stopped here: up to four looks, for anything started meanwhile or slow to go.
  const stopped = new Map(); // pid -> { kind, name }
  let cutHere = false, left = [];
  for (let i = 0; i < 4; i++) {
    const now = look();
    const pids = [...now.roots.map((r) => r.pid), ...now.below];
    left = pids;
    if (!pids.length) break;
    for (const r of now.roots) { stopped.set(r.pid, { kind: r.kind, name: r.kind }); if (r.kind !== 'supervisor') cutHere = true; }
    for (const p of now.below) stopped.set(p, { kind: 'below', name: nameOf(now.byPid.get(p)?.cmd) });
    out(killCommand(pids));
    await sleep(1000);
  }
  left = (() => { const n = look(); return [...n.roots.map((r) => r.pid), ...n.below]; })();
  const roots = [...stopped].filter(([, s]) => s.kind !== 'below').map(([pid, s]) => `${s.kind === 'app' ? 'the app' : `the ${s.kind}`} (pid ${pid})`);
  const names = {};
  for (const s of stopped.values()) if (s.kind === 'below') names[s.name] = (names[s.name] || 0) + 1;
  const count = Object.values(names).reduce((a, n) => a + n, 0);
  const below = Object.entries(names).sort((a, b) => b[1] - a[1]).map(([n, c]) => (c > 1 ? `${n} ×${c}` : n));
  if (stopped.size) lines.push(`Stopped ${[...roots, count ? `${count} program(s) below them (${below.join(', ')})` : ''].filter(Boolean).join(', ')}.`);
  else lines.push('Docket quit by itself, with everything it started.');
  if (left.length) lines.push(`Still running after four tries: pid ${left.join(', ')}. Stop ${left.length > 1 ? 'them' : 'it'} in ${win ? 'Task Manager' : 'Activity Monitor'}.`);
  if (first.skipped.length) lines.push(`Left running: what runs this command (pid ${first.skipped.join(', ')}), which ends when it does.`);
  // 3. Sessions cut off here show with Continue at the next start, as after Quit Docket; nothing starts it again.
  for (const r of recs) {
    if (cutHere) writeJson(r.files.stopNote, { at: Date.now(), pid: process.pid });
    if (r.app && !r.app.stopped) writeJson(r.files.app, { ...r.app, stopped: 'stop-docket' });
  }
  event('stopped Docket from the command line' + (RESTART ? ', to start it again' : ''), lines.join('\n'));
}

if (!RESTART) {
  lines.push('', 'Docket stays stopped until it is started again:', win
    ? `  the Docket shortcut (Start menu or desktop), signing in to Windows again, or start-docket.cmd in ${ROOT}.`
    : `  the Docket shortcut, signing in to the Mac again, or start-docket.sh in ${ROOT}.`);
  console.log(lines.join('\n'));
  process.exit(0);
}

// --restart: the usual start, with the environment as it is now.
const port = Number(recs.find((r) => r.app)?.app.port) || Number(process.env.PORTAL_PORT) || 4400;
const c = envReadCommand();
const env = { ...freshEnv({ current: process.env, read: c ? parseEnvRead(out(c)) : null, samePath: same }).env, ...(port !== 4400 ? { PORTAL_PORT: String(port) } : {}) };
const starter = win ? (fs.existsSync(path.join(ROOT, 'start-hidden.ps1'))
  ? { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(ROOT, 'start-hidden.ps1'), '-Open', '-Port', String(port)] }
  : { cmd: 'cmd.exe', args: ['/c', 'start', '""', path.join(ROOT, 'start-docket.cmd')] })
  : { cmd: '/bin/bash', args: [path.join(ROOT, 'start-docket.sh')] };
// Not detached on Windows: a detached PowerShell gets no console and quietly does nothing. windowsHide gives it a hidden
// console of its own, so closing this window does not end it.
const child = spawn(starter.cmd, starter.args, { cwd: ROOT, env, detached: !win, stdio: 'ignore', windowsHide: true });
child.on('error', () => {});
child.unref();
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  await sleep(1000);
  try { await fetch(`http://127.0.0.1:${port}/api/alive`, { signal: AbortSignal.timeout(2000) }); up = true; } catch {}
}
lines.push(up ? `Started Docket again on port ${port}, with the environment as it is now.` : `Started Docket again, but it has not answered on port ${port} yet. See portal.log in ${ROOT}.`);
event(up ? 'started Docket again (stop-docket --restart)' : 'started Docket again (stop-docket --restart), not answering yet', `port ${port}`);
console.log(lines.join('\n'));
