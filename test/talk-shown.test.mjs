// Tests for Read aloud's two forms of a line (#1729): the voice gets it said as a person says it (numbers in words,
// a path as its file name), the band and the chat's highlight get it as written. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, speak } from '../talk.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The page talk mode runs in, as little of it as this test needs: every element takes anything and does nothing.
function fakePage() {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  const voiced = [], shown = [];
  // this computer's own voice, which starts and ends each piece at once
  globalThis.window = { speechSynthesis: { getVoices: () => [{ name: 'Test', localService: true, default: true, lang: 'en-US' }], speak(u) { voiced.push(u.text); u.onstart?.(); setTimeout(() => u.onend?.(), 0); }, cancel() {}, speaking: false, pending: false } };
  globalThis.speechSynthesis = globalThis.window.speechSynthesis;
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  globalThis.addEventListener = () => {};
  const store = new Map(), page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => ({ id: 's1', title: 'Relay', client: 'd' }), sessions: () => [], desks: () => [], deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    needOf: () => ({}), remoteDesk: () => false, logTalk() {}, speaking: (src) => src?.sentence && shown.push([src.sentence, src.line]),
    boxText: '', box(t) { if (t !== undefined) this.boxText = t; return this.boxText; },
    async send() {},
  };
  const talk = start(page);
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'needs', locked: true }); talk.state.q.waiting.length = 0; talk.said.length = 0;
  return { talk, voiced, shown };
}

test('a line is said in spoken words and shown as written, piece for piece (#1729)', async () => {
  const { talk, voiced, shown } = fakePage();
  await wait(0); // the page has said it is no test copy
  Object.assign(talk.state, { level: 'needs', locked: true });
  const line = 'Merged PR #1482 from C:\\Work\\triage\\JOB.md, e.g. the fix. Then version 1.2.0 went out to everyone.';
  speak([line], { prompt: false }); // a status line, not an answer to the microphone
  await wait(2500); // the wake-up wait before the first piece, then each piece
  assert.deepEqual(voiced, ['Merged pull request fourteen eighty-two from JOB dot MD,', 'for example the fix. Then version one, two went out to everyone.']);
  assert.deepEqual(shown.map(([s]) => s), ['Merged PR #1482 from C:\\Work\\triage\\JOB.md,', 'e.g. the fix. Then version 1.2.0 went out to everyone.'], 'the sentence being read, as written');
  assert.ok(shown.every(([, l]) => l === line), 'the whole line, as written');
});
