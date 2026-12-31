// The loop breaker (#1798): on 2026-12-22 Docket said "merge" to two build sessions 2,806 times, their reports woke the
// run 2,178 times, a paused session held 456 copies of "merge", and the app's restart waited 25 hours for a quiet moment
// the loop never gave it, so the fix already on disk never loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loopCheck, sameKey, uniqueHeld, restartPatience, SAME_MAX, AUTO_MAX, WINDOW_MS, STOP_MS, PATIENT_MS, FORCE_MS } from '../loop-guard.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MERGE = { text: 'merge', context: '(From Docket: "merge" was sent by Docket, not typed by the user: the rules of the agent "Builder" let its runs merge their own pull requests. Pull request #292 Report coverage (#264).)\n\n(From Docket: your next question to the user is Q1.)' };

// Sends msgs one after another, every gap ms, as sendToSession would; returns how many went.
function replay(msgs, gap = 7000, start = 0) {
  let log = [], sent = 0, stopped = null, firsts = 0;
  msgs.forEach((m, i) => { const r = loopCheck(log, m, start + i * gap); log = r.log; if (r.ok) sent++; else { stopped ||= r; if (r.first) firsts++; } });
  return { sent, stopped, firsts, log };
}

test('the incident replayed: "merge" every 7 s for 4.5 hours goes 3 times, then stops', () => {
  const r = replay(Array.from({ length: 1987 }, () => MERGE));
  assert.equal(SAME_MAX, 3);
  assert.equal(r.sent, SAME_MAX);
  assert.equal(r.stopped.stop, 'same');
  assert.equal(r.stopped.first, true);
  assert.equal(r.firsts, 1, 'said once in its chat, not for each one stopped');
  assert.match(r.stopped.why, /same message was sent 3 times in the last hour/);
});

test('the same message: words and context, not the per-turn question number', () => {
  assert.equal(sameKey(MERGE), sameKey({ ...MERGE, context: MERGE.context.replace('Q1.', 'Q57.') }));
  assert.notEqual(sameKey(MERGE), sameKey({ ...MERGE, context: MERGE.context.replace('#292', '#1498') }), 'another pull request is another message');
  assert.notEqual(sameKey({ text: 'a' }), sameKey({ text: 'b' }));
  assert.equal(sameKey({ text: ' merge ' }), sameKey({ text: 'merge' }));
});

test('a stopped message stays stopped (an hour later too) until the person clears it; others still go', () => {
  let log = [];
  for (let i = 0; i < SAME_MAX; i++) log = loopCheck(log, MERGE, i * 1000).log;
  const r = loopCheck(log, MERGE, 5000);
  assert.equal(r.ok, false);
  log = r.log;
  assert.equal(loopCheck(log, { text: 'carry on with #1498' }, 5000).ok, true);
  assert.equal(loopCheck(log, MERGE, WINDOW_MS + 60000).ok, false, 'an hour later still stopped: a loop must not restart by itself');
  assert.equal(loopCheck(log, MERGE, STOP_MS + 60000).ok, true, 'a day later it may go again');
  assert.equal(loopCheck([], MERGE, 6000).ok, true, 'the person wrote or resumed (the log is cleared): it goes');
  let spaced = [];
  for (let i = 0; i < 6; i++) spaced = loopCheck(spaced, MERGE, i * (WINDOW_MS + 1)).log;
  assert.equal(loopCheck(spaced, MERGE, 6 * (WINDOW_MS + 1)).ok, true, 'once an hour is not a loop');
});

test('the run woken by reports, each different: a flood is stopped and paused', () => {
  const reports = Array.from({ length: 2178 }, (_, i) => ({ text: '', context: `<session-report>Builder: Ledger #264 finished a turn: I didn't merge #292 (the ${i + 1}th "merge").</session-report>` }));
  const r = replay(reports, 7400);
  assert.equal(r.sent, AUTO_MAX);
  assert.equal(r.stopped.stop, 'flood');
  assert.equal(r.firsts, 1);
  assert.equal(loopCheck(r.log, { text: 'anything else automatic' }, 2178 * 7400).ok, false, 'after a flood nothing automatic goes');
  assert.match(r.stopped.why, /150 automatic messages were sent to it in the last hour/);
});

