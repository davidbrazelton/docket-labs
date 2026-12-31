// Keeping plans moving (#889): the plan's state for the user, the orphaned-task check, and when Docket nudges a
// stalled coordinator. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planMotion, planStall, orphanTasks, movable, pushFor, pushText, pushed, PUSH_ORDER, PUSH_DAY_MAX, nudgeFor, nudgeText, freedLine, planSig, PARALLEL_PUSH, HOLD_OFF, ORPHAN_IDLE_MS, NUDGE_GRACE_MS, NUDGE_AGAIN_MS, QUESTION_STALE_MS } from '../plan-motion.mjs';
import { createPlanStore } from '../plans.mjs';
import { wakeDecision } from '../reports.mjs';

const task = (id, o = {}) => ({ id, title: `Task ${id}`, state: 'open', holder: '', holderTitle: '', after: [], forUser: false, waitsOn: '', ...o });
const plan = (tasks) => ({ id: 'p-abcd12', title: 'Ship it', tasks });
// look: session id -> standing; anything not listed has stopped
const looker = (m) => (id) => m[id] || null;
const idle = { st: 'done', idleMs: NUDGE_GRACE_MS + 1 };

test('a plan with a session working is moving; one whose coordinator works is too', () => {
  const p = plan([task('T1', { state: 'claimed', holder: 'w1' }), task('T2', { after: ['T1'] })]);
  assert.equal(planMotion({ plan: p, look: looker({ w1: { st: 'working', idleMs: 0 } }), coord: idle }).state, 'moving');
  const q = plan([task('T1', { after: ['T0'] }), task('T0', { state: 'waiting_outside', waitsOn: 'the vendor' })]);
  assert.equal(planMotion({ plan: q, look: looker({}), coord: { st: 'working' } }).state, 'moving');
});

test('your steps due, a task waiting on your answer, or the coordinator asking: waiting on you', () => {
  const mine = plan([task('T1', { forUser: true }), task('T2', { after: ['T1'] })]);
  const m = planMotion({ plan: mine, look: looker({}), coord: idle });
  assert.equal(m.state, 'waiting'); assert.match(m.why, /your step T1 is due/i);
  const asked = plan([task('T1', { state: 'claimed', holder: 'w1' })]);
  assert.equal(planMotion({ plan: asked, look: looker({ w1: { st: 'waiting', idleMs: 0 } }), coord: idle }).state, 'waiting');
  assert.equal(planMotion({ plan: plan([task('T1', { state: 'waiting_on_user', holder: 'w1' })]), look: looker({ w1: idle }), coord: idle }).state, 'waiting');
  const c = planMotion({ plan: plan([task('T1')]), look: looker({}), coord: { st: 'waiting' } });
  assert.equal(c.state, 'waiting'); assert.match(c.why, /coordinator asked you/);
});

