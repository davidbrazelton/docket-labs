// Undo for archive, delete, group delete, schedule delete, moves and End (#1340): the undo list, what each action
// saves and how it is put back (undo.mjs), and bringing a deleted conversation back out of the Recycle Bin (platform.mjs).
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UNDO_KEEP, addUndo, undoText, undoView, snapFields, putFields, groupDeleteSnap, groupBack, deleteSnap, deleteBack } from '../undo.mjs';
import { binRecord, restoreFromBin } from '../platform.mjs';

const entry = (over = {}) => ({ id: 'u_' + Math.random().toString(36).slice(2, 8), kind: 'archive', at: Date.now(), title: 'Fix the build', n: 1, data: { ids: ['a'] }, ...over });

test('the list keeps the newest few, newest first', () => {
  const list = [];
  for (let i = 0; i < UNDO_KEEP + 3; i++) addUndo(list, entry({ title: `s${i}` }));
  assert.equal(list.length, UNDO_KEEP);
  assert.equal(list[0].title, `s${UNDO_KEEP + 2}`);
});

test('one batch (Delete N, Group N) folds into one entry that undoes them all', () => {
  const list = [];
  addUndo(list, entry({ kind: 'delete', batch: 'd1', sessionId: 'a', data: { items: [{ id: 'a' }] } }));
  const e = addUndo(list, entry({ kind: 'delete', batch: 'd1', sessionId: 'b', data: { items: [{ id: 'b' }] } }));
  assert.equal(list.length, 1);
  assert.equal(e.n, 2);
  assert.deepEqual(e.data.items.map((x) => x.id), ['a', 'b']);
  assert.equal(e.sessionId, null, 'several sessions: none is picked to open');
  addUndo(list, entry({ kind: 'move', batch: 'm1', data: { items: [{ id: 'a' }], recs: { a: { groupId: 'g1' } } } }));
  addUndo(list, entry({ kind: 'move', batch: 'm1', data: { items: [{ id: 'a' }], recs: { a: { groupId: 'g2' } } } }));
  assert.equal(list.length, 2);
  assert.deepEqual(list[0].data.recs.a, { groupId: 'g1' }, 'a later move in the batch keeps the first copy, from before it all');
  addUndo(list, entry({ kind: 'delete', batch: 'd2' }));
  assert.equal(list.length, 3, 'another batch is its own entry');
});

test('the toast and the ☰ row say what was done, and the page never gets the saved copies', () => {
  assert.equal(undoText({ kind: 'archive', title: 'Fix the build', n: 1 }), 'Archived "Fix the build"');
  assert.equal(undoText({ kind: 'archive', title: 'Fix the build', n: 3 }), 'Archived "Fix the build" and 2 more');
  assert.equal(undoText({ kind: 'group-delete', title: 'Work' }), 'Deleted the group "Work"');
  assert.equal(undoText({ kind: 'end', title: '' }), 'Ended "Untitled"');
  const v = undoView(entry({ sessionId: 'a' }));
  assert.deepEqual(Object.keys(v).sort(), ['at', 'id', 'kind', 'n', 'sessionId', 'text']);
});

test('undo of archive restores the same set, and only the ones it archived', () => {
  // the server notes only the sessions that were not archived yet, and Undo restores exactly those
  const archived = { a: false, b: true, c: false };
  const fresh = ['a', 'b', 'c'].filter((x) => !archived[x]);
  const list = [];
  const e = addUndo(list, entry({ kind: 'archive', data: { ids: fresh }, n: fresh.length, sessionId: fresh[0] }));
  for (const x of ['a', 'b', 'c']) archived[x] = true;
  for (const x of e.data.ids) archived[x] = false;
  assert.deepEqual(archived, { a: false, b: true, c: false });
  assert.equal(undoView(e).text, 'Archived "Fix the build" and 1 more');
});

