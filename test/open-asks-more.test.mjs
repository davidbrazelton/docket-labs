// Tests for the open asks after #1515 (#1524): a turn's question and an Allow? card kept in the open-ask store
// (asks.mjs), the Summary card and the row's label reading it, and waitingOnPerson listing it. Each case holds with a
// note-started turn in between and across an app restart (the store is saved; an Allow? card is read back from it).
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ASK_KINDS, setAsk, endAsks, asksOf, questionAskAfterTurn, mergeAskAfterTurn, readBackCards } from '../asks.mjs';
import { summaryCards, sumShowing } from '../summary-view.mjs';

const question = (session, text = 'Which one?', at = 1) => ({ kind: 'question', session, client: 'c', waitsFor: { text, needs: '', qs: [] }, ref: 'm' + at, at });
const allow = (session, key, at = 1) => ({ kind: 'allow', session, client: 'c', key, ref: key, waitsFor: { card: { id: key, step: 'Bash git push' } }, at });
// A turn's end as server.mjs runs it (asksTurnEnd): the question and the merge ask, each by its own rule.
function afterTurn(list, session, turn) {
  const q = questionAskAfterTurn(turn);
  if (q === 'end') list = endAsks(list, { session, kind: 'question' }, 'turn').list;
  if (q === 'set') list = setAsk(list, question(session, turn.text || 'Which one?', 2)).list;
  const m = mergeAskAfterTurn(turn);
  if (m === 'end') list = endAsks(list, { session, kind: 'merge' }, 'turn').list;
  return list;
}
const asked = () => afterTurn([], 'a', { marked: true, label: 'question' });
// What a saved state looks like after an app restart: the same list, read back from JSON.
const restart = (list) => JSON.parse(JSON.stringify(list));

test('question and allow are kinds of the store, each with what ends it', () => {
  assert.deepEqual(ASK_KINDS.question.ends, ['message', 'turn', 'closed', 'gone']);
  assert.deepEqual(ASK_KINDS.allow.ends, ['message', 'answered', 'gone']);
});

test('1. a turn\'s question stays open through notes and the turns they start, and across a restart (#1524)', () => {
  let list = asked();
  assert.equal(asksOf(list, 'a')[0].kind, 'question');
  // a child report, a wait_until answer, a Docket-state note: no reason the kind ends on
  for (const why of ['note', 'report', 'wait', 'pr-merged']) assert.equal(endAsks(list, { session: 'a' }, why).ended.length, 0, why);
  // the turns they wake: one that marks nothing and asks nothing, one that fails
  list = afterTurn(list, 'a', { marked: false });
  list = afterTurn(list, 'a', { marked: true, label: 'reply', error: true });
  list = restart(list);
  assert.equal(asksOf(list, 'a').length, 1);
  // a reply that ends asking with no mark_turn sets it too, as a question marked
  assert.equal(questionAskAfterTurn({ marked: false, asks: true }), 'set');
  assert.equal(questionAskAfterTurn({ marked: true, label: 'reply', asks: true }), 'set', 'a reply that asks is a question');
});

test('1. it ends on the person\'s message, a later turn with another label, ✓, or the session gone (#1524)', () => {
  assert.equal(endAsks(asked(), { session: 'a' }, 'message').list.length, 0, 'the person writes');
  for (const label of ['reply', 'done', 'merge', '']) assert.equal(afterTurn(asked(), 'a', { marked: true, label }).length, 0, `a turn marked "${label}"`);
  assert.equal(endAsks(asked(), { session: 'a', kind: 'question' }, 'closed').list.length, 0, '✓ in Waiting on you');
  assert.equal(endAsks(asked(), { session: 'a' }, 'gone').list.length, 0, 'archived or deleted');
  // a later turn that asks something else replaces it: one open question a session
  const again = afterTurn(asked(), 'a', { marked: true, label: 'question', text: 'And this?' });
  assert.deepEqual(asksOf(again, 'a').map((x) => x.waitsFor.text), ['And this?']);
});

