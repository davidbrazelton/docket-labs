import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { dataKind, homeKind, stateForBackup, writeTarGz, readTarGz, tarGzBuffer, mirror, restoreMirror, restoreFile, snapshotName, snapshotsToDrop,
  backupDue, backupStatus, bannerShown, snoozeUntil, lock, unlock, findBackups, stateMerge, machineFolder, backupFolderFor } from '../backup.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'docket-backup-'));
const put = (f, text, mtime) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if (mtime) fs.utimesSync(f, new Date(mtime), new Date(mtime)); };

test('what goes in: logs, caches and indexes stay out; sign-ins and keys are secret', () => {
  assert.equal(dataKind('plans/p1/plan.json'), 'keep');
  assert.equal(dataKind('history-acme.json'), 'keep');
  for (const f of ['runner-events.log', 'tool-output/x.txt', 'screen/a.png', 'usage-index.json', 'perf-archive/2026-11.jsonl', 'helper-playwright-acme-1.log']) assert.equal(dataKind(f), 'skip', f);
  for (const f of ['relay-tokens.json', 'remote-key.pem', 'runner-token', 'tool-token']) assert.equal(dataKind(f), 'secret', f);
  assert.equal(homeKind('projects/C--Work-acme/abc.jsonl'), 'keep');
  assert.equal(homeKind('projects/C--Work-acme/memory/MEMORY.md'), 'keep');
  assert.equal(homeKind('skills/x/SKILL.md'), 'keep');
  assert.equal(homeKind('settings.json'), 'keep');
  for (const f of ['cache/a', 'telemetry/b.json', 'shell-snapshots/s.sh', 'statsig/x', 'backups/.claude.json.bak', 'plugins/m/node_modules/a.js', 'policy-limits.json.tmp.1a2b', '.claude.json.tmp.52100.8f']) assert.equal(homeKind(f), 'skip', f);
  for (const f of ['.credentials.json', '.claude.json', 'auth.json', 'hosts.yml']) assert.equal(homeKind(f), 'secret', f);
  assert.equal(homeKind('projects\\C--Work\\x.jsonl'), 'keep', 'Windows separators');
});

test('the session list leaves out this computer\'s keys', () => {
  const s = stateForBackup({ sessions: { a: { client: 'acme' } }, computerKey: 'k', remoteControl: { secret: 's', on: true }, agents: { x: { token: 't', name: 'Ann' } } });
  assert.deepEqual(s, { sessions: { a: { client: 'acme' } }, agents: { x: { name: 'Ann' } } });
});

test('.tar.gz: written and read back, long and non-ASCII names too; a file gone by then is named, not fatal', async () => {
  const d = tmp();
  put(path.join(d, 'a.txt'), 'hello', Date.UTC(2026, 0, 2));
  const long = 'data/' + 'deep/'.repeat(30) + 'file.json', uni = 'data/plans/café ☕.json';
  const r = await writeTarGz(path.join(d, 'out', 'x.tar.gz'), [
    { name: 'manifest.json', data: '{"a":1}' }, { name: 'a.txt', abs: path.join(d, 'a.txt') }, { name: long, data: 'L' }, { name: uni, data: Buffer.from([1, 2, 3]) },
    { name: 'gone.txt', abs: path.join(d, 'nope.txt') },
  ]);
  assert.deepEqual(r.missed.length, 1);
  assert.ok(!fs.existsSync(path.join(d, 'out', 'x.tar.gz.part')));
  const back = readTarGz(fs.readFileSync(path.join(d, 'out', 'x.tar.gz')));
  assert.deepEqual(back.map((e) => e.name), ['manifest.json', 'a.txt', long, uni]);
  assert.equal(back[1].data.toString(), 'hello');
  assert.equal(back[1].mtimeMs, Date.UTC(2026, 0, 2));
  assert.deepEqual([...back[3].data], [1, 2, 3]);
  assert.deepEqual(readTarGz(tarGzBuffer([{ name: 'b', data: 'x' }])).map((e) => e.data.toString()), ['x']);
});

test('.tar.gz opens with the system tar', { skip: (() => { try { execFileSync('tar', ['--version'], { stdio: 'ignore' }); return false; } catch { return 'no tar here'; } })() }, async () => {
  const d = tmp(), f = path.join(d, 's.tar.gz');
  await writeTarGz(f, [{ name: 'data/plans/p.json', data: '{"ok":true}' }, { name: 'data/' + 'x'.repeat(120) + '.json', data: 'long' }]);
  const list = execFileSync('tar', ['-tzf', 's.tar.gz'], { cwd: d, encoding: 'utf8' }).trim().split(/\r?\n/);
  assert.ok(list.includes('data/plans/p.json'), list.join());
  assert.ok(list.some((n) => n.endsWith('x'.repeat(120) + '.json')), 'the pax name');
});

