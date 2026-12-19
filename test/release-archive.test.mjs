// Tests for updates with no git (#1439): the release archive's zip, the check of its signed manifest, the unpack that
// checks every file, the swap that keeps the old files, and putting them back. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip, writeZip, safePath, kept, checkRelease, unpackRelease, swapIn, undoRelease, pendingUndo, installedRelease, releaseHead,
  releaseFolders, beforeSwap, gitHeadFile } from '../release-archive.mjs';
import { signManifest, sha256 } from '../signed-update.mjs';

const k = crypto.generateKeyPairSync('ed25519'), keys = [k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-release-'));
const C1 = 'a'.repeat(40), C2 = 'b'.repeat(40);
// A release of files { path: text }: its zip, manifest and signed release.json.
function release(files, { commit = C2, version = '1.310.1', at = 2000, copy = 'private', x = [] } = {}) {
  const list = Object.entries(files).map(([p, s]) => ({ path: p, data: Buffer.from(s) }));
  const zip = writeZip(list);
  const m = { kind: 'docket-release', copy, commit, version, at, file: `docket-${commit.slice(0, 12)}.zip`, size: zip.length, sha256: sha256(zip),
    files: list.map((f) => ({ p: f.path, sha256: sha256(f.data), size: f.data.length, ...(x.includes(f.path) ? { x: true } : {}) })) };
  return { zip, m, doc: signManifest(m, k.privateKey) };
}
const put = (root, files) => { for (const [p, s] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); } };
const read = (root, p) => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { return null; } };

test('a zip written for a release reads back, file for file, with folders and UTF-8 names', () => {
  const files = [{ path: 'server.mjs', data: Buffer.from('x'.repeat(5000)) }, { path: 'tips/über.webp', data: crypto.randomBytes(3000) }, { path: 'empty.txt', data: Buffer.alloc(0) }];
  const back = readZip(writeZip(files));
  assert.deepEqual(back.map((f) => f.path), files.map((f) => f.path));
  for (let i = 0; i < files.length; i++) assert.ok(back[i].data.equals(files[i].data));
  assert.throws(() => readZip(Buffer.from('not a zip at all, not even close to one')), /not a zip/);
});

