// Backups to a cloud drive's own folder (#1788). Kept apart from server.mjs so the tests can try it on made-up folders.
//
// A computer's backup is one folder, <drive>\Docket Backups\<computer name>:
//   backup.json                      what is in it: the computer, when, the counts, each desk's homes (for restore)
//   snapshots\docket-<day>.tar.gz    the small things, one a day: the setup, the session list, Docket's data folder
//   homes\<desk>-<brand>\...         each desk's AI home (conversations and memory), copied file by file as they change
//   secrets.enc                      sign-ins, keys and tokens, only when the person turned that on: locked with
//                                    their passphrase (scrypt, then AES-256-GCM)
// The drive's own app (Google Drive for desktop, OneDrive, Dropbox, Box, iCloud Drive) uploads the folder; Docket signs
// in to none of them. A .tar.gz opens in 7-Zip, Windows' tar or a Mac's Archive Utility, so a backup can be read
// without Docket too.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const BACKUP_DIR = 'Docket Backups';
export const MANIFEST = 'backup.json';
export const SECRETS_FILE = 'secrets.enc';
export const BACKUP_VERSION = 1;
export const KEEP_DAYS = 7, KEEP_WEEKS = 4;
// How old the last good backup may be before the banner turns red, and how long a first backup may keep failing.
export const STALE_MS = 3 * 86400000, FIRST_GRACE_MS = 86400000;
// A failed backup is tried again after this long.
export const RETRY_MS = 3600000;

// A folder name from a computer's name: what Windows and macOS both allow.
export const machineFolder = (name) => String(name || 'computer').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').slice(0, 80) || 'computer';
export const backupFolderFor = (base, machine, p = path) => p.join(base, BACKUP_DIR, machineFolder(machine));

// ---------- what goes in ----------
// Docket's data folder (paths relative to it, with /): left out (logs, caches, indexes Docket builds again), or
// secret (only in secrets.enc).
const DATA_SKIP = [/\.log$/i, /^tool-output\//, /^screen\//, /^perf-archive\//, /^perf-samples/, /^usage-index\.json$/, /^gh-shim\//, /^browser-output\//, /(^|\/)node_modules\//, /\.tmp(\.|$)/];
const DATA_SECRET = [/^relay-tokens\.json$/, /^remote-key\.pem$/, /^remote-cert\.pem$/, /^runner-token$/, /^tool-token$/];
export function dataKind(rel) {
  rel = rel.replace(/\\/g, '/');
  if (DATA_SECRET.some((r) => r.test(rel))) return 'secret';
  if (DATA_SKIP.some((r) => r.test(rel))) return 'skip';
  return 'keep';
}
// An AI home (Claude's, Codex's or Grok's; paths relative to it, with /). Conversations (projects, sessions),
// memory, skills, settings and plugins are kept; caches, logs and the program's own throwaway files are not.
// Sign-in files, and .claude.json (its MCP servers can carry keys), are secret.
const HOME_SKIP = [/^(cache|telemetry|statsig|shell-snapshots|session-env|debug|ide|logs?|backups|file-history|paste-cache|image-cache|downloads|tmp|\.tmp)\//i,
  /(^|\/)(node_modules|\.git)\//, /\.tmp(\.|$)/i, /\.lock$/i, /\.log$/i, /(^|\/)\.DS_Store$/];
const HOME_SECRET = [/^\.credentials\.json$/, /^\.claude\.json$/, /^auth\.json$/, /^hosts\.ya?ml$/, /(^|\/)[^/]*\.(pem|key)$/i, /(^|\/)[^/]*(token|secret|credential)[^/]*$/i];
export function homeKind(rel) {
  rel = rel.replace(/\\/g, '/');
  if (HOME_SKIP.some((r) => r.test(rel))) return 'skip';
  if (HOME_SECRET.some((r) => r.test(rel))) return 'secret';
  return 'keep';
}
// The session list as backed up: without this computer's own keys (remote control, the relay), which mean nothing
// on another computer and must not sit in a drive.
const STATE_DROP = ['remoteControl', 'relay', 'computerKey', 'remoteDesks'];
const SECRET_KEY = /^(secret|token|password|apiKey|accessToken|refreshToken)$/i;
export function stateForBackup(state) {
  const strip = (v) => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEY.test(k)).map(([k, x]) => [k, strip(x)])) : v;
  const out = {};
  for (const [k, v] of Object.entries(state || {})) if (!STATE_DROP.includes(k)) out[k] = strip(v);
  return out;
}

