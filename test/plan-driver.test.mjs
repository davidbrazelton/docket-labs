// Docket drives the mechanical part of a plan (#1430): the review gate, tasks Docket starts from their briefs, reports
// held for the coordinator's next turn, and when a coordinator is restarted fresh. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPlanStore, readyTasks, parsePlan, formatPlan } from '../plans.mjs';
import { autoStartable, taskTitle, startedTask, taskMessage, reviewLine, quietPlanReport, restartDue, briefAsk, freshMessage, RESTART } from '../plan-driver.mjs';
import { nudgeFor, nudgeText, planMotion, freedLine, NUDGE_GRACE_MS } from '../plan-motion.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plan-driver-'));
const two = [{ kind: 'build', title: 'Build it', brief: 'Build the thing.' }, { kind: 'test', title: 'Check it', brief: 'Check the thing.', after: [1] }];

test("a worker's done waits in review, and only the coordinator's done frees the tasks after it", () => {
  const s = createPlanStore({ dir: tmp() });
  const p = s.create({ title: 'Ship', tasks: two, coordinator: 'c1' });
  s.claim(p.id, 'T1', 'w1', 'Worker');
  const r = s.update(p.id, 'T1', { state: 'done', note: 'Built.' }, 'w1');
  assert.equal(r.reviewing, true);
  assert.equal(r.task.state, 'in_review');
  assert.deepEqual(r.nowReady, []);
  assert.match(fs.readFileSync(r.plan.file, 'utf8'), /^- \[ \] T1 Build it\n(?: {2}- .*\n)* {2}- State: finished, in review since /m);
  assert.equal(parsePlan(formatPlan(s.read(p.id))).tasks[0].state, 'in_review'); // reads back
  const ok = s.update(p.id, 'T1', { state: 'done' }, 'c1');
  assert.equal(ok.reviewing, false);
  assert.equal(ok.task.state, 'done');
  assert.equal(ok.task.holder, 'w1'); // the worker stays who did it
  assert.deepEqual(ok.nowReady.map((t) => t.id), ['T2']);
});

test('the coordinator sends a task in review back, and a plan with no coordinator has no review', () => {
  const s = createPlanStore({ dir: tmp() });
  const p = s.create({ title: 'Ship', tasks: two, coordinator: 'c1' });
  s.claim(p.id, 'T1', 'w1');
  s.update(p.id, 'T1', { state: 'done' }, 'w1');
  assert.equal(s.update(p.id, 'T1', { state: 'sent_back', note: 'No tests.' }, 'c1').task.state, 'sent_back');
  assert.equal(s.update(p.id, 'T1', { state: 'done' }, 'w1').task.state, 'in_review'); // fixed: in review again
  const own = s.create({ title: 'Mine', tasks: two, coordinator: 'c2' });
  s.claim(own.id, 'T1', 'c2');
  assert.equal(s.update(own.id, 'T1', { state: 'done' }, 'c2').task.state, 'done'); // the coordinator's own task
  const none = s.create({ title: 'Loose', tasks: two });
  s.claim(none.id, 'T1', 'w1');
  assert.equal(s.update(none.id, 'T1', { state: 'done' }, 'w1').task.state, 'done');
});

test('Docket starts only free session tasks that have a brief, and tells the session the task is claimed', () => {
  const s = createPlanStore({ dir: tmp() });
  const p = s.create({ title: 'Ship', coordinator: 'c1', tasks: [
    { kind: 'build', title: 'Briefed', brief: 'Do A.' }, { kind: 'build', title: 'No brief' },
    { kind: 'decision', title: 'Pick one', for_user: true, brief: 'Ask.' }, { kind: 'build', title: 'Later', brief: 'Do B.', after: [1] }] });
  assert.deepEqual(autoStartable(p).map((t) => t.id), ['T1']);
  const m = taskMessage(p, p.tasks[0]);
  assert.ok(m.startsWith('Do A.'));
  assert.match(m, new RegExp(`task T1 "Briefed" of plan ${p.id}`));
  assert.match(m, /already claimed the task for it, so do not claim it again/);
  s.claim(p.id, 'T1', 'w1');
  assert.deepEqual(autoStartable(s.read(p.id)), []);
  assert.match(reviewLine(p, [p.tasks[0]]), /T1 Briefed is finished and in review\. Check its result/);
});

