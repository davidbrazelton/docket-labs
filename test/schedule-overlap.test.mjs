// Tests for a schedule's run starting while an earlier run is still open (schedule-overlap.mjs, #1844). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openRunOf, openRunNote, supersededRuns, supersedeBacklog } from '../schedule-overlap.mjs';

const run = (id, at, more = {}) => ({ id, at, lastDone: true, doneAt: at + 5, seenAt: at + 10, ...more });

test('the newest earlier run is open while it is not done, or done and not opened since', () => {
  assert.deepEqual(openRunOf([run('a', 100), run('b', 200, { lastDone: false })]), { id: 'b', at: 200, why: 'not done' });
  assert.deepEqual(openRunOf([run('a', 100), run('b', 200, { seenAt: 0 })]), { id: 'b', at: 200, why: 'unread' });
  assert.equal(openRunOf([run('a', 100, { lastDone: false }), run('b', 200)]), null, 'only the newest earlier run is looked at');
  assert.equal(openRunOf([]), null);
});

test('archived and parked runs are not the open run', () => {
  assert.equal(openRunOf([run('a', 100), run('b', 200, { lastDone: false, archived: true })]), null);
  assert.deepEqual(openRunOf([run('a', 100, { lastDone: false }), run('b', 200, { parked: true })]).id, 'a');
});

test('the note for the new run names the open run, why, and the start of its last reply', () => {
  const note = openRunNote({ id: 'b', at: 200, why: 'not done' }, { said: 'Two orders still need a reply.', when: () => 'Mon 8:00' });
  assert.match(note, /started Mon 8:00 \(session b\)/);
  assert.match(note, /did not end done/);
  assert.match(note, /"Two orders still need a reply\."/);
  assert.match(note, /picks up what that one left or replaces it/);
  assert.equal(openRunNote(null), '');
});

test('a newer run that is done supersedes the older runs no one worked in since it started', () => {
  const runs = [run('a', 100), run('b', 200, { lastUserAt: 150 }), run('c', 300), run('d', 400)];
  assert.deepEqual(supersededRuns(runs, runs[2]), ['a', 'b'], 'not itself, and not a run newer than it');
});

test('a run worked in since the newer one started, working now, archived or parked is not superseded', () => {
  const runs = [run('a', 100, { lastUserAt: 350 }), run('b', 200), run('e', 220, { archived: true }), run('f', 240, { parked: true }), run('c', 300)];
  assert.deepEqual(supersededRuns(runs, runs[4], { working: (id) => id === 'b' }), []);
});

test('the one-time pass: the newest done run supersedes the older runs with no activity since it started (#1849)', () => {
  const runs = [run('a', 100, { lastDone: false, lastUserAt: 120 }), run('b', 200, { lastDone: false, lastUserAt: 350 }), run('c', 300), run('d', 400, { lastDone: false })];
  assert.deepEqual(supersedeBacklog(runs), [{ id: 'a', by: 'c' }], 'b has activity after c started; d is newer than c');
  assert.deepEqual(supersedeBacklog([run('a', 100, { lastDone: false }), run('b', 200, { lastDone: false })]), [], 'no run done, nothing superseded');
  assert.deepEqual(supersedeBacklog([run('a', 100), run('b', 200, { archived: true })]), [], 'an archived run does not supersede');
});