// Every file under dir, as { rel, abs, size, mtimeMs }, rel with /. Folders that can't be read are passed over.
export async function walk(dir, { skipDir = () => false } = {}) {
  const out = [];
  const go = async (d, rel) => {
    let list; try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const r = rel ? rel + '/' + e.name : e.name, abs = path.join(d, e.name);
      if (e.isDirectory()) { if (!skipDir(r + '/')) await go(abs, r); continue; }
      if (!e.isFile()) continue;
      try { const st = await fs.promises.stat(abs); out.push({ rel: r, abs, size: st.size, mtimeMs: st.mtimeMs }); } catch {}
    }
  };
  await go(dir, '');
  return out;
}

// ---------- .tar.gz ----------
// POSIX tar (ustar), with a pax record for a name too long or not plain ASCII, as 7-Zip and every tar read it.
function octal(n, len) { return n.toString(8).padStart(len - 1, '0') + '\0'; }
function header(name, size, mtimeMs, type = '0') {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write(octal(0o644, 8), 100); h.write(octal(0, 8), 108); h.write(octal(0, 8), 116);
  h.write(octal(size, 12), 124); h.write(octal(Math.floor((mtimeMs || Date.now()) / 1000), 12), 136);
  h.write('        ', 148); h.write(type, 156); h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0; for (const b of h) sum += b;
  h.write(octal(sum, 7) + ' ', 148);
  return h;
}
const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}
function* entryBlocks(name, data, mtimeMs) {
  if (Buffer.byteLength(name) > 100 || /[^\x20-\x7e]/.test(name)) {
    const pax = Buffer.from(paxRecord('path', name));
    yield header('PaxHeader', pax.length, mtimeMs, 'x'); yield pax; yield pad(pax.length);
  }
  yield header(name.replace(/[^\x20-\x7e]/g, '_'), data.length, mtimeMs); yield data; yield pad(data.length);
}
// entries: [{ name, data } | { name, abs }], read one at a time. A file gone or locked by now is left out and named in
// missed. Written beside the target first, then renamed, so a half-written archive never stands in for a whole one.
export async function writeTarGz(file, entries) {
  const missed = [];
  async function* blocks() {
    for (const e of entries) {
      let data = e.data, mtimeMs = e.mtimeMs;
      if (data == null) {
        try { data = await fs.promises.readFile(e.abs); mtimeMs ??= (await fs.promises.stat(e.abs)).mtimeMs; }
        catch (err) { missed.push(`${e.name}: ${err.code || err.message}`); continue; }
      }
      yield* entryBlocks(e.name, Buffer.isBuffer(data) ? data : Buffer.from(String(data)), mtimeMs);
    }
    yield Buffer.alloc(1024);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.part';
  await pipeline(Readable.from(blocks()), zlib.createGzip({ level: 6 }), fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return { missed, size: fs.statSync(file).size };
}
export function tarGzBuffer(entries) {
  const parts = [];
  for (const e of entries) for (const b of entryBlocks(e.name, Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data)), e.mtimeMs)) parts.push(b);
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts));
}
// [{ name, data, mtimeMs }] from a .tar.gz's bytes.
export function readTarGz(buf) {
  const tar = zlib.gunzipSync(buf), out = [];
  let off = 0, longName = null;
  const str = (a, b) => tar.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
  while (off + 512 <= tar.length) {
    if (tar.subarray(off, off + 512).every((b) => b === 0)) break;
    const name = str(off, off + 100), size = parseInt(str(off + 124, off + 136).trim() || '0', 8);
    const mtimeMs = parseInt(str(off + 136, off + 148).trim() || '0', 8) * 1000, type = String.fromCharCode(tar[off + 156] || 48);
    const prefix = str(off + 345, off + 500), data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); longName = m ? m[1] : null; continue; }
    if (type !== '0' && type !== '\0') { longName = null; continue; }
    out.push({ name: longName || (prefix ? prefix + '/' + name : name), data: Buffer.from(data), mtimeMs });
    longName = null;
  }
  return out;
}

