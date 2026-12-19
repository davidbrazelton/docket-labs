// Tests for "what's the question" (#1497): the lines read aloud as the interpreter's context, the open questions on
// every shown desk in Talk's order, the packet and prompt that carry them, and the fixed phrase's answer after a line
// about a session, with the model call stubbed. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPacket, interpretPrompt, interpretSystem, questionOrder, questionWords, readLineOf } from '../talk-interpret.mjs';
import { parse, route } from '../talk-grammar.mjs';
import { askingPart, endsAsking, lastPart } from '../reports.mjs';
import { start } from '../talk.mjs';

const SESSIONS = [{ id: 'o-1', title: 'Onboarding guide', desk: 'Main' }, { id: 'p-2', title: 'Proxy timeouts', desk: 'Main' }, { id: 'c-3', title: 'Lead monitor', desk: 'Northwind' }];
const FORM = { id: 'p-2', questions: [{ q: 4, text: 'Q4: Refresh in place, or rotate the token?', options: ['Refresh in place (Recommended)', 'Rotate'] }] };
const OTHER = { id: 'c-3', questions: [{ text: 'Should the monitor skip weekends?' }] };

test('a line read aloud is in readLines: one session, or several with the one asking last', () => {
  assert.deepEqual(readLineOf({ session: 'p-2' }, 'Proxy timeouts has a question.', 5), { session: 'p-2', text: 'Proxy timeouts has a question.', at: 5 });
  const several = { session: null, from: [{ id: 'c-3', why: 'question' }, { id: 'o-1', why: 'done' }, { id: 'o-1', why: 'done' }] };
  assert.deepEqual(readLineOf(several, 'Lead monitor has a question, and Onboarding guide is done.', 5), { session: 'c-3', others: ['o-1'], text: 'Lead monitor has a question, and Onboarding guide is done.', at: 5 });
  assert.equal(readLineOf({ session: null, source: null }, 'Three updates.'), null, 'a fold line is about no session');
});

test('the asking end of a reply, word for word with its options', () => {
  const reply = 'I fixed the parser.\n\nQ3: Which file should it read first?\n- The config\n- The cache';
  assert.equal(askingPart(reply), 'Q3: Which file should it read first?\n- The config\n- The cache');
  assert.equal(askingPart('Done. The pull request is open.'), '');
  assert.ok(endsAsking(reply) && !endsAsking('All done.'));
});

test('an ask with no question mark: the reply\'s own last paragraph, for Waiting on you (#1710)', () => {
  const reply = 'The diagram is in docs/flow.svg.\n\nOnce you\'ve looked at it, say go and I\'ll start the pattern audit (step 3 of 10).\n\n---';
  assert.equal(askingPart(reply), '', 'no "?": not an asking part');
  assert.equal(lastPart(reply), 'Once you\'ve looked at it, say go and I\'ll start the pattern audit (step 3 of 10).');
  assert.equal(lastPart('Pick one:\n\n- Keep it\n- Drop it'), 'Pick one:\n- Keep it\n- Drop it');
});

test("the order Talk counts questions in: the order it last used, then lines read aloud (latest first), then what waits", () => {
  const asks = [OTHER, FORM, { id: 'o-1', questions: [{ q: 2, text: 'Ship it?' }] }];
  assert.deepEqual(questionOrder({ asks, lines: [{ session: 'c-3' }, { session: 'p-2' }], waiting: ['o-1'] }).map((a) => a.id), ['p-2', 'c-3', 'o-1']);
  assert.deepEqual(questionOrder({ asks, lines: [{ session: 'p-2' }], waiting: [], kept: ['o-1', 'c-3'] }).map((a) => a.id), ['o-1', 'c-3', 'p-2'], 'kept between answers');
  assert.deepEqual(questionOrder({ asks: [...asks, { id: 'x', questions: [] }] }).map((a) => a.id), ['c-3', 'p-2', 'o-1'], 'none asked: as given, without empties');
});

