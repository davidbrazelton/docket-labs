// The watch check (#1354): what the model is sent, how its answer is read, the per-session cache, and a slow or failed
// call letting the step run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanWatch, watchSig } from '../watches.mjs';
import { hookOutput } from '../plugin/hooks/watch-guard.mjs';
import { checkPrompt, stepText, parseAnswer, runCheck, stepTarget, emptyCache, cacheGet, cachePut, markContinued, continued, pruneCache, decide,
  maybeNote, possibleStopReason, checkGauge, ANSWER_SCHEMA, CHECK_MODEL, CHECK_MS } from '../watch-check.mjs';

const NOW = Date.parse('2026-12-07T09:00:00Z');
const form = cleanWatch({ what: 'Signup form test is live', until: NOW + 3600000, targets: { ids: ['1FormAbc123'], urls: ['forms.example.com/signup'] },
  also: 'the dedupe rule in rules/dedupe.json and the lead filter' }, { now: NOW, id: 'w1' });
const report = cleanWatch({ what: 'Weekly count report', targets: { paths: ['C:\\Work\\reports'] } }, { now: NOW, id: 'w2' });
const live = [form, report];

test('the prompt carries the step, the session title and step, and each watch with its targets and "also affected by"', () => {
  const p = checkPrompt({ tool: 'Edit', input: { file_path: 'C:\\Work\\app\\rules\\dedupe.json', old_string: '"window": 7', new_string: '"window": 30' }, kind: 'file', title: 'Tidy lead rules', progress: 'editing rules' }, live);
  assert.match(p, /Session: Tidy lead rules \(now on: editing rules\)/);
  assert.match(p, /Step \(file\): Edit: .*dedupe\.json.*window.*30/);
  assert.match(p, /id w1: "Signup form test is live"\. Depends on: 1FormAbc123; forms\.example\.com\/signup\. Also affected by: the dedupe rule in rules\/dedupe\.json and the lead filter\./);
  assert.match(p, /id w2: "Weekly count report"\. Depends on: C:\\Work\\reports\. Also affected by: nothing said\./);
});

test('a long input is clipped, and the transcript is never part of it', () => {
  const t = stepText('Write', { file_path: '/x/a.txt', content: 'y'.repeat(10000) });
  assert.ok(t.length < 1600, t.length);
  const p = checkPrompt({ tool: 'Write', input: { file_path: '/x/a.txt', content: 'z'.repeat(10000) }, kind: 'file', title: 'T' }, live);
  assert.ok(p.length < 2500);
  assert.doesNotMatch(p, /transcript|assistant:/i);
});

test('the answer schema is none / maybe / likely with a watch and a reason, on Haiku with a 5 second limit', () => {
  assert.deepEqual(ANSWER_SCHEMA.properties.conflict.enum, ['none', 'maybe', 'likely']);
  assert.deepEqual(ANSWER_SCHEMA.required, ['conflict', 'watch', 'reason']);
  assert.equal(CHECK_MODEL, 'claude-haiku-5-5');
  assert.equal(CHECK_MS, 5000);
});

test('answers are read from structured output or from text, and checked against the live watches', () => {
  assert.deepEqual(parseAnswer({ conflict: 'likely', watch: 'w1', reason: 'It widens the dedupe window the form test counts with.' }, live),
    { conflict: 'likely', watch: 'w1', reason: 'It widens the dedupe window the form test counts with.' });
  assert.equal(parseAnswer('Here: {"conflict":"maybe","watch":"w2","reason":"Shared helper."}', live).watch, 'w2');
  assert.equal(parseAnswer({ conflict: 'none', watch: '', reason: '' }, live).conflict, 'none');
  // unreadable: none, so the step runs
  for (const bad of [null, '', 'no json', { conflict: 'yes' }, 42]) assert.equal(parseAnswer(bad, live).conflict, 'none');
  // a watch it can't name: the only live one, or a likely becomes a maybe
  assert.equal(parseAnswer({ conflict: 'likely', watch: 'w9', reason: 'r' }, [form]).watch, 'w1');
  assert.deepEqual(parseAnswer({ conflict: 'likely', watch: 'w9', reason: 'r' }, live), { conflict: 'maybe', watch: null, reason: 'r' });
  assert.equal(parseAnswer({ conflict: 'maybe', watch: 'Weekly count report', reason: 'r' }, live).watch, 'w2');
});

test('a slow call lets the step run, and is stopped', async () => {
  let aborted = false;
  const r = await runCheck((signal) => new Promise((res) => { signal.addEventListener('abort', () => { aborted = true; }); setTimeout(() => res({ raw: { conflict: 'likely', watch: 'w1', reason: 'late' } }), 500); }), live, 50);
  assert.equal(r.timeout, true);
  assert.equal(r.answer.conflict, 'none');
  assert.equal(r.answer.failed, true);
  assert.equal(aborted, true);
  assert.equal(decide(r.answer, emptyCache(), 't'), null);
});

