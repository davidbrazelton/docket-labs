// Tests for a session's line said once (#1622): the same words for the same session are not said again, kept per
// computer across reloads, until you act on the session. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../talk.mjs';
import { LINE_MERGE_MS } from '../talk-grammar.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The page talk mode runs in, as little of it as these tests need: every element takes anything and does nothing.
function fakePage(need, { remote = false, store = new Map() } = {}) {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  // this computer's own voice, which starts and ends each piece at once
  globalThis.window = { speechSynthesis: { getVoices: () => [{ name: 'Test', localService: true, default: true, lang: 'en-US' }], speak(u) { u.onstart?.(); setTimeout(() => u.onend?.(), 0); }, cancel() {}, speaking: false, pending: false } };
  globalThis.speechSynthesis = globalThis.window.speechSynthesis;
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }); // one tab: it holds talk mode at once
  globalThis.addEventListener = () => {};
  const logged = [], page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => ({ id: 's1', title: 'Relay', client: 'd' }), sessions: () => [], desks: () => [], deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    needOf: () => need, remoteDesk: () => remote, logTalk: (row) => logged.push(row),
    boxText: '', box(t) { if (t !== undefined) this.boxText = t; return this.boxText; },
    async send() {},
  };
  const talk = start(page); // talk.mjs keeps its state between tests: each starts afresh
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'needs', locked: true }); talk.state.q.waiting.length = 0; talk.said.length = 0;
  return { talk, logged };
}
const other = { id: 's2', title: 'Nightly backup check', client: 'd' };
const asks = { label: 'question', why: 'question', needs: true, muted: false };
// A fresh page (a reload when it gets the last one's store) holding talk mode, at level needs.
async function ready(store) {
  const { talk, logged } = fakePage(asks, { store });
  await wait(0); // the page has said it is no test copy
  Object.assign(talk.state, { level: 'needs', locked: true });
  return { talk, logged };
}
const settle = async (talk) => { talk.settled(other); await wait(LINE_MERGE_MS + 800); }; // merged, then said to its end
const spoken = (talk) => talk.said.filter((x) => x.spoken).map((x) => x.text);

test("a session's line is said once: the same words again (a keep-warm ping's end, a prompt asking again) are not, across a reload too", async () => {
  const store = new Map();
  let { talk, logged } = await ready(store);
  await settle(talk);
  assert.deepEqual(spoken(talk), ['Nightly backup check has a question.']);
  await settle(talk);
  assert.equal(spoken(talk).length, 1, 'the same line again');
  assert.equal(logged.at(-1).dropped?.why, 'said before', 'logged as dropped, with why');
  ({ talk, logged } = await ready(store));
  talk.said.length = 0;
  await settle(talk);
  assert.equal(spoken(talk).length, 0, 'after a reload');
  assert.equal(logged.at(-1).dropped?.why, 'said before');
});

test('once you act on the session, its next line is said though the words are the same', async () => {
  const store = new Map(), { talk } = await ready(store);
  await settle(talk);
  talk.acting('/api/sessions/s2/send', { text: 'yes' });
  await settle(talk);
  assert.equal(spoken(talk).length, 2);
});