test('undo of a move puts back each field as it was, and removes one that was not there', () => {
  const sessions = { a: { client: 'acme', groupId: 'g1' }, b: { client: 'acme', parentId: 'a', reportsTo: 'a' }, c: { client: 'acme' } };
  const snap = snapFields(sessions, ['a', 'b', 'c', 'd']);
  assert.deepEqual(snap, { a: { groupId: 'g1' }, b: { parentId: 'a', reportsTo: 'a' }, c: {}, d: null });
  // the drag: a goes under c, b drops its own group choice, d gets a record
  Object.assign(sessions.a, { parentId: 'c', reportsTo: 'c' }); delete sessions.a.groupId;
  sessions.b.groupId = ''; sessions.c.groupId = 'g2'; sessions.d = { client: 'acme', parentId: '' };
  putFields(sessions, snap, 'acme');
  assert.deepEqual(sessions, { a: { client: 'acme', groupId: 'g1' }, b: { client: 'acme', parentId: 'a', reportsTo: 'a' }, c: { client: 'acme' }, d: { client: 'acme' } });
});

test('undo of a group delete puts the group back in its place, with its sessions and schedules', () => {
  const groups = [{ id: 'g1', name: 'One' }, { id: 'g2', name: 'Two' }, { id: 'g3', name: 'Three' }];
  const sessions = { a: { groupId: 'g2' }, b: { groupId: 'g1' }, c: { groupId: 'g2' } };
  const schedules = [{ id: 'daily', groupId: 'g2' }, { id: 'weekly', groupId: 'g3' }];
  const g = groups[1], snap = groupDeleteSnap(groups, g, sessions, schedules);
  assert.deepEqual(snap, { group: { id: 'g2', name: 'Two' }, index: 1, sessions: ['a', 'c'], schedules: ['daily'] });
  // the delete, as the server does it
  groups.splice(1, 1); delete sessions.a.groupId; delete sessions.c.groupId; schedules[0].groupId = null;
  sessions.c.groupId = 'g3'; // moved somewhere else since: left there
  const back = groupBack(groups, JSON.parse(JSON.stringify(snap)), sessions);
  assert.deepEqual(groups.map((x) => x.id), ['g1', 'g2', 'g3']);
  assert.deepEqual(sessions, { a: { groupId: 'g2' }, b: { groupId: 'g1' }, c: { groupId: 'g3' } });
  assert.deepEqual(back, ['daily'], 'the schedules to move back into it');
  assert.throws(() => groupBack(groups, snap, sessions), /back already/);
});

test('undo of a delete brings back its record and the sessions it started under it', () => {
  const sessions = { a: { client: 'acme', title: 'Parent', groupId: 'g1', cards: [{ ev: { k: 'offer' } }] }, k1: { client: 'acme', parentId: 'a' }, k2: { client: 'acme', parentId: 'a', reportsTo: 'a' } };
  const snap = JSON.parse(JSON.stringify(deleteSnap(sessions, 'a', ['k1', 'k2', 'k3'])));
  // the delete: the record goes, the children move to the top level, one known only to the desktop app gets a record
  delete sessions.a; sessions.k1 = { client: 'acme', parentId: '', groupId: 'g1' }; sessions.k2 = { client: 'acme', parentId: '' }; sessions.k3 = { client: 'acme', parentId: '' };
  const deleted = deleteBack(sessions, ['x', 'a'], 'a', snap, 'acme');
  assert.deepEqual(deleted, ['x']);
  assert.deepEqual(sessions.a, { client: 'acme', title: 'Parent', groupId: 'g1', cards: [{ ev: { k: 'offer' } }] });
  assert.deepEqual(sessions.k1, { client: 'acme', parentId: 'a' });
  assert.deepEqual(sessions.k2, { client: 'acme', parentId: 'a', reportsTo: 'a' });
  assert.deepEqual(sessions.k3, { client: 'acme' }, 'the desktop app says its parent again');
});

// A Windows $I file as the Recycle Bin writes it (version 2): size, when, and the old path.
function iFile(p, at) {
  const name = Buffer.from(p + '\0', 'utf16le'), b = Buffer.alloc(28 + name.length);
  b.writeBigInt64LE(2n, 0); b.writeBigInt64LE(123n, 8);
  b.writeBigInt64LE(BigInt(at + 11644473600000) * 10000n, 16); b.writeInt32LE(name.length / 2, 24); name.copy(b, 28);
  return b;
}