test('a failed call lets the step run', async () => {
  const thrown = await runCheck(() => { throw new Error('signed out'); }, live, 1000);
  assert.equal(thrown.error, 'signed out');
  assert.equal(thrown.answer.conflict, 'none');
  const rejected = await runCheck(async () => { throw new Error('429'); }, live, 1000);
  assert.equal(rejected.answer.conflict, 'none');
  assert.equal(decide(rejected.answer, emptyCache(), 't'), null);
});

test('a quick answer comes back with its cost', async () => {
  const r = await runCheck(async () => ({ raw: { conflict: 'maybe', watch: 'w1', reason: 'Could change counts.' }, cost: 0.0004 }), live, 1000);
  assert.equal(r.answer.conflict, 'maybe');
  assert.equal(r.cost, 0.0004);
  assert.ok(!r.timeout && !r.error);
});

test('likely raises a card, maybe a note, none nothing', () => {
  const c = emptyCache();
  assert.equal(decide({ conflict: 'likely', watch: 'w1', reason: 'r' }, c, 't'), 'card');
  assert.equal(decide({ conflict: 'maybe', watch: 'w1', reason: 'r' }, c, 't'), 'note');
  assert.equal(decide({ conflict: 'none', watch: null, reason: '' }, c, 't'), null);
  assert.match(maybeNote(form, 'It edits the lead filter.'), /^\(From Docket: this step might affect the live watch "Signup form test is live" \[watch w1\]: It edits the lead filter\./);
  assert.deepEqual(hookOutput({ note: 'n' }), { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'n' } });
  assert.equal(hookOutput({}), null);
  assert.equal(hookOutput({ deny: 'no' }).hookSpecificOutput.permissionDecision, 'deny');
});

test('answers are cached per session, watch set and target; a changed watch asks again; failures are not kept', () => {
  const c = emptyCache(), sig = watchSig(live), a = { conflict: 'maybe', watch: 'w1', reason: 'r' };
  const tgt = stepTarget('Edit', { file_path: '/app/rules/dedupe.json' }, 'file');
  assert.equal(tgt, '/app/rules/dedupe.json');
  assert.equal(cacheGet(c, tgt, sig), null);
  cachePut(c, tgt, sig, a, NOW);
  assert.deepEqual(cacheGet(c, tgt, sig), a);
  assert.equal(cacheGet(c, tgt, watchSig([{ ...form, changedAt: NOW + 1 }, report])), null);
  cachePut(c, '/other', sig, { conflict: 'none', failed: true });
  assert.equal(cacheGet(c, '/other', sig), null);
  assert.equal(stepTarget('Bash', { command: 'node  scripts/fix.js' }, 'shell'), 'node scripts/fix.js');
  for (let i = 0; i < 250; i++) cachePut(c, '/f' + i, sig, a, NOW + i);
  assert.equal(Object.keys(c.asked).length, 200);
});

test('after Continue, the same watch and target raise no card again while the watch is live', () => {
  const c = emptyCache(), likely = { conflict: 'likely', watch: 'w1', reason: 'r' };
  markContinued(c, 'w1', '/app/rules/dedupe.json');
  markContinued(c, 'w1', '/app/rules/dedupe.json');
  assert.deepEqual(c.ok, ['w1|/app/rules/dedupe.json']);
  assert.equal(decide(likely, c, '/app/rules/dedupe.json'), null);
  assert.equal(decide(likely, c, '/app/rules/other.json'), 'card');
  assert.equal(decide({ ...likely, watch: 'w2' }, c, '/app/rules/dedupe.json'), 'card');
  assert.ok(continued(pruneCache(c, ['w1', 'w2']), 'w1', '/app/rules/dedupe.json'));
  pruneCache(c, ['w2']);
  assert.equal(continued(c, 'w1', '/app/rules/dedupe.json'), false);
  cachePut(c, '/x', 's', likely); pruneCache(c, []);
  assert.deepEqual(c.asked, {});
});

test('the stop reason for a possible conflict gives the check\'s reason', () => {
  assert.match(possibleStopReason(form, 'It widens the dedupe window.', 'stop'), /^The user chose Stop: "Signup form test is live" \(watch w1\) is live, and Docket's check found this step could affect it \(It widens the dedupe window\.\)\. Do not make this change/);
  assert.match(possibleStopReason(form, 'r', 'timeout'), /Nobody answered.*Ask the user in the chat/);
});

test('the gauge sums the checks, their answers and the cost', () => {
  const g = checkGauge([{ kind: 'file', answer: 'none', ms: 1200, cost: 0.0003 }, { kind: 'file', answer: 'likely', ms: 2000, cost: 0.0004 },
    { kind: 'shell', answer: 'maybe', ms: 1800, cost: 0.0003 }, { kind: 'record', answer: 'none', ms: 5000, timeout: true }]);
  assert.equal(g.checks, 4);
  assert.deepEqual([g.none, g.maybe, g.likely, g.failed], [1, 1, 1, 1]);
  assert.equal(Math.round(g.cost * 1e4), 10);
  assert.equal(g.avgMs, 2500);
  assert.equal(g.slowest, 5000);
  assert.deepEqual(g.byKind.file, { checks: 2, maybe: 0, likely: 1 });
  assert.equal(checkGauge([]).avgMs, 0);
});
