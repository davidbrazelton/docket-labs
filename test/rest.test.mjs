// Tests for rest.mjs, when an idle session is released from memory. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restDue, restMinutes, REST_DEFAULT, restBatteryMinutes, restMinutesFor, REST_BATTERY_DEFAULT, restDoneMinutes, REST_DONE_DEFAULT, restMinutesOf, memoryShort, earlyRests, LOW_MEMORY } from '../rest.mjs';

const now = 10 * 3600000;
const quiet = (min) => ({ engine: 'claude', status: 'idle', lastActivity: now - min * 60000 });

test('a Claude session idle past the set time rests; one quiet for less does not', () => {
  assert.equal(restDue(quiet(61), { now }), true);
  assert.equal(restDue(quiet(60), { now }), true);
  assert.equal(restDue(quiet(59), { now }), false);
  assert.equal(restDue(quiet(2), { now, minutes: 1 }), true, 'the test threshold');
  assert.equal(restDue({ status: 'idle', lastActivity: now - 2 * 60000 }, { now, minutes: 1 }), true, 'no engine is Claude');
});

test('0 minutes means never', () => {
  assert.equal(restDue(quiet(10000), { now, minutes: 0 }), false);
});

test('a session working, waiting on the person, or with jobs under way is left alone', () => {
  for (const status of ['starting', 'running', 'requires_action', 'ended']) assert.equal(restDue({ ...quiet(120), status }, { now }), false, status);
  assert.equal(restDue({ ...quiet(120), asks: 1 }, { now }), false, 'a question or permission prompt waiting');
  assert.equal(restDue(quiet(120), { now, runningJobs: 1 }), false, 'background jobs');
  assert.equal(restDue({ ...quiet(120), heldTurn: true }, { now }), false, 'a held turn');
  assert.equal(restDue(quiet(120), { now, signInOpen: true }), false, 'its desk has a browser sign-in window open');
  assert.equal(restDue({ ...quiet(120), compacting: { start: now } }, { now }), false, 'compacting');
  assert.equal(restDue({ ...quiet(120), reloading: true }, { now }), false, 'reloading for changed config');
  assert.equal(restDue(quiet(120), { now, paused: true }), false, 'Pause all');
});

test('one already resting or waking is not rested again', () => {
  assert.equal(restDue({ ...quiet(120), resting: true }, { now }), false);
  assert.equal(restDue({ ...quiet(120), waking: true }, { now }), false);
});

test('Grok and Codex sessions never rest: their chat cannot be resumed the same way', () => {
  assert.equal(restDue({ ...quiet(120), engine: 'grok' }, { now }), false);
  assert.equal(restDue({ ...quiet(120), engine: 'codex' }, { now }), false);
});

test('the setting: whole minutes, 0 kept, anything unusable is the default', () => {
  assert.equal(restMinutes(undefined), REST_DEFAULT);
  assert.equal(REST_DEFAULT, 60);
  assert.equal(restMinutes(0), 0);
  assert.equal(restMinutes('0'), 0);
  assert.equal(restMinutes('15'), 15);
  assert.equal(restMinutes(1.6), 2);
  assert.equal(restMinutes(-5), REST_DEFAULT);
  assert.equal(restMinutes('abc'), REST_DEFAULT);
  assert.equal(restMinutes(''), REST_DEFAULT);
  assert.equal(restMinutes(10 ** 9), 7 * 24 * 60);
});

test('the battery setting: default 10, 0 is off, anything else is the default', () => {
  assert.equal(REST_BATTERY_DEFAULT, 10);
  assert.equal(restBatteryMinutes(undefined), 10);
  assert.equal(restBatteryMinutes('abc'), 10);
  assert.equal(restBatteryMinutes(-1), 10);
  assert.equal(restBatteryMinutes(0), 0);
  assert.equal(restBatteryMinutes('5'), 5);
});

test('on battery the shorter time applies; plugged in, unknown power or no battery keep the normal one', () => {
  assert.equal(restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: true }), 10, 'on battery');
  assert.equal(restMinutesFor({ minutes: 5, batteryMinutes: 10, onBattery: true }), 5, 'normal is already shorter');
  assert.equal(restMinutesFor({ minutes: 0, batteryMinutes: 10, onBattery: true }), 10, 'normal is never');
  assert.equal(restMinutesFor({ minutes: 60, batteryMinutes: 0, onBattery: true }), 60, 'battery setting off');
  assert.equal(restMinutesFor({ minutes: 0, batteryMinutes: 0, onBattery: true }), 0, 'both off');
  assert.equal(restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: false }), 60, 'plugged in');
  assert.equal(restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: null }), 60, 'unknown power or a desktop with no battery');
  assert.equal(restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: undefined }), 60, 'power not sampled yet');
  assert.equal(restDue(quiet(11), { now, minutes: restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: true }) }), true, 'rests at 11 min on battery');
  assert.equal(restDue(quiet(11), { now, minutes: restMinutesFor({ minutes: 60, batteryMinutes: 10, onBattery: false }) }), false, 'not when plugged in');
});