test('the packet lists every open question in that order, a card\'s too, and says when a question\'s words are missing', () => {
  const { packet } = buildPacket({
    heard: "What's the question?", now: 10000, sessions: SESSIONS, asks: [FORM, OTHER],
    lines: [{ session: 'o-1', others: ['p-2'], text: 'Proxy timeouts has a question, and Onboarding guide is done.', at: 9000 }],
    waiting: [{ id: 'p-2', why: 'question' }, { id: 'o-1', why: 'question' }],
    cards: [{ id: 'o-1', out: 'Started build 1493.', label: 'question' }],
  });
  assert.deepEqual(packet.questions, [{ session: 'S2', q: 4, text: 'Q4: Refresh in place, or rotate the token?', options: ['Refresh in place (Recommended)', 'Rotate'] }, { session: 'S3', text: 'Should the monitor skip weekends?' }]);
  assert.deepEqual(packet.waiting, [{ session: 'S2', why: 'question' }, { session: 'S1', why: 'question', noText: true }], 'an outcome never stands in for a question');
  assert.deepEqual(packet.lines[0].others, ['S2']);
  const prompt = interpretPrompt(packet);
  for (const want of ['Open questions, in the order Talk counts them ("the first question" is 1):', '1. S2 "Proxy timeouts" Q4: Q4: Refresh in place, or rotate the token? (options: Refresh in place (Recommended) | Rotate)',
    '2. S3 "Lead monitor" asks: Should the monitor skip weekends?', '- S1 "Onboarding guide": question (its words are not available here)', '- 1 s ago, S1 "Onboarding guide" (with S2 "Proxy timeouts"): ']) assert.ok(prompt.includes(want), want);
  const sys = interpretSystem();
  assert.match(sys, /"What's the question\?" is "say" with the open question of the session in the latest line read aloud/);
  assert.match(sys, /a card's outcome or Needs line is never a question/);
  const cardQ = buildPacket({ heard: 'x', sessions: SESSIONS, cards: [{ id: 'p-2', out: 'x', questions: [{ q: 9, text: 'Keep both?' }] }] }).packet;
  assert.deepEqual(cardQ.questions, [{ session: 'S2', q: 9, text: 'Keep both?' }], "a card's questions join the list");
});

test('"what\'s the question", "the second question": a fixed phrase, done here', () => {
  for (const [said, nth] of [["What's the question?", undefined], ['What is the first question?', 1], ['what is the second one', 2], ['Read the question.', undefined], ['And the third question?', 3]]) {
    const c = parse(said);
    assert.equal(c.kind, 'question', said);
    assert.equal(c.nth, nth, said);
    assert.equal(route(said, c).via, 'local', said);
  }
  assert.equal(parse('The second one.').kind, 'none', 'may pick an option: the interpreter has it');
  assert.equal(parse('What is the question about the bid?').kind, 'none');
  assert.deepEqual(questionWords('Proxy timeouts.', FORM.questions), ['Proxy timeouts asks Q4: Refresh in place, or rotate the token? Options: Refresh in place (Recommended); Rotate.']);
});

function fakePage({ asks = [FORM, OTHER], needs = {} } = {}) {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  globalThis.window = {};
  globalThis.addEventListener = () => {};
  const open = { id: 'o-1', title: 'Onboarding guide', client: 'd' }, other = { id: 'p-2', title: 'Proxy timeouts', client: 'd' }, far = { id: 'c-3', title: 'Lead monitor', client: 'n' };
  const out = { asked: [], opened: [] }, store = new Map();
  const page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => open, sessions: (all) => (all ? [open, other, far] : [open, other]), deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    desks: () => [{ id: 'd', name: 'Main', groups: [] }, { id: 'n', name: 'Northwind', groups: [] }],
    needOf: (id) => ({ needs: id in needs || id !== 'o-1', label: needs[id] || (id === 'o-1' ? '' : 'question') }),
    asks: () => asks, cards: () => [{ id: 'o-1', out: 'Said it started build 1493.', label: 'question' }],
    async open(id) { out.opened.push(id); }, async send() {}, async sendTo() {},
    async interpret(packet) { out.asked.push(packet); return { text: '{"do":"none","why":"?"}', ms: 1 }; },
    logTalk: () => {}, nextWaiting: () => ({ session: null }),
  };
  const talk = start(page);
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'off', lastAsked: null, readLines: [], talks: [], qOrder: null });
  talk.said.length = 0;
  const last = () => talk.said.at(-1)?.text;
  return { talk, out, last };
}