test('a task session turn that changed nothing in the plan is held for the coordinator, anything else wakes it', () => {
  const base = { coordinates: true, holdsTask: true, planTouched: false, waiting: false, error: false, lowGear: false };
  assert.equal(quietPlanReport(base), true);
  for (const k of ['planTouched', 'waiting', 'error', 'lowGear']) assert.equal(quietPlanReport({ ...base, [k]: true }), false, k);
  for (const k of ['coordinates', 'holdsTask']) assert.equal(quietPlanReport({ ...base, [k]: false }), false, k);
});

test('a coordinator is restarted when it grew past the cap, or when its cache went cold with a large conversation', () => {
  const now = 10_000_000, at = now - RESTART.quietMs - 1;
  const base = { tokens: RESTART.capTokens, lastReplyAt: at, cacheTtl: 3600, now, idle: true };
  assert.equal(restartDue(base), 'big');
  assert.equal(restartDue({ ...base, tokens: RESTART.capTokens - 1 }), '');
  assert.equal(restartDue({ ...base, lastReplyAt: now - 60000 }), ''); // the user may still answer its last reply
  for (const k of ['asked', 'busy', 'paused']) assert.equal(restartDue({ ...base, [k]: true }), '', k);
  assert.equal(restartDue({ ...base, idle: false }), '');
  assert.equal(restartDue({ ...base, open: false }), '');
  const cold = { ...base, lastReplyAt: now - 3600_000 - 1 };
  assert.equal(restartDue({ ...cold, tokens: RESTART.coldTokens }), 'cold');
  assert.equal(restartDue({ ...cold, tokens: RESTART.coldTokens - 1 }), '');
  // a coordinator Docket restarted grows a third of the cap past its first size before it is restarted again
  assert.equal(restartDue({ ...base, tokens: RESTART.capTokens + 10, base: RESTART.capTokens - 20000 }), '');
  assert.equal(restartDue({ ...base, tokens: RESTART.capTokens + 40000, base: RESTART.capTokens - 20000 }), 'big');
  // a five-minute cache: the quiet wait is at most half its life
  assert.equal(restartDue({ ...base, cacheTtl: 300, lastReplyAt: now - 151_000 }), 'big');
});

test('the brief ask and the fresh coordinator name the plan, and the fresh one reads the plan first', () => {
  const p = { id: 'p-abcd12', title: 'Ship it', tasks: [] };
  assert.match(briefAsk([p], 182_400), /about 182k tokens.*plan "Ship it" \(p-abcd12\).*Reply with only the brief, and call no tools/s);
  const m = freshMessage([p], { oldTitle: 'Coordinate shipping', oldId: 'old-1', brief: 'The user wants weekly updates.' });
  assert.match(m, /You now coordinate plan "Ship it" \(p-abcd12\), taking over from the session "Coordinate shipping" \(id old-1\)/);
  assert.match(m, /mcp__portal__plan_read/);
  assert.match(m, /handoff brief:\n\nThe user wants weekly updates\./);
  assert.match(freshMessage([p], { oldId: 'old-1', lastReply: 'Started T3.', why: 'cold' }), /cache had gone cold[\s\S]*last reply:\n\nStarted T3\./);
});

const task = (id, o = {}) => ({ id, title: `Task ${id}`, state: 'open', holder: '', holderTitle: '', after: [], forUser: false, waitsOn: '', ...o });
const plan = (tasks) => ({ id: 'p-abcd12', title: 'Ship it', tasks });
const idle = { st: 'done', idleMs: NUDGE_GRACE_MS + 1 };

