// An agent's ⚡ jobs (#1472): what a trigger is, which pull requests' checks just finished, which file changes count,
// and what a run is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanTrigger, triggerWhen, checksFinished, checksQuery, fileCounts, triggerContext } from '../triggers.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('cleanTrigger checks what the page sent and keeps what a change leaves out', () => {
  assert.throws(() => cleanTrigger({ kind: 'mail', task: 'x' }), /what starts/);
  assert.throws(() => cleanTrigger({ kind: 'checks', repo: 'acme/site' }), /what each run/);
  assert.throws(() => cleanTrigger({ kind: 'checks', task: 'x', repo: 'just-a-name' }), /owner\/name/);
  const c = cleanTrigger({ kind: 'checks', task: ' Tell its session. ', repo: 'https://github.com/acme/site.git', on: 'pass' }, { id: 'tr_1' });
  assert.deepEqual(c, { id: 'tr_1', kind: 'checks', title: '', task: 'Tell its session.', enabled: true, repo: 'acme/site', on: 'pass' });
  assert.equal(cleanTrigger({ kind: 'checks', task: 'x', repo: 'acme/site', on: 'maybe' }).on, 'done');
  const off = cleanTrigger({ enabled: false }, { was: c });
  assert.equal(off.id, 'tr_1');
  assert.equal(off.enabled, false);
  assert.equal(off.repo, 'acme/site');
  assert.throws(() => cleanTrigger({ kind: 'files', task: 'x', path: 'pricing' }), /full path/);
  assert.equal(cleanTrigger({ kind: 'files', task: 'x', path: 'C:\\Work\\pricing' }).path, 'C:\\Work\\pricing');
  assert.throws(() => cleanTrigger({ kind: 'files', task: 'x', path: '/srv/pricing' }, { cloud: true }), /cloud agent cannot watch/);
  assert.equal(triggerWhen(c), "When a pull request's checks pass in acme/site");
  assert.equal(triggerWhen({ kind: 'files', path: '/srv/pricing' }), 'When /srv/pricing changes');
});

test("a pull request's checks start a run once, when they finish", () => {
  const pr = (number, sha, checks) => ({ number, title: `PR ${number}`, url: `https://github.com/acme/site/pull/${number}`, sha, checks });
  // The first look only learns: what already finished starts nothing.
  let r = checksFinished([pr(1, 'a', 'pass'), pr(2, 'b', 'pending')], null);
  assert.deepEqual(r.fire, []);
  // #2 finishes: one run. #1 is still the same pass: nothing.
  r = checksFinished([pr(1, 'a', 'pass'), pr(2, 'b', 'fail')], r.next);
  assert.deepEqual(r.fire.map((p) => p.number), [2]);
  r = checksFinished([pr(1, 'a', 'pass'), pr(2, 'b', 'fail')], r.next);
  assert.deepEqual(r.fire, [], 'the same finish does not start a second run');
  // A new commit on #1, checked between two looks, counts; one still running does not yet.
  r = checksFinished([pr(1, 'c', 'pass'), pr(3, 'd', 'pending')], r.next);
  assert.deepEqual(r.fire.map((p) => p.number), [1]);
  // Only when they pass.
  const seen = checksFinished([pr(4, 'e', 'pending'), pr(5, 'f', 'pending')], null).next;
  assert.deepEqual(checksFinished([pr(4, 'e', 'pass'), pr(5, 'f', 'fail')], seen, 'pass').fire.map((p) => p.number), [4]);
  assert.deepEqual(checksFinished([pr(4, 'e', 'pass'), pr(5, 'f', 'fail')], seen, 'fail').fire.map((p) => p.number), [5]);
  assert.match(checksQuery('acme/site'), /repository\(owner: "acme", name: "site"\) \{ pullRequests\(states: OPEN/);
});

test('which file changes count', () => {
  assert.ok(fileCounts('price-sheet-2027.xlsx'));
  assert.ok(fileCounts('sub\\sheet.csv'));
  for (const n of ['.git\\index', 'node_modules/x/y.js', 'a/.git/HEAD', 'notes.txt~', '.sheet.swp', 'x.tmp', '']) assert.equal(fileCounts(n), false, n);
});

test('what a run started by a ⚡ job is told', () => {
  const a = { name: 'Bid writer' };
  const t = { kind: 'checks', title: 'Ship it', repo: 'acme/site' };
  const said = triggerContext(a, 'Acme', t, { pr: { number: 7, title: 'New footer', url: 'https://github.com/acme/site/pull/7', checks: 'pass' } });
  assert.match(said, /run of the agent "Bid writer" on Acme, started by its job "Ship it": the checks of pull request #7 "New footer" in acme\/site passed \(https:\/\/github\.com\/acme\/site\/pull\/7\)/);
  const files = Array.from({ length: 25 }, (_, i) => `f${i}.csv`);
  const f = triggerContext(a, 'Acme', { kind: 'files', path: 'C:\\pricing' }, { files });
  assert.match(f, /started by one of its jobs: C:\\pricing changed \(f0\.csv, .*f19\.csv, and 5 more\)/);
});

test('the app wires ⚡ jobs in', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /from '\.\/triggers\.mjs'/);
  assert.match(server, /a\.triggers = b\.triggers !== undefined \? checkTriggers\(b\.triggers, was\) : was\?\.triggers \|\| \[\];/, 'kept when a save leaves them out');
  assert.match(server, /record: \{ triggerId: t\.id[,} ]/,'a run is marked with the job that started it');
  assert.match(server, /if \(triggerBusy\(now\.t\) \|\| Date\.now\(\) - \(triggerRuns\.get\(id\)\?\.ended \|\| 0\) < 30000\) return;/, "its own run's changes start nothing");
  assert.match(server, /'triggers\.mjs'/, 'a change to triggers.mjs restarts the app');
});