// ---------- the mirror ----------
// Copies each file of src that kind(rel) keeps into dest, when dest lacks it or has another size or time. The copy
// gets the source's time, so the next run sees it as the same. Never deletes from dest: a file gone here may be
// the one the person needs back. secret: the files kind() calls secret, for secrets.enc. Goes a few files at a time.
// stop(): true once the person pressed Stop; the files being copied finish (each lands whole or not at all), the rest wait.
export async function mirror(src, dest, kind, { onFile = () => {}, stop = () => false } = {}) {
  const files = await walk(src, { skipDir: (rel) => kind(rel + 'x') === 'skip' }); // a folder whose every file is left out
  const r = { files: 0, bytes: 0, copied: 0, copiedBytes: 0, failed: [], secret: [] };
  const todo = [];
  for (const f of files) {
    const k = kind(f.rel);
    if (k === 'skip') continue;
    if (k === 'secret') { r.secret.push(f); continue; }
    r.files++; r.bytes += f.size;
    todo.push(f);
  }
  let i = 0;
  const work = async () => {
    while (i < todo.length && !stop()) {
      const f = todo[i++], to = path.join(dest, ...f.rel.split('/'));
      try {
        const st = await fs.promises.stat(to).catch(() => null);
        if (st && st.size === f.size && Math.abs(st.mtimeMs - f.mtimeMs) < 2000) continue;
        await fs.promises.mkdir(path.dirname(to), { recursive: true });
        await fs.promises.copyFile(f.abs, to + '.part');
        await fs.promises.rename(to + '.part', to);
        const t = new Date(f.mtimeMs); await fs.promises.utimes(to, t, t);
        r.copied++; r.copiedBytes += f.size; onFile(f);
      } catch (err) { r.failed.push(`${f.rel}: ${err.code || err.message}`); fs.promises.rm(to + '.part', { force: true }).catch(() => {}); }
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  return r;
}
// Copies a mirror back into a home: only files the home lacks or has older, so nothing newer here is overwritten.
export async function restoreMirror(src, dest) {
  const files = await walk(src), r = { copied: 0, kept: 0, failed: [] };
  for (const f of files) {
    if (f.rel.endsWith('.part')) continue;
    const to = path.join(dest, ...f.rel.split('/'));
    try {
      const st = await fs.promises.stat(to).catch(() => null);
      if (st && st.mtimeMs >= f.mtimeMs - 2000) { r.kept++; continue; }
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.copyFile(f.abs, to);
      const t = new Date(f.mtimeMs); await fs.promises.utimes(to, t, t);
      r.copied++;
    } catch (err) { r.failed.push(`${f.rel}: ${err.code || err.message}`); }
  }
  return r;
}
// Writes one file from a snapshot or secrets.enc to dest, unless the file there is the same age or newer.
export function restoreFile(to, data, mtimeMs) {
  try { const st = fs.statSync(to); if (st.mtimeMs >= mtimeMs - 2000) return false; } catch {}
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, data);
  if (mtimeMs) { const t = new Date(mtimeMs); try { fs.utimesSync(to, t, t); } catch {} }
  return true;
}

// ---------- which snapshots stay ----------
export const snapshotName = (now) => `docket-${new Date(now).toLocaleDateString('en-CA')}.tar.gz`;
export const snapshotDay = (name) => /^docket-(\d{4}-\d{2}-\d{2})\.tar\.gz$/.exec(name)?.[1] || null;
// The snapshot names to delete: kept are the newest KEEP_DAYS days, then the newest of each week (Monday to Sunday)
// for KEEP_WEEKS weeks before those.
export function snapshotsToDrop(names, { days = KEEP_DAYS, weeks = KEEP_WEEKS } = {}) {
  const dated = names.map((n) => ({ n, d: snapshotDay(n) })).filter((x) => x.d).sort((a, b) => (a.d < b.d ? 1 : -1));
  const keep = new Set(dated.slice(0, days).map((x) => x.n)), seenWeeks = new Set();
  for (const { n, d } of dated.slice(days)) {
    const t = Date.parse(d + 'T00:00:00Z'), monday = Math.floor((t / 86400000 + 3) / 7); // 1970-01-01 was a Thursday
    if (seenWeeks.has(monday) || seenWeeks.size >= weeks) continue;
    seenWeeks.add(monday); keep.add(n);
  }
  return dated.filter((x) => !keep.has(x.n)).map((x) => x.n);
}

// ---------- when ----------
// cfg: { folder, when: 'nightly' | '6h' | 'manual', hour, lastOk, lastTry }. Nightly is due once the hour has passed
// today and no backup worked since; one missed while the computer was off runs the next time Docket is open.
// A failed one is tried again an hour later; one stopped by the person waits until pausedUntil.
export function backupDue(cfg, now = Date.now()) {
  if (!cfg?.folder || cfg.when === 'manual') return false;
  if ((cfg.pausedUntil || 0) > now) return false; // Stop was pressed: not again for a while
  const lastOk = cfg.lastOk || 0, lastTry = cfg.lastTry || 0;
  if (now - lastTry < RETRY_MS && lastTry > lastOk) return false;
  if (cfg.when === '6h') return now - lastOk >= 6 * 3600000;
  const d = new Date(now); d.setHours(Number.isInteger(cfg.hour) ? cfg.hour : 23, 0, 0, 0);
  const target = d.getTime() <= now ? d.getTime() : d.getTime() - 86400000;
  return lastOk < target;
}
// What the banner and ☰ show: 'none' (no backup set up), 'stale' (the last good one is old, or the first keeps
// failing) or 'ok'. The banner shows unless the person turned it off or put it off until later.
export function backupStatus(cfg, now = Date.now()) {
  if (!cfg?.folder) return 'none';
  if (cfg.lastOk) return now - cfg.lastOk > STALE_MS ? 'stale' : 'ok';
  return cfg.lastTry && cfg.lastError && now - (cfg.setAt || cfg.lastTry) > FIRST_GRACE_MS ? 'stale' : 'ok';
}
export const bannerShown = (cfg, now = Date.now()) => backupStatus(cfg, now) !== 'ok' && !cfg?.bannerOff && !((cfg?.snoozeUntil || 0) > now);
// "Tomorrow": the banner comes back at 9 in the morning of the next day.
export function snoozeUntil(now = Date.now()) { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }

// ---------- the passphrase lock ----------
const MAGIC = Buffer.from('DKBK1');
export function lock(buf, passphrase) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(passphrase), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]);
}
// The bytes, or null for a wrong passphrase or a damaged file.
export function unlock(buf, passphrase) {
  if (!Buffer.isBuffer(buf) || buf.length < 49 || !buf.subarray(0, 5).equals(MAGIC)) return null;
  const salt = buf.subarray(5, 21), iv = buf.subarray(21, 33), tag = buf.subarray(33, 49);
  try {
    const key = crypto.scryptSync(String(passphrase), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(buf.subarray(49)), d.final()]);
  } catch { return null; }
}