test('a release may hold only safe paths, and never what each computer keeps for itself', () => {
  for (const ok of ['server.mjs', 'tips/a.webp', 'lib/updates/paths.mjs', '.github/workflows/x.yml']) assert.ok(safePath(ok) && !kept(ok), ok);
  for (const no of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', '', 'a//b', './x']) assert.equal(safePath(no), false, no);
  for (const k of ['clients.local.json', 'portal-state.json', 'portal-state-dev.json', 'schedules.json', 'data/x', 'data-dev/y', 'uploads/z', 'browser/a',
    'node_modules/ws/index.js', '.git/config', 'portal.log', 'portal-events.log', 'release.json']) assert.ok(kept(k), k);
});

test('the manifest is checked: signed, this copy, safe files, not older', () => {
  const { doc, m } = release({ 'server.mjs': 's' });
  assert.equal(checkRelease(doc, { keys, copy: 'private', version: '1.310.0' }).commit, m.commit);
  assert.throws(() => checkRelease({ manifest: doc.manifest }, { keys, copy: 'private' }), /refused: it is not signed/);
  assert.throws(() => checkRelease({ ...doc, manifest: doc.manifest.replace('1.310.1', '1.399.0') }, { keys, copy: 'private' }), /signature does not match/);
  assert.throws(() => checkRelease(doc, { keys, copy: 'labs' }), /not this one \(labs\)/);
  assert.throws(() => checkRelease(doc, { keys, copy: 'private', version: '1.311.0' }), /older than this install's v1\.311\.0/);
  assert.throws(() => checkRelease(doc, { keys, copy: 'private', last: { at: 3000 } }), /before the last signed update taken here/);
  assert.throws(() => checkRelease(release({ '../evil.mjs': 'x' }).doc, { keys, copy: 'private' }), /lists \.\.\/evil\.mjs, which a release may not hold/);
  assert.throws(() => checkRelease(release({ 'clients.local.json': '[]' }).doc, { keys, copy: 'private' }), /lists clients\.local\.json/);
  assert.throws(() => checkRelease(signManifest({ ...m, kind: 'docket-bundle' }, k.privateKey), { keys, copy: 'private' }), /not a docket-release/);
});

test('the unpack checks the archive and every file in it against the signed manifest', () => {
  const dir = tmp(), staging = path.join(dir, 'staging');
  const { zip, m } = release({ 'server.mjs': 'new server', 'a/b.txt': 'b' });
  unpackRelease(zip, m, staging);
  assert.equal(read(staging, 'a/b.txt'), 'b');
  const changed = Buffer.from(zip); changed[40] ^= 1;
  assert.throws(() => unpackRelease(changed, m, staging), /does not match its signed SHA-256 and size/);
  // A zip that matches its manifest's hash but whose files do not: the manifest is signed over a lie, so it is refused.
  const other = release({ 'server.mjs': 'evil', 'a/b.txt': 'b' });
  assert.throws(() => unpackRelease(other.zip, { ...m, size: other.zip.length, sha256: sha256(other.zip) }, staging), /server\.mjs in the archive does not match/);
  const extra = release({ 'server.mjs': 'new server', 'a/b.txt': 'b', 'more.mjs': 'x' });
  assert.throws(() => unpackRelease(extra.zip, { ...m, size: extra.zip.length, sha256: sha256(extra.zip) }, staging), /holds more\.mjs, which its manifest does not list/);
  const fewer = release({ 'server.mjs': 'new server' });
  assert.throws(() => unpackRelease(fewer.zip, { ...m, size: fewer.zip.length, sha256: sha256(fewer.zip) }, staging), /lacks a\/b\.txt/);
  fs.rmSync(dir, { recursive: true, force: true });
});

for (const platform of ['win32', 'darwin']) {
  test(`the swap changes only what differs, keeps the old files, and undo puts them back (${platform})`, () => {
    const dir = tmp(), root = path.join(dir, 'docket');
    put(root, { 'server.mjs': 'old server', 'same.txt': 'same', 'gone.mjs': 'old only', 'start-docket.sh': 'old sh', 'clients.local.json': '[mine]', 'data/x.json': 'mine' });
    // The release this folder runs lists gone.mjs; the new one does not, so it goes.
    const before = release({ 'server.mjs': 'old server', 'same.txt': 'same', 'gone.mjs': 'old only', 'start-docket.sh': 'old sh' }, { commit: C1, version: '1.310.0', at: 1000 });
    fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(before.doc));
    const { zip, m, doc } = release({ 'server.mjs': 'new server', 'same.txt': 'same', 'lib/new.mjs': 'added', 'start-docket.sh': 'new sh' }, { x: ['start-docket.sh'] });
    const { staging, backup } = releaseFolders(root);
    unpackRelease(zip, m, staging);
    const r = swapIn({ root, staging, backup, m, doc, platform });
    assert.deepEqual(r, { changed: ['server.mjs', 'start-docket.sh'], added: ['lib/new.mjs'], removed: ['gone.mjs'] });
    assert.equal(read(root, 'server.mjs'), 'new server');
    assert.equal(read(root, 'lib/new.mjs'), 'added');
    assert.equal(read(root, 'gone.mjs'), null);
    assert.equal(read(root, 'clients.local.json'), '[mine]');
    assert.equal(read(root, 'data/x.json'), 'mine');
    if (platform !== 'win32' && process.platform !== 'win32') assert.equal(fs.statSync(path.join(root, 'start-docket.sh')).mode & 0o111, 0o111);
    assert.equal(releaseHead(root), C2);
    assert.equal(installedRelease(root).version, '1.310.1');
    assert.equal(fs.existsSync(staging), false);
    const u = pendingUndo(root);
    assert.deepEqual(u.from, { commit: C1, version: '1.310.0' });
    assert.equal(beforeSwap(root, 'server.mjs'), 'old server');
    assert.equal(beforeSwap(root, 'same.txt'), 'same');
    assert.equal(beforeSwap(root, 'lib/new.mjs'), '');
    undoRelease(root);
    assert.equal(read(root, 'server.mjs'), 'old server');
    assert.equal(read(root, 'start-docket.sh'), 'old sh');
    assert.equal(read(root, 'gone.mjs'), 'old only');
    assert.equal(read(root, 'lib/new.mjs'), null);
    assert.equal(releaseHead(root), C1);
    assert.equal(read(root, 'clients.local.json'), '[mine]');
    assert.equal(pendingUndo(root), null); // never undone twice
    assert.throws(() => undoRelease(root), /no swap to undo/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('a swap cut short (a file in use) puts back what it changed and says why', () => {
  const dir = tmp(), root = path.join(dir, 'docket');
  put(root, { 'a.mjs': 'old a', 'b.mjs': 'old b' });
  const { zip, m, doc } = release({ 'a.mjs': 'new a', 'b.mjs': 'new b' });
  const { staging, backup } = releaseFolders(root);
  unpackRelease(zip, m, staging);
  fs.rmSync(path.join(staging, 'b.mjs')); // the second file can't be copied in
  assert.throws(() => swapIn({ root, staging, backup, m, doc }), /ENOENT/);
  assert.equal(read(root, 'a.mjs'), 'old a');
  assert.equal(read(root, 'b.mjs'), 'old b');
  assert.equal(read(root, 'release.json'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a folder that took its first release from git records git\'s HEAD as the commit to go back to', () => {
  const dir = tmp(), root = path.join(dir, 'docket');
  put(root, { 'a.mjs': 'old', 'package.json': '{"version":"1.309.0"}', '.git/HEAD': 'ref: refs/heads/master\n', '.git/refs/heads/master': `${C1}\n` });
  assert.equal(gitHeadFile(root), C1);
  const { zip, m, doc } = release({ 'a.mjs': 'new', 'package.json': '{"version":"1.310.1"}' });
  const { staging, backup } = releaseFolders(root);
  unpackRelease(zip, m, staging);
  swapIn({ root, staging, backup, m, doc });
  assert.deepEqual(pendingUndo(root).from, { commit: C1, version: '1.309.0' });
  fs.rmSync(path.join(root, '.git', 'refs'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git', 'packed-refs'), `# pack-refs\n${C2} refs/heads/other\n${C1} refs/heads/master\n`);
  assert.equal(gitHeadFile(root), C1);
  fs.writeFileSync(path.join(root, '.git', 'HEAD'), `${C2}\n`);
  assert.equal(gitHeadFile(root), C2);
  assert.equal(gitHeadFile(path.join(dir, 'nowhere')), '');
  fs.rmSync(dir, { recursive: true, force: true });
});