test('after a line about a session, "what\'s the question" reads its question word for word, with no model call', async () => {
  const { talk, out, last } = fakePage();
  talk.state.readLines.push({ session: 'c-3', text: 'Lead monitor has a question.', at: Date.now() - 60e3 }, { session: 'p-2', text: 'Proxy timeouts has a question.', at: Date.now() });
  await talk.heard("What's the question?");
  assert.equal(last(), 'Proxy timeouts asks Q4: Refresh in place, or rotate the token? Options: Refresh in place (Recommended); Rotate.');
  assert.equal(out.asked.length, 0);
  assert.equal(talk.state.lastAsked.id, 'p-2', 'a spoken answer goes there');
  // the order just used holds: the latest line's session first, the other desk's next
  await talk.heard('What is the first question?');
  assert.match(last(), /^Proxy timeouts asks Q4/);
  await talk.heard('What is the second question?');
  assert.equal(last(), 'Lead monitor asks: Should the monitor skip weekends?');
  talk.state.readLines.push({ session: 'c-3', text: 'Lead monitor has a question.', at: Date.now() });
  await talk.heard('What is the first question?');
  assert.match(last(), /^Proxy timeouts asks Q4/, 'the same between answers, though another line was read');
  await talk.heard('What is the third question?');
  assert.equal(last(), 'There are 2 open questions.');
});

test("a session waiting on a question whose words Docket lacks: said once, with an offer to open it", async () => {
  const { talk, out, last } = fakePage({ asks: [OTHER], needs: { 'o-1': 'question' } });
  talk.state.readLines.push({ session: 'o-1', text: 'Onboarding guide has a question.', at: Date.now() });
  await talk.heard("What's the question?");
  assert.equal(talk.state.pending.about, "Docket doesn't have the words of Onboarding guide's question here. Open it? Say yes or cancel.");
  assert.doesNotMatch(last(), /Lead monitor|build 1493/, 'no other session named first, no outcome read as the question');
  await talk.heard('Yes.');
  assert.deepEqual(out.opened, ['o-1']);
});

test('with no line to go by: the only open question, else the list in order, else why not', async () => {
  const one = fakePage({ asks: [OTHER] });
  await one.talk.heard("What's the question?");
  assert.equal(one.last(), 'Lead monitor asks: Should the monitor skip weekends?', 'a question on another desk is readable');
  const two = fakePage();
  await two.talk.heard('What are the questions?');
  assert.equal(two.last(), '2 sessions have questions: the first, Proxy timeouts; the second, Lead monitor. Say the first question, or the second.');
  await two.talk.heard('The second question.');
  assert.equal(two.last(), 'Lead monitor asks: Should the monitor skip weekends?');
  const none = fakePage({ asks: [] });
  await none.talk.heard("What's the question?");
  assert.equal(none.last(), '2 sessions wait on questions Docket has no words for here: Proxy timeouts, Lead monitor. Open one to read it.');
  const quiet = fakePage({ asks: [], needs: { 'p-2': 'merge', 'c-3': 'merge' } });
  await quiet.talk.heard("What's the question?");
  assert.equal(quiet.last(), 'No open questions.', 'an answered question is not open, and a merge is not a question');
});