// ---------- finding backups ----------
// Every computer's backup under each base folder (the cloud folders found, and the one picked): [{ dir, base, machine,
// manifest, snapshots }], newest first.
export function findBackups(bases, { read = (f) => fs.readFileSync(f, 'utf8'), list = (d) => fs.readdirSync(d) } = {}) {
  const out = [], seen = new Set();
  for (const b of bases) {
    const root = path.join(b.path, BACKUP_DIR);
    let names; try { names = list(root); } catch { continue; }
    for (const n of names) {
      const dir = path.join(root, n);
      if (seen.has(dir.toLowerCase())) continue;
      let manifest; try { manifest = JSON.parse(read(path.join(dir, MANIFEST))); } catch { continue; }
      if (!manifest || manifest.version > BACKUP_VERSION) continue;
      seen.add(dir.toLowerCase());
      let snaps = []; try { snaps = list(path.join(dir, 'snapshots')).filter(snapshotDay).sort().reverse(); } catch {}
      out.push({ dir, base: b.name || b.path, machine: manifest.machine || n, manifest, snapshots: snaps });
    }
  }
  return out.sort((a, b) => (Date.parse(b.manifest.savedAt) || 0) - (Date.parse(a.manifest.savedAt) || 0));
}

// The sessions, groups and agents of a backed-up session list that this computer lacks, as changes to make to
// state. deskIds maps a desk id in the backup to this computer's (a desk renamed on the way in). Nothing here is
// changed: a session this computer has stays as it is.
export function stateMerge(local, backed, deskIds = {}) {
  const desk = (id) => deskIds[id] || id;
  const sessions = {}, groups = {}, agents = {};
  for (const [id, s] of Object.entries(backed?.sessions || {})) if (!local.sessions?.[id]) sessions[id] = s?.client ? { ...s, client: desk(s.client) } : s;
  for (const [d, list] of Object.entries(backed?.groups || {})) {
    const have = new Set((local.groups?.[desk(d)] || []).map((g) => g.id));
    const add = (list || []).filter((g) => g?.id && !have.has(g.id));
    if (add.length) groups[desk(d)] = add;
  }
  for (const [id, a] of Object.entries(backed?.agents || {})) if (!local.agents?.[id]) agents[id] = a?.desk ? { ...a, desk: desk(a.desk) } : a;
  return { sessions, groups, agents };
}
