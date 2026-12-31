// Updates with no git at all (#1439): for a computer where no Git can run (blocked on purpose, so Docket's own is
// blocked too) or a Docket folder with no .git. The publish makes a release archive of each copy: a zip of its files
// and release.json, a manifest signed with the same key as the bundles (signed-update.mjs) that lists every file with
// its SHA-256, the version, the commit and the time. Node alone checks the signature and every hash, unpacks it into
// a staging folder beside the Docket folder, backs up each file it is about to change, and then swaps the new files
// in. The backup, with undo.json saying what was changed, added and removed, lets the supervisor put the old files
// back if the new version will not start (supervisor.mjs, goBack). Files each computer keeps for itself (KEPT) are never
// written or deleted. The Docket folder's release.json is the manifest of the release it runs: ☰ shows its version
// and commit when there is no git.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readSigned, olderWhy, sha256 } from './signed-update.mjs';

// What each computer keeps for itself (as in .gitignore): never in a release, never touched by one.
const KEPT = [/^clients(\.local|-dev)?\.json$/, /^portal-state.*\.json$/, /^schedules.*\.json$/, /^pilot-(rules|log).*\.jsonl?$/,
  /^(data|data-dev|uploads|browser|node_modules|\.git|claude-home|grok-home)(\/|$)/, /\.log$/, /^release\.json$/];
export const kept = (p) => KEPT.some((r) => r.test(p));
// A path a release may hold: relative, with / between parts, and nothing that climbs out or names a drive.
export const safePath = (p) => typeof p === 'string' && p.length > 0 && p.length < 400 && !/[\\:\0]/.test(p) && !p.startsWith('/')
  && p.split('/').every((s) => s && s !== '.' && s !== '..');

// ---------- zip, the part of it releases use ----------
// The files of a zip as [{ path, data }]: stored or deflated entries (what writeZip and common zip tools make); folders
// are skipped. Throws on anything it can't read.
export function readZip(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('it is not a zip file');
  const count = buf.readUInt16LE(end + 10), cdAt = buf.readUInt32LE(end + 16), out = [];
  for (let i = 0, at = cdAt; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('its file list is damaged');
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), n = buf.readUInt16LE(at + 28), x = buf.readUInt16LE(at + 30), c = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42), name = buf.toString('utf8', at + 46, at + 46 + n);
    at += 46 + n + x + c;
    if (name.endsWith('/')) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name} is damaged`);
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), raw = buf.subarray(from, from + size);
    if (method === 0) out.push({ path: name, data: Buffer.from(raw) });
    else if (method === 8) out.push({ path: name, data: zlib.inflateRawSync(raw) });
    else throw new Error(`${name} is packed in a way Docket can't read (method ${method})`);
  }
  return out;
}
// A zip of [{ path, data }], each deflated (for the publish and the tests).
export function writeZip(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8'), packed = zlib.deflateRawSync(f.data), crc = zlib.crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, name, packed); dir.push(c, name);
    at += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}