test('a task left in review nudges the coordinator once and shows as the reason the plan stalled', () => {
  const p = plan([task('T1', { state: 'in_review', holder: 'w1' }), task('T2', { after: ['T1'] })]);
  assert.deepEqual(readyTasks(p), []);
  const n = nudgeFor({ plan: p, look: () => ({ st: 'done', idleMs: 0 }), coord: idle });
  assert.equal(n.send, true);
  assert.deepEqual(n.review.map((t) => t.id), ['T1']);
  assert.deepEqual(n.orphans, []); // a session that finished its task is not one that left it
  assert.match(nudgeText(p, n), /Finished and waiting for your review: T1 Task T1/);
  assert.equal(nudgeFor({ plan: p, look: () => ({ st: 'done', idleMs: 0 }), coord: idle, last: n.last }).send, false);
  const m = planMotion({ plan: p, look: () => ({ st: 'done', idleMs: 0 }), coord: idle });
  assert.equal(m.state, 'stalled'); assert.match(m.why, /T1 is finished and waits for the coordinator's review/);
});

test("a freed user's step still asks the coordinator to gather the user's steps", () => {
  const line = freedLine({ title: 'Ship it', planId: 'p-abcd12', tasks: [{ id: 'T4', title: "Merge (the user's step)" }] }, " (the user's step)");
  assert.match(line, /T4 Merge \(the user's step\) is now due; gather the user's steps/);
  assert.doesNotMatch(line, /no brief/);
});

test('a task session names the task id once (#1550)', () => {
  assert.equal(taskTitle({ id: 'T2', title: 'T2 Confluence sweep for new Japan entries' }), 'T2 · Confluence sweep for new Japan entries');
  assert.equal(taskTitle({ id: 'T3', title: 'T3: Circle CPN Japan coverage' }), 'T3 · Circle CPN Japan coverage');
  assert.equal(taskTitle({ id: 'T4', title: 'Travel Rule networks' }), 'T4 · Travel Rule networks');
  assert.equal(taskTitle({ id: 'T1', title: 'T12 rollout' }), 'T1 · T12 rollout'); // another id is the title's own
  assert.equal(taskTitle({ id: 'T3.1', title: 'T3.1 - Split the parser' }), 'T3.1 · Split the parser');
  assert.ok(taskTitle({ id: 'T5', title: 'x'.repeat(80) }).length <= 60);
});

test("a coordinator's own start for a plan task gives the task one session, not a second (#1550)", () => {
  const s = createPlanStore({ dir: tmp() });
  const p = s.create({ title: 'Japan', tasks: [...two, { kind: 'research', title: 'Japan VASPs' }], coordinator: 'c1' });
  const plans = () => [s.read(p.id)];
  // Free: the coordinator's session becomes the task's session, whatever its title says around the id.
  const free = startedTask(plans(), { title: 'PROJ-1354 T1 Japan Confluence sweep', self: 'c1' });
  assert.equal(free.act, 'claim');
  assert.equal(free.task.id, 'T1');
  // Already started (by Docket, or by an earlier start): refused, naming the session that holds it.
  s.claim(p.id, 'T1', 'w1', 'T1 · Build it');
  const held = startedTask(plans(), { title: 'PROJ-1354 T1 Japan Confluence sweep', self: 'c1' });
  assert.equal(held.act, 'refuse');
  assert.match(held.why, /T1 · Build it \(id w1\) holds it/);
  // Waiting on another task: refused, as Docket starts it once that is done.
  const later = startedTask(plans(), { title: 'Check T2', self: 'c1' });
  assert.equal(later.act, 'refuse');
  assert.match(later.why, /T2 waits on T1/);
  // Named only in the brief's claim line.
  assert.equal(startedTask(plans(), { title: 'Japan VASPs', prompt: 'First claim it with mcp__portal__plan_claim_task T3.', self: 'c1' }).act, 'claim');
  // Several tasks in one start, and none at all.
  assert.equal(startedTask(plans(), { title: 'T1 and T3', self: 'c1' }).act, 'refuse');
  assert.equal(startedTask(plans(), { title: 'Look into the T12 bug', self: 'c1' }), null);
  assert.equal(startedTask(plans(), { title: 'Read the docs', prompt: 'See T1 for context.', self: 'c1' }), null);
  // A task that is done or dropped is no session's: the start is an ordinary one.
  s.update(p.id, 'T3', { state: 'dropped', note: 'Not needed.' }, 'c1');
  assert.equal(startedTask(plans(), { title: 'T3 follow-up', self: 'c1' }), null);
});

test('a task a running child is already doing is made claimed for it, so Docket starts no second session (#1825)', () => {
  const s = createPlanStore({ dir: tmp() });
  const p = s.create({ title: 'Ship', coordinator: 'c1', tasks: [
    { kind: 'build', title: 'Build it', brief: 'Build the thing.', session: 'kid1', sessionTitle: 'Build the thing' },
    { kind: 'test', title: 'Check it', brief: 'Check the thing.' },
    { kind: 'research', title: 'Read up', brief: 'Read.', after: [1], session: 'kid2' }] });
  assert.deepEqual(p.tasks.map((t) => [t.id, t.state, t.holder]), [['T1', 'claimed', 'kid1'], ['T2', 'open', ''], ['T3', 'claimed', 'kid2']]);
  assert.equal(p.tasks[0].holderTitle, 'Build the thing');
  assert.deepEqual(autoStartable(s.read(p.id)).map((t) => t.id), ['T2'], 'only the task no one is doing starts');
  assert.equal(s.claim(p.id, 'T1', 'kid1').already, true, 'its own claim is a no-op');
  const added = s.addTasks(p.id, [{ kind: 'build', title: 'More', brief: 'More.', session: 'kid3' }], 'c1').added;
  assert.equal(added[0].holder, 'kid3');
  assert.throws(() => s.create({ title: 'X', coordinator: 'c2', tasks: [{ kind: 'decision', title: 'Pick', for_user: true, session: 'kid1' }] }), /the user's step/);
  assert.equal(parsePlan(formatPlan(s.read(p.id))).tasks[0].holder, 'kid1'); // reads back
});

test('plan_create and plan_add_tasks refuse while an open child holds no task and is not placed (#1825)', async () => {
  const { unplacedChildren, unplacedRefusal, USE_PLAN_TEXT } = await import('../plan-use.mjs');
  const kids = [{ id: 'a', title: 'Fix login' }, { id: 'b', title: 'Write docs' }];
  assert.deepEqual(unplacedChildren({ children: kids, specs: [{ title: 'T', session: 'a' }] }).map((c) => c.id), ['b']);
  assert.deepEqual(unplacedChildren({ children: kids, specs: [{ session: 'a' }], others: ['b'] }), []);
  assert.equal(unplacedRefusal([]), '');
  assert.match(unplacedRefusal([kids[1]]), /Nothing was made.*"Write docs" \(id b\).*session.*other_children/s);
  assert.match(USE_PLAN_TEXT, /session set to the id of the child/);
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  for (const name of ['plan_create', 'plan_add_tasks']) {
    const at = server.indexOf(`tool('${name}'`), tool = server.slice(at, server.indexOf("tool('", at + 10));
    assert.match(tool, /other_children: others/, `${name} takes other_children`);
    const place = tool.indexOf('placeKids(tasks, other_children)'), make = tool.search(/store\.(create|addTasks)\(/), tell = tool.indexOf('tellHolders('), drive = tool.indexOf('plansChanged(');
    assert.ok(place > 0 && place < make, `${name} checks the children before making anything`);
    assert.ok(make < tell && tell < drive, `${name} tells the holders before Docket starts the rest`);
  }
  assert.match(server, /session: d\(z\.string\(\)\.optional\(\), 'Only for a task an open session/);
});