test('stalled: nothing running and nothing asked of the user, with the reason in a line', () => {
  const free = planMotion({ plan: plan([task('T1'), task('T2')]), look: looker({}), coord: idle });
  assert.equal(free.state, 'stalled'); assert.match(free.why, /T1, T2 are free to start but no session works on them/);
  const left = planMotion({ plan: plan([task('T1', { state: 'claimed', holder: 'w1' })]), look: looker({ w1: { st: 'done', idleMs: 5000 } }), coord: idle });
  assert.equal(left.state, 'stalled'); assert.match(left.why, /T1's session finished its turn without marking it done/);
  const gone = planMotion({ plan: plan([task('T1', { state: 'claimed', holder: 'w1' })]), look: looker({}), coord: idle });
  assert.match(gone.why, /T1's session stopped without marking it done/);
  const out = planMotion({ plan: plan([task('T1', { state: 'waiting_outside', waitsOn: 'Quo' })]), look: looker({}), coord: idle });
  assert.equal(out.state, 'stalled'); assert.match(out.why, /Everything left waits outside Docket: T1 on Quo/);
  const closed = planMotion({ plan: plan([task('T1')]), look: looker({}), coord: { st: 'stopped', why: 'was closed' } });
  assert.match(closed.why, /its coordinator was closed/);
});

test('a paused plan shows paused, not stalled; a finished plan has no state', () => {
  const p = plan([task('T1'), task('T2')]);
  assert.equal(planMotion({ plan: p, look: looker({}), coord: idle, paused: 'plan' }).state, 'paused');
  assert.match(planMotion({ plan: p, look: looker({}), coord: idle, paused: 'docket' }).why, /Pause all/);
  assert.equal(planMotion({ plan: plan([task('T1', { state: 'done' }), task('T2', { state: 'dropped' })]), look: looker({}), coord: idle }), null);
});

test('orphaned tasks: a stopped holder, one idle past the limit, and one waiting on the user (told as that)', () => {
  const p = plan([task('T1', { state: 'claimed', holder: 'gone' }), task('T2', { state: 'sent_back', holder: 'slow' }), task('T3', { state: 'claimed', holder: 'asks' }),
    task('T4', { state: 'claimed', holder: 'busy' }), task('T5', { state: 'claimed', holder: 'fresh' }), task('T6', { state: 'waiting_on_user', holder: 'gone' })]);
  const look = looker({ slow: { st: 'done', idleMs: ORPHAN_IDLE_MS }, asks: { st: 'waiting', idleMs: 0 }, busy: { st: 'working', idleMs: 0 }, fresh: { st: 'done', idleMs: 60000 } });
  assert.deepEqual(orphanTasks(p, look).map((o) => [o.task.id, o.kind]), [['T1', 'stopped'], ['T2', 'idle'], ['T3', 'waiting']]);
});

test('the end-of-turn nudge: free tasks with no session, once the turn has been over a while, and not again at once for the same state', () => {
  const p = plan([task('T1'), task('T2'), task('T3', { forUser: true })]);
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: { st: 'done', idleMs: 1000 } }).send, false, 'sessions it just started may not have claimed yet');
  const n = nudgeFor({ plan: p, look: looker({}), coord: idle });
  assert.equal(n.send, true); assert.deepEqual(n.free.map((t) => t.id), ['T1', 'T2'], "the user's step is not a session's");
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: idle, last: n.last }).send, false, 'same state: no second nudge yet');
  p.tasks[0].state = 'claimed'; p.tasks[0].holder = 'w1'; p.tasks[0].state = 'open'; p.tasks[0].holder = ''; // back where it was
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: idle, last: n.last }).send, false);
  p.tasks.push(task('T4'));
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: idle, last: n.last }).send, true, 'the plan changed: nudged again');
});

test('no nudge while paused, while the coordinator works or asked the user, or once the plan is done', () => {
  const p = plan([task('T1')]);
  for (const paused of ['plan', 'docket']) assert.equal(nudgeFor({ plan: p, look: looker({}), coord: idle, paused }).send, false);
  for (const st of ['working', 'waiting', 'stopped']) assert.equal(nudgeFor({ plan: p, look: looker({}), coord: { st, idleMs: Infinity } }).send, false);
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: null }).send, false);
  assert.equal(nudgeFor({ plan: plan([task('T1', { state: 'done' })]), look: looker({}), coord: idle }).send, false);
  assert.equal(nudgeFor({ plan: plan([task('T1', { forUser: true })]), look: looker({}), coord: idle }).send, false, "only the user's step is free");
});

test('an orphaned task is told once, and again only if it is left again after being settled', () => {
  const p = plan([task('T1', { state: 'claimed', holder: 'w1' })]);
  const gone = looker({}), back = looker({ w1: { st: 'working', idleMs: 0 } });
  const a = nudgeFor({ plan: p, look: gone, coord: idle });
  assert.equal(a.send, true); assert.equal(a.orphans[0].kind, 'stopped');
  assert.equal(nudgeFor({ plan: p, look: gone, coord: idle, last: a.last }).send, false);
  const b = nudgeFor({ plan: p, look: back, coord: idle, last: a.last });
  assert.equal(b.send, false); assert.deepEqual(b.last.told, [], 'settled: forgotten');
  assert.equal(nudgeFor({ plan: p, look: gone, coord: idle, last: b.last }).send, true);
  const w = nudgeFor({ plan: p, look: looker({ w1: { st: 'waiting', idleMs: 0 } }), coord: idle });
  assert.equal(w.orphans[0].kind, 'waiting');
  assert.equal(nudgeFor({ plan: p, look: looker({ w1: { st: 'waiting', idleMs: 0 } }), coord: idle, last: w.last }).send, false, 'waiting on the user: told once');
});