// ---------- the release ----------
// The manifest of a signed release.json, checked: signed by Docket's key, for this copy, naming only safe files, and not
// older than what runs here. Throws with why it is refused.
export function checkRelease(doc, { keys, copy, version, last }) {
  const s = readSigned(doc, { keys, kind: 'docket-release', copy });
  if (s.why) throw new Error(`refused: ${s.why}`);
  const m = s.manifest;
  if (!/^[0-9a-f]{40}$/.test(m.commit || '') || !Array.isArray(m.files) || !m.files.length || !/^docket-[0-9a-f]{12}\.zip$/.test(m.file || '')) throw new Error('refused: its manifest names no commit, archive or files');
  const bad = m.files.find((f) => !safePath(f.p) || kept(f.p) || !/^[0-9a-f]{64}$/.test(f.sha256 || ''));
  if (bad) throw new Error(`refused: it lists ${bad.p}, which a release may not hold`);
  const older = olderWhy(m, { version, last });
  if (older) throw new Error(`refused: ${older}`);
  return m;
}
// The archive checked against the manifest and unpacked into staging (emptied first): every listed file there with its
// signed SHA-256, and nothing else in the zip. Throws with why not.
export function unpackRelease(zip, m, staging) {
  if (zip.length !== m.size || sha256(zip) !== m.sha256) throw new Error(`refused: ${m.file} does not match its signed SHA-256 and size, so it was changed or cut short`);
  const want = new Map(m.files.map((f) => [f.p, f]));
  const got = readZip(zip);
  const extra = got.find((f) => !want.has(f.path));
  if (extra) throw new Error(`refused: the archive holds ${extra.path}, which its manifest does not list`);
  fs.rmSync(staging, { recursive: true, force: true });
  const seen = new Set();
  for (const f of got) {
    if (sha256(f.data) !== want.get(f.path).sha256) throw new Error(`refused: ${f.path} in the archive does not match its signed SHA-256`);
    const to = path.join(staging, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, f.data);
    seen.add(f.path);
  }
  const missing = m.files.find((f) => !seen.has(f.p));
  if (missing) throw new Error(`refused: the archive lacks ${missing.p}`);
}
const versionIn = (root) => readJson(path.join(root, 'package.json'))?.version || '';
const hashOf = (file) => { try { return sha256(fs.readFileSync(file)); } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// The manifest of the release this folder runs (its release.json), or null.
export function installedRelease(root) {
  const d = readJson(path.join(root, 'release.json'));
  try { return d ? JSON.parse(d.manifest) : null; } catch { return null; }
}
export const releaseHead = (root) => installedRelease(root)?.commit || '';
// Where the staging folder and the backup go: beside the Docket folder, named after it.
export const releaseFolders = (root) => ({ staging: `${root}-update-staging`, backup: `${root}-update-backup` });

// Swaps the staged release into root. doc: the signed release.json, written last. Each file that differs is backed up
// first (changed), new ones are noted (added), and files the release this folder ran listed but the new one does not
// are moved into the backup (removed). undo.json is written before any file in root changes, so even a swap cut short
// can be undone. Gives { changed, added, removed }.
export function swapIn({ root, staging, backup, m, doc, platform = process.platform }) {
  const old = installedRelease(root), files = (b) => path.join(backup, 'files', ...b.split('/'));
  const at = (p) => path.join(root, ...p.split('/'));
  const changed = [], added = [], removed = [];
  for (const f of m.files) {
    const h = hashOf(at(f.p));
    if (h === f.sha256) continue;
    (h ? changed : added).push(f.p);
  }
  const listed = new Set(m.files.map((f) => f.p));
  for (const f of old?.files || []) if (!listed.has(f.p) && safePath(f.p) && !kept(f.p) && fs.existsSync(at(f.p))) removed.push(f.p);
  fs.rmSync(backup, { recursive: true, force: true });
  fs.mkdirSync(path.join(backup, 'files'), { recursive: true });
  for (const p of [...changed, ...removed]) { fs.mkdirSync(path.dirname(files(p)), { recursive: true }); fs.copyFileSync(at(p), files(p)); }
  const hadRelease = fs.existsSync(path.join(root, 'release.json'));
  if (hadRelease) fs.copyFileSync(path.join(root, 'release.json'), path.join(backup, 'release.json'));
  fs.writeFileSync(path.join(backup, 'undo.json'), JSON.stringify({ from: { commit: old?.commit || gitHeadFile(root), version: old?.version || versionIn(root) }, to: { commit: m.commit, version: m.version },
    changed, added, removed, hadRelease, at: Date.now() }, null, 2));
  try {
    for (const p of [...changed, ...added]) {
      const to = at(p), f = m.files.find((x) => x.p === p), tmp = `${to}.docket-new`;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(staging, ...p.split('/')), tmp);
      if (platform !== 'win32') fs.chmodSync(tmp, f.x ? 0o755 : 0o644);
      fs.renameSync(tmp, to);
    }
    for (const p of removed) fs.rmSync(at(p), { force: true });
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(doc, null, 2) + '\n');
  } catch (e) { // a file in use, say: everything back as it was
    try { putBack(root, backup, readJson(path.join(backup, 'undo.json'))); } catch {}
    throw e;
  }
  fs.rmSync(staging, { recursive: true, force: true });
  return { changed, added, removed };
}
function putBack(root, backup, u) {
  const at = (p) => path.join(root, ...p.split('/')), files = (p) => path.join(backup, 'files', ...p.split('/'));
  for (const p of [...u.changed, ...u.removed]) { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.copyFileSync(files(p), at(p)); }
  for (const p of u.added) { fs.rmSync(at(p), { force: true }); fs.rmSync(`${at(p)}.docket-new`, { force: true }); }
  if (u.hadRelease) fs.copyFileSync(path.join(backup, 'release.json'), path.join(root, 'release.json'));
  else fs.rmSync(path.join(root, 'release.json'), { force: true });
  fs.rmSync(path.join(backup, 'undo.json'), { force: true });
}
// The swap waiting to be undone: undo.json in the backup, for the release this folder runs now; null when none.
export function pendingUndo(root) {
  const u = readJson(path.join(releaseFolders(root).backup, 'undo.json'));
  return u && u.to?.commit && u.to.commit === releaseHead(root) ? u : null;
}
// Puts the files from before the last swap back (the supervisor, when the new release will not start): changed and
// removed ones from the backup, added ones deleted, release.json as it was. undo.json goes, so it is never done twice.
export function undoRelease(root) {
  const { backup } = releaseFolders(root), u = pendingUndo(root);
  if (!u) throw new Error('there is no swap to undo');
  putBack(root, backup, u);
  return u;
}
// A file of the folder as it was before the last swap: from the backup when the swap changed it, else as it is now.
export function beforeSwap(root, p) {
  const u = pendingUndo(root), b = path.join(releaseFolders(root).backup, 'files', ...p.split('/'));
  if (u?.added.includes(p)) return '';
  try { return fs.readFileSync(u && (u.changed.includes(p) || u.removed.includes(p)) ? b : path.join(root, ...p.split('/')), 'utf8'); } catch { return ''; }
}
// git's HEAD commit read from .git without running git (a .git folder; '' for a worktree's .git file or none).
export function gitHeadFile(root) {
  const g = path.join(root, '.git');
  try {
    const head = fs.readFileSync(path.join(g, 'HEAD'), 'utf8').trim(), ref = head.match(/^ref:\s*(\S+)$/)?.[1];
    if (!ref) return /^[0-9a-f]{40}$/.test(head) ? head : '';
    try { return fs.readFileSync(path.join(g, ...ref.split('/')), 'utf8').trim(); } catch {}
    return fs.readFileSync(path.join(g, 'packed-refs'), 'utf8').split('\n').find((l) => l.trim().endsWith(` ${ref}`))?.split(' ')[0] || '';
  } catch { return ''; }
}