test('binRecord reads the old path and time from a Windows $I file, both versions', () => {
  assert.deepEqual(binRecord(iFile('C:\\Home\\projects\\C--Work\\a.jsonl', 1700000000000)), { path: 'C:\\Home\\projects\\C--Work\\a.jsonl', at: 1700000000000 });
  const v1 = Buffer.alloc(24 + 520); v1.writeBigInt64LE(1n, 0); v1.write('C:\\x.txt', 24, 'utf16le');
  assert.equal(binRecord(v1).path, 'C:\\x.txt');
  assert.equal(binRecord(Buffer.alloc(4)), null);
});

test('undo of a delete brings the conversation back out of a Windows Recycle Bin, the newest copy', { skip: process.platform !== 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-undo-'));
  try {
    const home = path.join(root, 'projects', 'C--Work'), bin = path.join(root, 'bin', 'S-1-5-21-1');
    fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(bin, { recursive: true });
    const file = path.join(home, 'abc.jsonl'), folder = path.join(home, 'abc');
    fs.writeFileSync(path.join(bin, '$RAAA111.jsonl'), 'old'); fs.writeFileSync(path.join(bin, '$IAAA111.jsonl'), iFile(file, 1000));
    fs.writeFileSync(path.join(bin, '$RBBB222.jsonl'), 'new'); fs.writeFileSync(path.join(bin, '$IBBB222.jsonl'), iFile(file.toUpperCase(), 2000));
    fs.mkdirSync(path.join(bin, '$RCCC333')); fs.writeFileSync(path.join(bin, '$RCCC333', 'agent.jsonl'), 'x'); fs.writeFileSync(path.join(bin, '$ICCC333'), iFile(folder, 2000));
    const out = restoreFromBin([file, folder, path.join(home, 'gone.jsonl')], { platform: 'win32', bins: [bin, path.join(root, 'not-mine')] });
    assert.deepEqual(out.map((r) => r.status), ['restored', 'restored', 'missing']);
    assert.equal(fs.readFileSync(file, 'utf8'), 'new');
    assert.equal(fs.readFileSync(path.join(folder, 'agent.jsonl'), 'utf8'), 'x');
    assert.ok(!fs.existsSync(path.join(bin, '$IBBB222.jsonl')), 'its $I record goes with it');
    assert.ok(fs.existsSync(path.join(bin, '$RAAA111.jsonl')), 'the older copy stays in the bin');
    assert.equal(restoreFromBin([file], { platform: 'win32', bins: [bin] })[0].status, 'exists', 'nothing is moved over a file that is back');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('undo of a delete brings it back out of the Trash on Linux and on a Mac', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-undo-'));
  try {
    const home = path.join(root, 'home'), file = path.join(home, 'abc.jsonl');
    fs.mkdirSync(home);
    const trash = path.join(root, 'Trash');
    fs.mkdirSync(path.join(trash, 'files'), { recursive: true }); fs.mkdirSync(path.join(trash, 'info'));
    fs.writeFileSync(path.join(trash, 'files', 'abc.jsonl'), 'linux');
    fs.writeFileSync(path.join(trash, 'info', 'abc.jsonl.trashinfo'), `[Trash Info]\nPath=${encodeURI(file)}\nDeletionDate=2026-12-07T10:00:00\n`);
    assert.equal(restoreFromBin([file], { platform: 'linux', bins: [trash] })[0].status, 'restored');
    assert.equal(fs.readFileSync(file, 'utf8'), 'linux');
    assert.ok(!fs.existsSync(path.join(trash, 'info', 'abc.jsonl.trashinfo')));
    fs.rmSync(file);
    const mac = path.join(root, '.Trash');
    fs.mkdirSync(mac); fs.writeFileSync(path.join(mac, 'abc 2.jsonl'), 'mac');
    assert.equal(restoreFromBin([file], { platform: 'darwin', bins: [mac] })[0].status, 'restored');
    assert.equal(fs.readFileSync(file, 'utf8'), 'mac');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