test('the nudge and the "now free" wake-up both push work side by side, and say pausing is the user\'s', () => {
  const p = plan([task('T1'), task('T2', { state: 'claimed', holder: 'w1', holderTitle: 'Build T2' }), task('T3', { state: 'claimed', holder: 'w3' })]);
  const n = nudgeFor({ plan: p, look: looker({ w3: { st: 'waiting', idleMs: 0 } }), coord: idle });
  const text = nudgeText(p, n);
  assert.match(text, /Free to start now, with no session started for it: T1 Task T1\. Docket starts a task that has a brief by itself: give it a brief/);
  assert.match(text, /T2 Task T2: its session "Build T2" \(w1\) stopped without marking it done \(Docket does not know it\)\. Check it/);
  assert.match(text, /T3 Task T3: its session w3 is waiting on the user in its own chat/);
  assert.ok(text.includes(PARALLEL_PUSH) && text.includes(HOLD_OFF));
  const line = freedLine({ title: 'Ship it', planId: 'p-abcd12', tasks: [{ id: 'T4', title: 'Docs' }] }, " (the user's step)");
  assert.match(line, /T4 Docs is now free to start but has no brief, so Docket could not start it: give it a brief/);
  assert.ok(line.includes(PARALLEL_PUSH) && line.includes('Pause plan'));
});

test('the state signature changes with a task\'s state, holder or what it waits on', () => {
  const p = plan([task('T1'), task('T2', { after: ['T1'] })]), s = planSig(p);
  p.tasks[1].after = [];
  assert.notEqual(planSig(p), s);
});

test('plan wake-ups are not held by the wake cap; session reports still are', () => {
  assert.equal(wakeDecision({ autoWakes: 8, limit: 8, reports: [{ childId: 'c' }] }).wake, false);
  assert.equal(wakeDecision({ autoWakes: 8, limit: 8, reports: [{ childId: 'c' }, { kind: 'nudge' }] }).wake, true);
  assert.equal(wakeDecision({ autoWakes: 9, limit: 8, reports: [{ kind: 'plan' }] }).wake, true);
});

test('the coordinator loosens an "after" with plan_update_task; a loop or a stranger is refused', () => {
  const s = createPlanStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'plans-')) });
  const p = s.create({ title: 'P', coordinator: 'c1', tasks: [{ kind: 'build', title: 'A' }, { kind: 'build', title: 'B', after: [1] }, { kind: 'test', title: 'C', after: [2] }] });
  const r = s.update(p.id, 'T2', { after: [] }, 'c1');
  assert.deepEqual(r.nowReady.map((t) => t.id), ['T2']);
  assert.deepEqual(s.read(p.id).tasks[1].after, []);
  assert.throws(() => s.update(p.id, 'T2', { after: ['T3'] }, 'c1'), /loop/);
  assert.throws(() => s.update(p.id, 'T2', { after: ['T9'] }, 'c1'), /no such task/);
  s.claim(p.id, 'T1', 'w1');
  assert.throws(() => s.update(p.id, 'T1', { after: [] }, 'w1'), /Only the plan's coordinator/);
});

test('a coordinator that lets a nudge pass is nudged again after a growing wait, then the plan shows stalled with a reason (#1431)', () => {
  const p = plan([task('T1'), task('T2', { after: ['T1'] })]), look = looker({});
  const t0 = new Date(2026, 11, 8, 10, 5).getTime();
  const at = (ms, last) => nudgeFor({ plan: p, look, coord: idle, last, now: t0 + ms });
  let n = at(0, null);
  assert.equal(n.send, true); assert.equal(n.again, 0); assert.equal(n.last.n, 1);
  assert.equal(at(NUDGE_AGAIN_MS[0] - 1, n.last).send, false, 'too soon');
  n = at(NUDGE_AGAIN_MS[0], n.last);
  assert.equal(n.send, true, 'ignored: nudged again'); assert.equal(n.again, 2); assert.deepEqual(n.free.map((t) => t.id), ['T1']);
  assert.match(nudgeText(p, n), /This is nudge 2 of 3/);
  const t2 = NUDGE_AGAIN_MS[0];
  assert.equal(at(t2 + NUDGE_AGAIN_MS[1] - 1, n.last).send, false, 'the wait grows');
  n = at(t2 + NUDGE_AGAIN_MS[1], n.last);
  assert.equal(n.again, 3);
  const t3 = t2 + NUDGE_AGAIN_MS[1];
  assert.equal(planMotion({ plan: p, look, coord: idle, memo: n.last, now: t0 + t3 }).stall, undefined, 'not stalled while nudges are left');
  n = at(t3 + NUDGE_AGAIN_MS[2], n.last);
  assert.equal(n.send, false, 'the limit: no more nudges'); assert.equal(n.last.gaveUp, true);
  assert.equal(at(t3 + NUDGE_AGAIN_MS[2] * 10, n.last).send, false);
  const m = planMotion({ plan: p, look, coord: idle, memo: n.last, now: t0 + t3 + NUDGE_AGAIN_MS[2] });
  assert.equal(m.state, 'stalled'); assert.equal(m.stall.kind, 'nudges'); assert.equal(m.stall.since, t0);
  assert.match(m.why, /^T1 free to start since \S*10\D05.*, and its coordinator did not act on 3 nudges: look in its chat\.$/);
  // the plan moves: the stall clears and the count starts over
  p.tasks[0].state = 'claimed'; p.tasks[0].holder = 'w1';
  const busy = looker({ w1: { st: 'working', idleMs: 0 } });
  const moved = nudgeFor({ plan: p, look: busy, coord: idle, last: n.last, now: t0 + 3600000 });
  assert.equal(moved.last.gaveUp, false); assert.equal(moved.last.n, 0);
  assert.equal(planStall({ plan: p, look: busy, coord: idle, memo: n.last }), null, 'a changed plan is not the stalled one');
});