test('2. Allow? cards: each kept by its own id, ended by its buttons or the person, never by a note (#1524)', () => {
  let list = setAsk(setAsk([], allow('a', 'refused-1')).list, allow('a', 'refused-2', 2)).list;
  assert.equal(asksOf(list, 'a').length, 2, 'two cards in one session are two asks');
  assert.equal(setAsk(list, allow('a', 'refused-1', 3)).replaced.key, 'refused-1', 'the same card again replaces itself only');
  for (const why of ['note', 'report', 'turn', 'closed']) assert.equal(endAsks(list, { session: 'a' }, why).ended.length, 0, why);
  const one = endAsks(list, { session: 'a', kind: 'allow', key: 'refused-1' }, 'answered');
  assert.deepEqual(one.list.map((x) => x.key), ['refused-2'], 'Allow once or Don\'t allow ends that card only');
  list = restart(list);
  assert.equal(endAsks(list, { session: 'a' }, 'message').list.length, 0, 'the person writes: every card of the session is past');
});

test('2. read back after a restart: open while its ask is, whatever note or report follows it (#1524)', () => {
  const card = (id) => ({ k: 'refused', id, card: true, state: 'open' });
  const note = { k: 'user', text: '(From Docket: report)', from: 'session' }, person = { k: 'user', text: 'go on' };
  // kept open in the store: a Docket note after it, even the person's message read back, does not make it stale
  let evs = readBackCards([card('r1'), note, { k: 'text' }], new Set(['r1']), {});
  assert.equal(evs[0].state, 'open');
  // answered: the answer kept for it
  evs = readBackCards([card('r1'), note], new Set(), { r1: 'declined' });
  assert.equal(evs[0].state, 'declined');
  // a card from before the store: a note or a child's report leaves it open; only the person's own message ends it
  evs = readBackCards([card('r1'), note, { k: 'text' }], new Set(), {});
  assert.equal(evs[0].state, 'open', 'a Docket note is not the person');
  evs = readBackCards([card('r1'), note, person], new Set(), {});
  assert.equal(evs[0].state, 'stale');
  // anything else is left as it is
  const other = { k: 'refused', id: 'r2', state: 'open' };
  assert.equal(readBackCards([other, person], new Set(), {})[0].state, 'open', 'a refusal line, not a card');
});

test('3. the Summary card stays through opening the session while an ask is open; ✓ still takes it (#1524)', () => {
  const rec = { client: 'c', turnSum: { at: 100, out: 'Asked which', label: 'reply' }, seenAt: 200 };
  assert.equal(sumShowing(rec), false, 'opened: dealt with, as before');
  assert.equal(sumShowing(rec, true), true, 'an open ask: opening does not deal with it');
  assert.deepEqual(summaryCards([['a', rec]], () => false, () => true).map((c) => c.id), ['a']);
  assert.deepEqual(summaryCards([['a', rec]]).map((c) => c.id), [], 'no ask: gone once opened');
  assert.equal(sumShowing({ ...rec, sumSeenAt: 300 }, true), false, '✓ on the card');
  assert.deepEqual(summaryCards([['a', rec]], () => true, () => true), [], 'closed sessions never show');
});

// The page's side, read out of index.html: the row's label (turnLabel) and the Summary card's need (sumNeed).
const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const line = (name) => page.match(new RegExp(`^const ${name} = [\\s\\S]*?;\\r?$`, 'm'))[0];
const fn = (name) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf('\n}', i) + 2); };
const S = { asks: {}, prs: {} }, rows = {};
const pageParts = new Function('S', 'rowById', 'openQs', 'talkMergeState', 'recSay', 'signingIn',
  ['openAsks', 'askedQ', 'NEED_ASKING', 'askingWhy', 'turnLabel', 'sumMergePr'].map(line).join('\n') + '\n' + fn('sumNeed') + '\nreturn { turnLabel, sumNeed, askedQ };');