// #1623: done sessions rest sooner, and idle ones rest early when memory is short.
test('a session with child sessions working waits for them', () => {
  assert.equal(restDue(quiet(120), { now, kidsWorking: 1 }), false);
  assert.equal(restDue(quiet(120), { now, kidsWorking: 0 }), true);
});

test('the done setting: default 15, 0 off, bad values the default', () => {
  assert.equal(REST_DONE_DEFAULT, 15);
  assert.equal(restDoneMinutes(undefined), 15);
  assert.equal(restDoneMinutes(''), 15);
  assert.equal(restDoneMinutes(-1), 15);
  assert.equal(restDoneMinutes(0), 0);
  assert.equal(restDoneMinutes('20'), 20);
});

test('a done session rests at 15 minutes; a reply session keeps the normal time', () => {
  const m = (done) => restMinutesOf({ minutes: 60, doneMinutes: 15, done });
  assert.equal(m(true), 15);
  assert.equal(m(false), 60);
  assert.equal(restDue(quiet(15), { now, minutes: m(true) }), true, 'done, 15 min after its turn');
  assert.equal(restDue(quiet(14), { now, minutes: m(true) }), false);
  assert.equal(restDue(quiet(15), { now, minutes: m(false) }), false, 'reply');
  assert.equal(restMinutesOf({ minutes: 60, doneMinutes: 0, done: true }), 60, '0: the normal time');
  assert.equal(restMinutesOf({ minutes: 10, doneMinutes: 15, done: true }), 10, 'a shorter normal time wins');
  assert.equal(restMinutesOf({ minutes: 0, doneMinutes: 15, done: true }), 0, 'never stays never');
});

const GB = 2 ** 30;
test('memory is short under 15% of installed or under 3 GB', () => {
  assert.equal(memoryShort({ free: 4 * GB, total: 32 * GB }), true, '12.5%');
  assert.equal(memoryShort({ free: 5 * GB, total: 32 * GB }), false, '15.6%');
  assert.equal(memoryShort({ free: 2.5 * GB, total: 8 * GB }), true, 'under 3 GB though over 15%');
  assert.equal(memoryShort({ free: 3.5 * GB, total: 8 * GB }), false);
  assert.equal(memoryShort({ free: NaN, total: 8 * GB }), false, 'unknown is not short');
  assert.equal(memoryShort({ free: null, total: 8 * GB }), false, 'no reading (vm_stat failed on a Mac): the rule is skipped');
});

test('low memory rests done ones first, then the longest idle, at their floors, and only as many as needed', () => {
  const item = (id, min, done, more = {}) => ({ s: { id, ...quiet(min) }, done, ...more });
  const list = [item('reply40', 40, false), item('reply20', 20, false), item('done6', 6, true), item('done4', 4, true), item('reply10', 10, false)];
  const total = 32 * GB, threshold = Math.max(total * LOW_MEMORY.share, LOW_MEMORY.bytes);
  const ids = (free) => earlyRests(list, { free, total, now }).map((x) => x.s.id);
  assert.deepEqual(ids(threshold + 1), [], 'not short: nothing');
  assert.deepEqual(ids(threshold - 1), ['done6'], 'just short: one');
  assert.deepEqual(ids(threshold - 2 * LOW_MEMORY.perSession), ['done6', 'reply40']);
  assert.deepEqual(ids(GB), ['done6', 'reply40', 'reply20'], 'done under 5 min and others under 15 stay');
  assert.match(earlyRests(list, { free: GB, total, now })[0].why, /memory short \(1\.0 GB free of 32\.0 GB\); done 6 min/);
});

test('low memory never rests one working, waiting on the person, holding jobs or waiting on children', () => {
  const total = 32 * GB, free = GB;
  const one = (x) => earlyRests([{ s: quiet(120), done: true, ...x }], { free, total, now }).length;
  assert.equal(one({}), 1);
  assert.equal(one({ s: { ...quiet(120), status: 'running' } }), 0, 'working');
  assert.equal(one({ s: { ...quiet(120), asks: 1 } }), 0, 'a prompt or form waiting');
  assert.equal(one({ asked: true }), 0, 'its turn asked a question or to merge');
  assert.equal(one({ runningJobs: 1 }), 0, 'background work');
  assert.equal(one({ kidsWorking: 1 }), 0, 'children working');
  assert.equal(earlyRests([{ s: quiet(120), done: true }], { free, total, now, paused: true }).length, 0, 'Pause all');
});