test('a task whose session stopped is told again with the same backoff when the coordinator lets it sit', () => {
  const p = plan([task('T1', { state: 'claimed', holder: 'w1' })]), look = looker({});
  const a = nudgeFor({ plan: p, look, coord: idle, now: 0 });
  assert.equal(a.send, true);
  const b = nudgeFor({ plan: p, look, coord: idle, last: a.last, now: NUDGE_AGAIN_MS[0] });
  assert.equal(b.send, true); assert.equal(b.again, 2); assert.equal(b.orphans[0].task.id, 'T1');
});

test('a nudge memo kept before #1431 starts its clock, so an old ignored nudge is repeated later', () => {
  const p = plan([task('T1')]), last = { sig: planSig(p), told: [] };
  const a = nudgeFor({ plan: p, look: looker({}), coord: idle, last, now: 1000 });
  assert.equal(a.send, false); assert.equal(a.last.n, 1); assert.equal(a.last.at, 1000);
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: idle, last: a.last, now: 1000 + NUDGE_AGAIN_MS[0] }).send, true);
});

test('an open question older than the threshold shows the plan stalled on it, not silently waiting (#1431)', () => {
  const p = plan([task('T1'), task('T2', { forUser: true })]), now = new Date(2026, 11, 8, 12, 0).getTime();
  const asked = new Date(2026, 11, 8, 10, 5).getTime();
  const coord = (at) => ({ st: 'done', idleMs: Infinity, asked: true, openQ: [{ q: 14, at: now - 60000 }, { q: 12, at }] });
  const fresh = planMotion({ plan: p, look: looker({}), coord: coord(now - QUESTION_STALE_MS + 60000), now });
  assert.equal(fresh.state, 'waiting', 'a recent question is waiting on you');
  const old = planMotion({ plan: p, look: looker({}), coord: coord(asked), now });
  assert.equal(old.state, 'stalled'); assert.equal(old.stall.kind, 'question'); assert.equal(old.stall.since, asked);
  assert.match(old.why, /^Waiting on Q12 since \S*10\D05.*: answer it in its coordinator's chat, or tell the coordinator it no longer matters\. Also your step T2 is due\.$/);
  assert.doesNotMatch(old.why, /coordinator asked you something/, 'the question is named once');
  assert.equal(nudgeFor({ plan: p, look: looker({}), coord: coord(asked), now }).send, false, 'still no nudge over an open question');
  assert.equal(planStall({ plan: p, look: looker({}), coord: { ...coord(asked), st: 'working' }, now }), null, 'a working coordinator is not stalled');
  const yesterday = planStall({ plan: p, look: looker({}), coord: coord(asked - 86400000), now });
  assert.match(yesterday.why, /since \D+\d+\D+10\D05/, 'an older one names the day');
});

// ---------- the keep-moving push (#1894) ----------
const NOW = Date.parse('2026-12-31T16:25:00Z'), MIN = 60000;
// The plan as it stood on 2026-12-31 before the user typed "keep moving": a release (T110) its session waits on, tasks
// parked as "waiting outside" on that release, one waiting on the user, and a task behind the release.
const quiet = (o = {}) => ({ ...plan([
  task('T93', { state: 'done', holder: 'w93', claimedAt: '2026-12-31 14:04' }),
  task('T30', { state: 'claimed', holder: 'w30', claimedAt: '2026-12-31 16:08' }),
  task('T90', { state: 'waiting_outside', holder: 'w90', waitsOn: 'the follow-up release (T110) to go live' }),
  task('T105', { state: 'waiting_on_user', holder: 'w105' }),
  task('T110', { state: 'claimed', holder: 'w110', claimedAt: '2026-12-31 16:16' }),
  task('T96', { after: ['T30', 'T110', 'T93'] }),
  task('T8', { state: 'waiting_on_user', forUser: true, q: 24 }),
]), coordinator: 'co', ...o });
const rest = { st: 'done', idleMs: 7 * MIN };
const all = (o = {}) => looker({ w93: rest, w30: rest, w90: rest, w105: { st: 'waiting', idleMs: 9 * MIN }, w110: rest, ...o });

test('a quiet plan is pushed with every open task and what holds it, also over an open question', () => {
  const p = quiet(), look = all(), coord = { ...rest, asked: true, openQ: [{ q: 24, at: NOW }] };
  assert.equal(nudgeFor({ plan: p, look, coord, now: NOW }).send, false); // the nudge alone stays silent here
  assert.equal(pushFor({ plan: p, look, coord, now: NOW }).send, true);
  const t = pushText(p, look);
  for (const id of ['T30', 'T90', 'T105', 'T110', 'T96', 'T8']) assert.match(t, new RegExp(`^  ${id} `, 'm'));
  assert.doesNotMatch(t, /^  T93 /m);
  assert.match(t, /That is T110 of this plan, not outside/);
  assert.match(t, /after T30 \(claimed\), T110 \(claimed\)/);
  assert.match(PUSH_ORDER, /no new permission/);
});

test('no push while paused, over an open form, just after work, or on a plan set aside for a day', () => {
  const p = quiet(), yes = { plan: p, look: all(), coord: rest, now: NOW };
  assert.equal(pushFor(yes).send, true);
  for (const o of [{ paused: 'plan' }, { paused: 'docket' }, { coord: { ...rest, form: true } }, { coord: { st: 'working', idleMs: 0 } }, { coord: { st: 'stopped', idleMs: Infinity } },
    { coord: { st: 'done', idleMs: MIN } }, { look: all({ w30: { st: 'done', idleMs: MIN } }) }, { nudged: NOW - 5 * MIN }, { now: NOW + 25 * 60 * MIN }]) assert.equal(pushFor({ ...yes, ...o }).send, false, JSON.stringify(o));
});

test('while part of the plan works, the rest is pushed only once the coordinator has sat longer', () => {
  const look = all({ w110: { st: 'working', idleMs: 0 } }), p = quiet();
  assert.equal(pushFor({ plan: p, look, coord: rest, now: NOW }).send, false);
  assert.equal(pushFor({ plan: p, look, coord: { st: 'done', idleMs: 16 * MIN }, now: NOW }).send, true);
  assert.deepEqual(movable(p, look).map((t) => t.id), ['T30']); // T90 waits on T110, which is moving
});

test('nothing the coordinator could move: no push', () => {
  const at = '2026-12-31 16:00', none = (tasks) => assert.equal(pushFor({ plan: plan(tasks), look: all(), coord: rest, now: NOW }).send, false);
  none([task('T0', { state: 'done', claimedAt: at }), task('T1', { forUser: true }), task('T2', { after: ['T1'] })]);
  none([task('T1', { state: 'waiting_outside', waitsOn: 'the vendor', claimedAt: at })]);
  none([task('T1', { state: 'claimed', holder: 'w105', claimedAt: at })]);
});

test('an unchanged plan is pushed three times with growing waits, a changed one again, and never over the day cap', () => {
  const p = quiet(), at = []; let last = null;
  for (let m = 0; m < 300; m++) { const r = pushFor({ plan: p, look: all(), coord: rest, last, now: NOW + m * MIN }); if (r.send) at.push(m); last = r.last; }
  assert.deepEqual(at, [0, 15, 60]);
  p.tasks[1].state = 'sent_back';
  assert.equal(pushFor({ plan: p, look: all(), coord: rest, last, now: NOW + 301 * MIN }).send, true);
  assert.equal(pushFor({ plan: p, look: all(), coord: rest, last: { ...last, day: Array(PUSH_DAY_MAX).fill(NOW) }, now: NOW + 301 * MIN }).send, false);
  assert.equal(pushed(p, last, NOW).n, 1);
});
