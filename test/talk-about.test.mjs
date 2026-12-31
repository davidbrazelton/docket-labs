// What we're talking about (#1645): Read aloud and Listen work for all of Docket, not the open session. The last line
// read aloud (done lines too) is where a spoken reply that names no session goes, whichever session is open since; a
// named session still wins; and how much each kind of line says is set per kind (Detail). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseTarget, recentAsked, talkingAbout, ASKED_MS } from '../talk-wake.mjs';
import { spokenLines, detailOf, DETAILS, DETAIL_DEFAULT, pause, DETAIL_PAUSE_MS } from '../talk-grammar.mjs';
import { questionText } from '../talk-interpret.mjs';
import { detailNow } from '../talk.mjs';

const sessions = [
  { id: 'r', title: 'Relay fix', desk: 'd' },
  { id: 'q', title: 'Quote form', desk: 'd' },
  { id: 'b', title: 'Billing report', desk: 'd' },
];
// pump() in talk.mjs: a line's first piece, as said, makes the talk about its session
const route = (msg, line, { open = null, now = 2000 } = {}) => chooseTarget(msg, {
  lastAsked: recentAsked(talkingAbout(line, 1000), { now }), current: sessions.find((s) => s.id === open) || null, sessions,
});

test('a reply after a done line goes to the session that was done, not the open one', () => {
  const done = { kind: 'news', session: 'r', from: [{ id: 'r', why: 'done' }] }; // "Relay fix is done: fixed the reconnect."
  assert.deepEqual(route('Ship it', done, { open: 'q' }), { target: sessions[0], text: 'Ship it', why: 'asked' });
  assert.equal(route('Ship it', done, { open: 'q', now: 1001 + ASKED_MS }).target.id, 'q', 'after a quiet while it ends: the open session');
});

test('a reply after opening another session still goes to the session read aloud', () => {
  const asked = { kind: 'need', session: 'r', from: [{ id: 'r', why: 'question' }] };
  assert.equal(route('Yes, the second option', asked, { open: 'r' }).target.id, 'r');
  assert.equal(route('Yes, the second option', asked, { open: 'b' }).target.id, 'r', 'opening Billing report does not end it');
  assert.equal(route('Yes, the second option', asked, { open: null }).target.id, 'r', 'nor closing every session');
});

test('a named session wins over what we are talking about', () => {
  const asked = { kind: 'need', session: 'r', from: [{ id: 'r', why: 'question' }] };
  assert.deepEqual(route('tell billing report to rerun it', asked, { open: 'q' }), { target: sessions[2], text: 'Rerun it', why: 'named' });
  assert.equal(route('tell it to rerun it', asked, { open: 'q' }).target.id, 'r', '"tell it" is not a name');
});

test('a line about several sessions is about the one asking, else about none', () => {
  assert.deepEqual(talkingAbout({ from: [{ id: 'r', why: 'done' }, { id: 'q', why: 'question' }] }, 5), { id: 'q', at: 5 });
  assert.equal(talkingAbout({ from: [{ id: 'r', why: 'done' }, { id: 'q', why: 'done' }] }, 5), null, '"Two sessions are done": no one session');
  assert.equal(talkingAbout({ from: [{ id: 'r', why: 'question' }, { id: 'q', why: 'question' }] }, 5), null);
  assert.equal(route('Ship it', { kind: 'news', from: [{ id: 'r', why: 'done' }, { id: 'q', why: 'done' }] }, { open: 'b' }).target.id, 'b');
});

test('Detail: one switch per kind, title only or with detail', () => {
  const D = pause(DETAIL_PAUSE_MS);
  assert.deepEqual(DETAILS.map(([k]) => k), ['question', 'done', 'merge', 'signin']);
  assert.deepEqual(detailOf(null), DETAIL_DEFAULT);
  assert.deepEqual(detailOf({ question: true, junk: true, done: 'yes' }), { ...DETAIL_DEFAULT, question: true });
  assert.deepEqual(detailNow((k, d) => (k === 'detail' ? { merge: true } : d)), { ...DETAIL_DEFAULT, merge: true });
  const say = (items, detail) => spokenLines(items, { level: 'done', detail, now: 1e6 }).parts;
  const ask = `Q12 ${questionText({ q: 12, text: 'Q12: Refresh in place, or rotate?', options: ['Refresh in place', 'Rotate'] })}`;
  const question = { id: 'r', title: 'Relay fix', why: 'question', ask };
  assert.deepEqual(say([question], {}), ['Relay fix has a question.']);
  assert.deepEqual(say([question], { question: true }), ['Relay fix has a question', D, 'Q12 Refresh in place, or rotate? Options: Refresh in place; Rotate.']); // after a pause (#1657)
  const done = { id: 'q', title: 'Quote form', why: 'done', outcome: 'fixed the total' };
  assert.deepEqual(say([done], {}), ['Quote form is done', D, 'fixed the total.']);
  assert.deepEqual(say([done], { done: false }), ['Quote form is done.']);
  const merge = { id: 'b', title: 'Billing report', why: 'merge', pr: 12, prTitle: 'Totals by month (#1201)' };
  assert.deepEqual(say([merge], {}), ['Billing report wants to merge #12.']);
  assert.deepEqual(say([merge], { merge: true }), ['Billing report wants to merge #12', D, 'Totals by month.']);
  const signin = { id: 'r', title: 'Relay fix', why: 'signin', site: 'GitHub' };
  assert.deepEqual(say([signin], {}), ['Relay fix needs you to sign in to GitHub.']);
  assert.deepEqual(say([signin], { signin: false }), ['Relay fix needs you to sign in.']);
});

test('Read replies too: the reply read is the one fetched for the session we are talking about', () => {
  // settled() in talk.mjs gives the line the reply of the session talked about, open or not; it reads as the open one's did
  const r = spokenLines([{ id: 'r', title: 'Relay fix', why: 'question', ask: 'Q3 Which port?', head: ['Which port should it use?'], rest: [] }], { level: 'replies', detail: { question: true } });
  assert.deepEqual(r.parts, ['Relay fix has a question.', 'Which port should it use?'], 'the reply has the question: not said twice');
});