test('the mirror copies only what changed, never deletes, and keeps secrets apart; restore keeps newer files here', async () => {
  const src = tmp(), dest = tmp(), back = tmp();
  put(path.join(src, 'projects', 'p', 'a.jsonl'), 'one', Date.now() - 60000);
  put(path.join(src, 'projects', 'p', 'memory', 'MEMORY.md'), 'mem', Date.now() - 60000);
  put(path.join(src, 'cache', 'big.bin'), 'x');
  put(path.join(src, '.credentials.json'), '{"t":1}');
  let r = await mirror(src, dest, homeKind);
  assert.equal(r.copied, 2);
  assert.deepEqual(r.secret.map((f) => f.rel), ['.credentials.json']);
  assert.ok(!fs.existsSync(path.join(dest, 'cache')) && !fs.existsSync(path.join(dest, '.credentials.json')));
  r = await mirror(src, dest, homeKind);
  assert.equal(r.copied, 0, 'nothing changed');
  put(path.join(src, 'projects', 'p', 'a.jsonl'), 'one two');
  fs.rmSync(path.join(src, 'projects', 'p', 'memory'), { recursive: true });
  r = await mirror(src, dest, homeKind);
  assert.equal(r.copied, 1);
  assert.ok(fs.existsSync(path.join(dest, 'projects', 'p', 'memory', 'MEMORY.md')), 'a file gone here stays in the backup');
  // Restore into a home that has a newer a.jsonl: it stays; the missing memory comes back.
  put(path.join(back, 'projects', 'p', 'a.jsonl'), 'newer here', Date.now() + 60000);
  const rr = await restoreMirror(dest, back);
  assert.equal(fs.readFileSync(path.join(back, 'projects', 'p', 'a.jsonl'), 'utf8'), 'newer here');
  assert.equal(fs.readFileSync(path.join(back, 'projects', 'p', 'memory', 'MEMORY.md'), 'utf8'), 'mem');
  assert.equal(rr.copied, 1); assert.equal(rr.kept, 1);
  const f = path.join(back, 'x.json');
  assert.equal(restoreFile(f, 'old', Date.now() - 10000), true);
  assert.equal(restoreFile(f, 'older', Date.now() - 50000), false, 'an older backup copy does not overwrite');
});

test('snapshots kept: the newest 7 days, then one a week for 4 weeks', () => {
  const names = [];
  for (let i = 0; i < 60; i++) names.push(snapshotName(Date.UTC(2026, 11, 23, 12) - i * 86400000));
  const drop = new Set(snapshotsToDrop(names)), kept = names.filter((n) => !drop.has(n));
  assert.equal(kept.length, 11);
  assert.deepEqual(kept.slice(0, 7), names.slice(0, 7));
  assert.ok(snapshotsToDrop(['docket-2026-12-23.tar.gz', 'other.txt']).length === 0, 'other files are left alone');
});

test('when a backup is due', () => {
  const at = (h, d = 23) => new Date(2026, 11, d, h, 0, 0).getTime();
  const cfg = { folder: 'G:/x', when: 'nightly', hour: 23 };
  assert.equal(backupDue({ ...cfg }, at(22)), true, 'never backed up: yesterday 23:00 has passed');
  assert.equal(backupDue({ ...cfg, lastOk: at(23, 22) + 60000 }, at(22)), false, 'last night\'s worked');
  assert.equal(backupDue({ ...cfg, lastOk: at(23, 22) + 60000 }, at(23) + 60000), true, 'tonight\'s is due');
  assert.equal(backupDue({ ...cfg, lastOk: at(23, 20) }, at(9)), true, 'missed while off: runs when Docket is open');
  assert.equal(backupDue({ ...cfg, lastOk: at(23, 20), lastTry: at(9) - 60000 }, at(9)), false, 'failed a minute ago: wait an hour');
  assert.equal(backupDue({ ...cfg, lastOk: at(23, 20), lastTry: at(9) - 2 * 3600000 }, at(9)), true);
  assert.equal(backupDue({ ...cfg, when: 'manual' }, at(9)), false);
  assert.equal(backupDue({ when: 'nightly' }, at(9)), false, 'no folder');
  assert.equal(backupDue({ ...cfg, when: '6h', lastOk: at(9) - 5 * 3600000 }, at(9)), false);
  assert.equal(backupDue({ ...cfg, when: '6h', lastOk: at(9) - 7 * 3600000 }, at(9)), true);
});

