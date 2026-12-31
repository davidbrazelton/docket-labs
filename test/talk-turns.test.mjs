// Read aloud's speech queue takes turns with other computers (#1681): two pages' talk modes (one per computer), each
// asking for the turn before each line (page.voiceTurn), never speak at the same moment, and a line both have is said
// once. A page whose app does not answer speaks as before. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTurns, claim, release } from '../voice-turn.mjs';
import { LINE_MERGE_MS } from '../talk-grammar.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PIECE_MS = 250;
// What was said, by whom and when: [{ text, from, to }], from this computer's voice, which takes PIECE_MS a piece.
const heard = [];
const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
globalThis.document = { getElementById: el, addEventListener() {} };
globalThis.window = { speechSynthesis: { getVoices: () => [{ name: 'Test', localService: true, default: true, lang: 'en-US' }],
  speak(u) { const h = { text: u.text, from: Date.now() }; heard.push(h); u.onstart?.(); setTimeout(() => { h.to = Date.now(); u.onend?.(); }, PIECE_MS); }, cancel() {}, speaking: false, pending: false } };
globalThis.speechSynthesis = globalThis.window.speechSynthesis;
globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }); // one tab each: it holds talk mode at once
globalThis.addEventListener = () => {};

// One computer's page: its own copy of talk.mjs, asking keeper for the turn as its app would (null: no app answers).
async function computer(name, keeper) {
  const { start } = await import(`../talk.mjs?${name}`);
  const store = new Map(), page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => ({ id: 'open', title: 'Open one', client: 'd' }), sessions: () => [], desks: () => [], deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    needOf: () => ({ label: 'question', why: 'question', needs: true, muted: false }), remoteDesk: () => false, logTalk: () => {},
    boxText: '', box(t) { if (t !== undefined) this.boxText = t; return this.boxText; },
    async send() {},
    voiceTurn: async (b) => {
      await wait(20); // the other computer is a moment away
      if (!keeper) throw new Error('Docket isn’t answering');
      return b.release ? (release(keeper, name), { ok: true }) : claim(keeper, { by: name, name, ...b }, Date.now());
    },
  };
  const talk = start(page);
  await wait(0);
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'needs', locked: true });
  return talk;
}
const said = (who) => heard.filter((h) => who.some((w) => h.text.includes(w)));
function noOverlap(a, b) {
  for (const x of a) for (const y of b) assert.ok(x.to <= y.from || y.to <= x.from, `talking over each other: "${x.text}" and "${y.text}"`);
}

test('two computers with lines at the same moment take turns: never both at once, and nothing lost', async () => {
  const keeper = newTurns(), work = await computer('work', keeper), home = await computer('home', keeper);
  heard.length = 0;
  work.settled({ id: 'w1', title: 'Billing export', client: 'd' }); home.settled({ id: 'h1', title: 'Garden planner', client: 'd' });
  await wait(LINE_MERGE_MS + 100); // a second line each, while the first ones are said
  work.settled({ id: 'w2', title: 'Nightly backup', client: 'd' }); home.settled({ id: 'h2', title: 'Photo sorter', client: 'd' });
  await wait(LINE_MERGE_MS + 6000);
  const w = said(['Billing', 'Nightly']), h = said(['Garden', 'Photo']);
  assert.ok(w.length && h.length, `both spoke: ${heard.map((x) => x.text).join(' | ')}`);
  for (const t of ['Billing', 'Nightly']) assert.ok(w.some((x) => x.text.includes(t)), `work said ${t}`);
  for (const t of ['Garden', 'Photo']) assert.ok(h.some((x) => x.text.includes(t)), `home said ${t}`);
  noOverlap(w, h);
  assert.equal(keeper.holder, null, 'the turn is given back once both are quiet');
});

test('a line both computers have is said once', async () => {
  const keeper = newTurns(), work = await computer('work2', keeper), home = await computer('home2', keeper);
  heard.length = 0;
  const s = { id: 'both', title: 'Shared release', client: 'd' };
  work.settled(s); home.settled(s);
  await wait(LINE_MERGE_MS + 4000);
  assert.equal(said(['Shared release']).length, 1, heard.map((x) => x.text).join(' | '));
});

test('no app answering (Docket without Remote Desks, or down): lines are said as before', async () => {
  const solo = await computer('solo', null);
  heard.length = 0;
  solo.settled({ id: 'x1', title: 'Lonely task', client: 'd' });
  await wait(LINE_MERGE_MS + 2000);
  assert.equal(said(['Lonely task']).length, 1);
});
