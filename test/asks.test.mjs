// Tests for the open-ask store (asks.mjs, #1515): a merge ask Docket keeps until the person answers it, and the generic
// set / end / list it is built on. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_KINDS, setAsk, endAsks, asksOf, asksOfDesk, mergeAskAfterTurn, sameMergeAsk, mergeAsksDone } from '../asks.mjs';

const merge = (session, prs, at = 1, client = 'c') => ({ kind: 'merge', session, client, waitsFor: { prs, repo: 'o/r' }, ref: 't' + at, at });

test('set: one open ask per kind and session, with what it waits for, when and what ends it', () => {
  let r = setAsk([], merge('a', [1515]));
  assert.equal(r.list.length, 1);
  assert.deepEqual(r.ask.waitsFor, { prs: [1515], repo: 'o/r' });
  assert.equal(r.ask.at, 1);
  assert.deepEqual(r.ask.ends, ASK_KINDS.merge.ends);
  assert.equal(r.replaced, null);
  r = setAsk(r.list, merge('b', [7], 2, 'd'));
  r = setAsk(r.list, merge('a', [1516], 3));
  assert.equal(r.replaced.waitsFor.prs[0], 1515, 'a new merge ask replaces the one before');
  assert.deepEqual(asksOf(r.list, 'a').map((x) => x.waitsFor.prs[0]), [1516]);
  assert.deepEqual(asksOfDesk(r.list, 'd').map((x) => x.session), ['b']);
  assert.throws(() => setAsk([], { kind: 'nope', session: 'a' }), /unknown ask kind/);
  assert.throws(() => setAsk([], { kind: 'merge' }), /its session/);
});

test('end: only for a reason its kind ends on; a note is never one', () => {
  const { list } = setAsk(setAsk([], merge('a', [1515])).list, merge('b', [7]));
  for (const why of ['note', 'report', 'wait', '']) assert.equal(endAsks(list, { session: 'a' }, why).ended.length, 0, why);
  const r = endAsks(list, { session: 'a' }, 'message', 9);
  assert.deepEqual(r.ended.map((x) => [x.session, x.reason, x.endedAt]), [['a', 'message', 9]]);
  assert.deepEqual(r.list.map((x) => x.session), ['b']);
  assert.equal(endAsks(list, { session: 'a', kind: 'other' }, 'message').ended.length, 0, 'by kind');
  assert.equal(endAsks(list, {}, 'gone').ended.length, 2, 'every session');
});

// Each case of #1515's "done when", as server.mjs runs the rules: the turn's end (mergeAskAfterTurn), the person's
// message and GitHub (endAsks, mergeAsksDone).
const afterTurn = (list, session, turn) => {
  const what = mergeAskAfterTurn(turn);
  if (what === 'end') return endAsks(list, { session, kind: 'merge' }, 'turn').list;
  if (what === 'set') return setAsk(list, merge(session, turn.prs, 2)).list;
  return list;
};
const asked = () => afterTurn([], 'a', { marked: true, label: 'merge', prs: [1515] });

test('a merge ask followed by a child report, a wait answer or a Docket-state note stays open (#1515)', () => {
  let list = asked();
  // each note wakes a turn that marks nothing: kept; one that fails: kept
  for (const turn of [{}, { marked: false, label: '' }, { marked: true, label: 'merge', prs: [1515], error: true }]) list = afterTurn(list, 'a', turn);
  assert.equal(asksOf(list, 'a').length, 1);
  // one that marks the same merge again keeps it
  list = afterTurn(list, 'a', { marked: true, label: 'merge', prs: [1515] });
  assert.ok(sameMergeAsk(asksOf(list, 'a')[0], [1515]));
  assert.ok(!sameMergeAsk(asksOf(list, 'a')[0], [1515, 1516]));
});

test('it ends on the person\'s message, on merged or closed, and on a later turn with another label (#1515)', () => {
  assert.equal(endAsks(asked(), { session: 'a' }, 'message').list.length, 0, 'the person writes');
  for (const label of ['reply', 'question', 'done', '']) assert.equal(afterTurn(asked(), 'a', { marked: true, label }).length, 0, `a turn marked "${label}"`);
  assert.equal(afterTurn(asked(), 'a', { marked: true, label: 'merge', prs: [] }).length, 0, 'a merge mark Docket did not accept');
  const other = afterTurn(asked(), 'a', { marked: true, label: 'merge', prs: [1520] });
  assert.deepEqual(other.map((x) => x.waitsFor.prs), [[1520]], 'a different merge ask replaces it');
  const list = asked();
  assert.deepEqual(mergeAsksDone(list, { 1515: 'open' }), []);
  assert.deepEqual(mergeAsksDone(list, { 1515: 'conflict' }), [], 'a conflict keeps it: the card offers the fix');
  assert.deepEqual(mergeAsksDone(list, {}), [], 'GitHub did not say');
  assert.equal(mergeAsksDone(list, { 1515: 'merged' })[0].reason, 'pr-merged');
  assert.equal(mergeAsksDone(list, (a, n) => (n === 1515 ? 'closed' : 'open'))[0].reason, 'pr-closed');
  assert.equal(endAsks(list, { session: 'a' }, 'pr-merged').list.length, 0);
  assert.equal(endAsks(list, { session: 'a' }, 'gone').list.length, 0, 'archived or deleted');
});