test('the banner: none, stale, ok; Tomorrow and I back up another way', () => {
  const now = Date.UTC(2026, 11, 23, 12);
  assert.equal(backupStatus({}, now), 'none');
  assert.equal(backupStatus({ folder: 'x', lastOk: now - 86400000 }, now), 'ok');
  assert.equal(backupStatus({ folder: 'x', lastOk: now - 4 * 86400000 }, now), 'stale');
  assert.equal(backupStatus({ folder: 'x', setAt: now - 3600000, lastTry: now, lastError: 'G: missing' }, now), 'ok', 'a new setup gets a day');
  assert.equal(backupStatus({ folder: 'x', setAt: now - 2 * 86400000, lastTry: now, lastError: 'G: missing' }, now), 'stale');
  assert.equal(bannerShown({}, now), true);
  assert.equal(bannerShown({ snoozeUntil: now + 1000 }, now), false);
  assert.equal(bannerShown({ bannerOff: true }, now), false);
  const s = new Date(snoozeUntil(new Date(2026, 11, 23, 15).getTime()));
  assert.deepEqual([s.getDate(), s.getHours()], [24, 9]);
});

test('the passphrase lock', () => {
  const box = lock(Buffer.from('sign-ins'), 'correct horse battery');
  assert.ok(!box.includes(Buffer.from('sign-ins')));
  assert.equal(unlock(box, 'correct horse battery').toString(), 'sign-ins');
  assert.equal(unlock(box, 'wrong passphrase!!'), null);
  assert.equal(unlock(Buffer.from('junk'), 'x'), null);
});

test('finding backups and merging a session list', () => {
  const base = tmp(), dir = backupFolderFor(base, 'PAT-DESKTOP');
  put(path.join(dir, 'backup.json'), JSON.stringify({ version: 1, machine: 'PAT-DESKTOP', savedAt: '2026-12-20T23:00:00Z' }));
  put(path.join(dir, 'snapshots', 'docket-2026-12-20.tar.gz'), 'x'); put(path.join(dir, 'snapshots', 'docket-2026-12-19.tar.gz'), 'x');
  put(path.join(base, 'Docket Backups', 'junk', 'readme.txt'), 'not a backup');
  const found = findBackups([{ name: 'Google Drive', path: base }, { name: 'missing', path: path.join(base, 'nope') }]);
  assert.deepEqual(found.map((b) => [b.machine, b.base, b.snapshots[0]]), [['PAT-DESKTOP', 'Google Drive', 'docket-2026-12-20.tar.gz']]);
  assert.equal(machineFolder('PAT:LAPTOP. '), 'PAT-LAPTOP');
  const m = stateMerge({ sessions: { a: { client: 'acme' } }, groups: { acme: [{ id: 'g1' }] } },
    { sessions: { a: { client: 'old', title: 'kept here' }, b: { client: 'acme-old' } }, groups: { 'acme-old': [{ id: 'g1' }, { id: 'g2' }] }, agents: { x: { desk: 'acme-old' } } }, { 'acme-old': 'acme' });
  assert.deepEqual(m.sessions, { b: { client: 'acme' } });
  assert.deepEqual(m.groups, { acme: [{ id: 'g2' }] });
  assert.deepEqual(m.agents, { x: { desk: 'acme' } });
});

test('Stop: the mirror stops between files, and a stopped backup is not due again until pausedUntil (#1813)', async () => {
  const src = tmp(), dest = tmp();
  for (let i = 0; i < 40; i++) put(path.join(src, 'projects', 'p', `${i}.jsonl`), 'x'.repeat(100));
  let n = 0;
  const r = await mirror(src, dest, homeKind, { onFile: () => n++, stop: () => n >= 5 });
  assert.ok(r.copied < 40 && r.copied >= 5, `copied ${r.copied}`);
  for (const f of fs.readdirSync(path.join(dest, 'projects', 'p'))) assert.ok(!f.endsWith('.part'), 'no half-written file');
  const now = new Date(2026, 11, 23, 9).getTime();
  assert.equal(backupDue({ folder: 'x', when: 'nightly', hour: 23, pausedUntil: now + 1000 }, now), false);
  assert.equal(backupDue({ folder: 'x', when: 'nightly', hour: 23, pausedUntil: now - 1000 }, now), true);
});
