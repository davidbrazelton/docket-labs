// Autopilot's rules (#1469, autopilot.mjs): its settings made safe, what each rule picks, the reasons and the log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, ALWAYS_YOURS, deskSettings, ruleOn, applyChange, toArchive, toStart, toNudge, nudgeText, startReason, archiveReason, byDay, todayCounts, HOURS_DEFAULT, START_GRACE_MS } from '../autopilot.mjs';

test('a desk starts with everything off, and bad values read as the defaults', () => {
  assert.deepEqual(deskSettings(undefined), { on: false, rules: { start: false, archive: false, nudge: false }, hours: HOURS_DEFAULT });
  assert.deepEqual(deskSettings({ on: 'yes', rules: { start: 1, archive: true, other: true }, hours: -2 }), { on: false, rules: { start: false, archive: true, nudge: false }, hours: 1 });
  assert.deepEqual(RULES.map((r) => r.id), ['start', 'archive', 'nudge']);
  assert.deepEqual(ALWAYS_YOURS, ['Merging', 'Money', 'Secrets', 'Sign-ins', 'Deleting', 'Sending outside']);
});

test('a rule acts only with the main switch and its own on', () => {
  assert.equal(ruleOn({ on: true, rules: { archive: true } }, 'archive'), true);
  assert.equal(ruleOn({ on: false, rules: { archive: true } }, 'archive'), false);
  assert.equal(ruleOn({ on: true, rules: { archive: false } }, 'archive'), false);
});

test('changes from the page: the main switch, a rule, the hours; nonsense is refused', () => {
  let s = applyChange(undefined, { on: true });
  s = applyChange(s, { rule: 'start', ruleOn: true });
  s = applyChange(s, { hours: 2.5 });
  assert.deepEqual(s, { on: true, rules: { start: true, archive: false, nudge: false }, hours: 2.5 });
  assert.throws(() => applyChange(s, { rule: 'merge', ruleOn: true }), /Unknown rule/);
  for (const hours of [0, -1, 'x', 500]) assert.throws(() => applyChange(s, { hours }), /hours/);
});

test('archive: done for the hours, and nothing pinned, busy or archived', () => {
  const now = 10 * 3600000, h = 3600000;
  const rows = [
    { id: 'a', done: true, doneAt: now - 2 * h },
    { id: 'b', done: true, doneAt: now - 0.5 * h }, // not long enough
    { id: 'c', done: true, doneAt: now - 2 * h, pinned: true },
    { id: 'd', done: true, doneAt: now - 2 * h, busy: true },
    { id: 'e', done: true, doneAt: now - 2 * h, archived: true },
    { id: 'f', done: false, doneAt: now - 2 * h },
    { id: 'g', done: true },
    { id: 'h', done: true, doneAt: now - 2 * h, unread: true }, // a scheduled run not opened since it finished (#1802)
  ];
  assert.deepEqual(toArchive(rows, 1, now), ['a']);
  assert.deepEqual(toArchive(rows, 0.25, now), ['a', 'b']);
});

test('start: an open card once it has shown for the grace period', () => {
  const now = 100000, seen = { p1: now - START_GRACE_MS, p2: now - 1000, p3: now - START_GRACE_MS };
  assert.deepEqual(toStart([{ id: 'p1', state: 'open' }, { id: 'p2', state: 'open' }, { id: 'p3', state: 'dismissed' }, { id: 'p4', state: 'open' }], seen, now), ['p1']);
  assert.deepEqual(toStart([{ id: 'p2', state: 'open' }], seen, now, 0), ['p2']);
});

test("nudge: a task's session that went quiet or stopped running, once each; closed ones are the coordinator's", () => {
  const o = (kind, why = '', key = kind) => ({ task: { id: 'T1', title: 'Build it' }, kind, why, key });
  const orphans = [o('idle'), o('stopped', 'it is not running', 'stop'), o('stopped', 'it was closed', 'closed'), o('waiting')];
  assert.deepEqual(toNudge(orphans).map((x) => x.key), ['idle', 'stop']);
  assert.deepEqual(toNudge(orphans, ['idle']).map((x) => x.key), ['stop']);
  const text = nudgeText({ title: 'Ship v2' }, { id: 'T1', title: 'Build it' }, 'idle');
  assert.match(text, /task T1 "Build it" of plan "Ship v2"/);
  assert.match(text, /went quiet/);
  assert.match(text, /set it done/);
});

test("reasons come from the person's own choices", () => {
  const c = (state, by) => ({ state, ...(by ? { by } : {}) });
  assert.equal(startReason([c('started'), c('dismissed')]), 'Starts a suggested session as if you pressed Start.');
  const cards = [...Array(25)].map((_, i) => c(i === 24 ? 'dismissed' : 'started')).concat([c('started', 'autopilot'), c('open')]);
  assert.equal(startReason(cards), 'You started 20 of the last 21.');
  assert.equal(archiveReason(1), 'Nothing left for you, after 1 hour. A scheduled run waits until you have opened it.');
  assert.equal(archiveReason(3), 'Nothing left for you, after 3 hours. A scheduled run waits until you have opened it.');
});

test('the log by day, newest first, and today by rule', () => {
  const day = (t) => (t < 100 ? 'd1' : 'd2');
  const lines = [{ at: 10, rule: 'archive' }, { at: 150, rule: 'start' }, { at: 120, rule: 'archive' }, { at: 50, rule: 'run' }];
  assert.deepEqual(byDay(lines, day).map((d) => [d.day, d.lines.map((l) => l.at)]), [['d2', [150, 120]], ['d1', [50, 10]]]);
  assert.deepEqual(todayCounts(lines, 200, day), { start: 1, archive: 1, nudge: 0 });
});