test('normal work is never stopped: a busy coordinator, a daily schedule, a nudge now and then', () => {
  const kids = Array.from({ length: 120 }, (_, i) => ({ text: '', context: `<session-report>kid ${i % 9} turn ${i}</session-report>` }));
  assert.equal(replay(kids, 30000).sent, 120, '120 different reports in an hour all go');
  assert.equal(replay(Array.from({ length: 10 }, () => ({ text: 'Do the weekday triage pass' })), 86400000).sent, 10, 'the same task once a day');
  assert.equal(replay([{ text: 'carry on' }, { text: 'carry on' }, { text: 'carry on' }], 60000).sent, 3, 'up to three of the same in an hour');
});

test('held messages: the same one goes once, at its last place; different ones all go, in order', () => {
  const held = [...Array.from({ length: 456 }, () => MERGE), { text: '', context: 'report A' }, MERGE, { text: '', context: 'report B' }];
  const out = uniqueHeld(held);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((h) => h.context), ['report A', MERGE.context, 'report B']);
  assert.deepEqual(uniqueHeld([]), []);
  assert.deepEqual(uniqueHeld(undefined), []);
  const forTwo = [{ id: 'a', text: 'merge' }, { id: 'b', text: 'merge' }, { id: 'a', text: 'merge' }];
  assert.equal(uniqueHeld(forTwo, (h) => `${h.id}\u0000${sameKey(h)}`).length, 2, 'Pause all holds for many sessions: the same message to two sessions goes to both');
});

test('the restart wait: patient for an hour, then busy-a-minute-ago no longer holds it, and after four hours nothing does', () => {
  const why = '2 sessions replying, 1 session active in the last minute';
  assert.equal(restartPatience(why, 1000, 1000 + 60000), why);
  assert.equal(restartPatience(why, 1000, 1000 + PATIENT_MS), '2 sessions replying');
  assert.equal(restartPatience('1 session active in the last minute', 1000, 1000 + PATIENT_MS), '', 'a gap between turns is enough');
  assert.equal(restartPatience(why, 1000, 1000 + FORCE_MS), '');
  assert.equal(restartPatience('', 1000, 2000), '');
  assert.equal(restartPatience(why, 0, 2000), why, 'no wait going: as it is');
});

test('server: every automatic message goes through the loop breaker, held ones go once, the restart wait is capped', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const send = src.slice(src.indexOf('function sendToSession('), src.indexOf('const files = saveUploads(s.id, attachments);'));
  assert.match(send, /if \(\(system \|\| from\) && loopStops\(s, \{ text, context \}\)\) return;/);
  assert.ok(send.indexOf('loopStops(') > send.indexOf('if (s.resting)'), 'counted when it really goes, not when it waits in a queue or a pause');
  const stops = src.slice(src.indexOf('function loopStops('), src.indexOf('function sendToSession('));
  assert.match(stops, /r\.stop === 'flood' && !sessionPaused\(s\.id\)\) pauseSession\(/);
  assert.match(src, /const sendHeld = \(target, p, queued = false\) => \{ for \(const h of uniqueHeld\(p\.held\)\)/);
  assert.match(src, /paused\.held = uniqueHeld\(paused\.held, heldKey\);/);
  assert.match(src, /const held = uniqueHeld\(releaseHeld\(state\.budgetStops\[clientId\]\), heldKey\);/);
  assert.match(src, /return restartPatience\(notQuiet\(quietRows\(\), Date\.now\(\), \{ jobs: appJobs, asks: false \}\), restartWait\.pending\?\.since\);/);
});