const { turnLabel, sumNeed } = pageParts(S, (id) => rows[id], () => [], () => 'ok', () => '', () => false);
const qAsk = { kind: 'question', waitsFor: { text: 'Q4: Which name?', needs: 'Pick a name' } };

test('3. the row says question while its question is open, after a note turn marked reply or once opened (#1524)', () => {
  const s = { id: 'a', status: 'idle', unreadSaid: 'reply', asks: [qAsk] };
  assert.equal(turnLabel(s), 'question');
  assert.equal(turnLabel({ ...s, asks: [] }), 'reply');
  assert.equal(turnLabel({ ...s, unreadSaid: '' }), 'question', 'opened: nothing unread, still asked');
  S.asks.a = []; // an 'asks' message ended it
  assert.equal(turnLabel(s), 'reply');
  delete S.asks.a;
});

test('3. the Summary card says what still waits when a note turn\'s summary replaced the asking one (#1524)', () => {
  const c = { id: 'a', out: 'Checked the report', label: 'reply', needs: '' };
  assert.deepEqual(sumNeed(c, { id: 'a', asks: [qAsk] }), { cls: 'q', text: 'Pick a name', answer: '' });
  assert.deepEqual(sumNeed(c, { id: 'a', asks: [{ kind: 'question', waitsFor: { text: 'Which name?' } }] }).text, 'Which name?');
  const al = sumNeed(c, { id: 'a', asks: [{ kind: 'allow', waitsFor: { card: { step: 'Bash git push' } } }] });
  assert.deepEqual(al.lines, ['Allow? Bash git push', 'Answer it in its chat']);
  assert.equal(sumNeed(c, { id: 'a', asks: [] }).text, 'Nothing needed');
  assert.equal(sumNeed({ ...c, label: 'question', needs: 'Say which' }, { id: 'a', asks: [qAsk] }).text, 'Say which', 'its own turn\'s needs first');
});

// The server's side, by its source: where each ask opens and ends, and what waitingOnPerson lists.
const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
test('the server opens and ends each ask where the issue says (#1524)', () => {
  assert.match(server, /if \(!s\.pingTurn\) asksTurnEnd\(s, err\)/, 'a turn\'s end decides the question and the merge ask');
  assert.match(server, /openAsk\(s, 'allow', \{ key: note\.id, ref: note\.id, waitsFor: \{ card: note \} \}\)/, 'an Allow? card saves itself');
  assert.match(server, /endAsk\(s\.id, how === 'stale' \? 'message' : 'answered', \{ kind: 'allow', key: note\.id \}\)/);
  assert.match(server, /readBackCards\(events, new Set\(asksNow\(id\)/, 'read back from the store');
  assert.match(server, /if \(!system && !from\) \{ endAsk\(s\.id, 'message'\)/, 'the person\'s message ends every kind');
  assert.match(server, /p === '\/api\/asks\/close'[\s\S]{0,300}endAsk\(b\.id, 'closed', \{ kind: 'question' \}\)/, '✓');
  assert.match(server, /asksNow\(s\.id\)\.filter\(\(a\) => a\.kind === 'allow'\)/, 'openCards counts saved sessions\' Allow? cards');
});

test('4. waitingOnPerson lists open asks, numbered questions and saved cards (#1524)', () => {
  const i = server.indexOf('function waitingOnPerson()'), body = server.slice(i, server.indexOf('\n}', i));
  for (const kind of ["kind: 'ask'", "kind: 'allow'", "kind: 'merge'", "kind: 'numbered'"]) assert.ok(body.includes(kind), kind);
  assert.match(body, /PILOT_KINDS\[it\.kind\]\?\.answers \|\| \[\]/, 'a kind Autopilot does not know takes no answer');
  for (const k of ['watch-hit', 'plan-offer', 'title-suggestion', 'settings-suggestion', 'company-setup']) assert.match(server, new RegExp(`'${k}': \\(`), k);
});
