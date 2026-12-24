// Tests for the Listen interpreter (#1365, several actions and the Summary's cards since #1470): the context packet, the prompt made from it, the model's answer read back
// as an action, and each action carried out through talk.mjs's heard(), with the model call stubbed. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPacket, interpretPrompt, interpretSystem, readAction, readActions, risky, mergeWords, actionWords, ACTIONS, INTERPRET_MODEL, askSystem, askPrompt, askAnswer, ASK_WORDS, ASK_REPLY_CHARS } from '../talk-interpret.mjs';
import { cleanRow, rowWords, listenRow } from '../talk-log.mjs';
import { start } from '../talk.mjs';
import { spokenLines } from '../talk-grammar.mjs';

const SESSIONS = [{ id: 'o-1', title: 'Onboarding guide', desk: 'Main' }, { id: 'p-2', title: 'Proxy timeouts', desk: 'Main' }, { id: 'c-3', title: 'Costs for scheduled runs', desk: 'Northwind' }];

test('the packet: short session names, the lines read aloud, what waits, the last exchanges', () => {
  const { packet, refs } = buildPacket({
    heard: 'merge the read-aloud one', now: 10000, open: 'o-1', desk: 'Main', sessions: SESSIONS,
    lines: [{ session: 'p-2', text: 'Proxy timeouts wants to merge eleven fifty-seven.', at: 4000 }, { session: 'gone', text: 'x', at: 5000 }],
    waiting: [{ id: 'p-2', why: 'merge', pr: 1157 }, { id: 'c-3', why: 'question' }],
    talk: [{ said: 'open costs', did: 'Opened Costs for scheduled runs.' }],
    desks: [{ name: 'Main', groups: ['Docket'] }, { name: 'Northwind', groups: [] }],
  });
  assert.deepEqual(refs, { S1: 'o-1', S2: 'p-2', S3: 'c-3' });
  assert.equal(packet.open, 'S1');
  assert.deepEqual(packet.lines, [{ session: 'S2', text: 'Proxy timeouts wants to merge eleven fifty-seven.', ago: 6 }], 'a line about a session not listed is left out');
  assert.deepEqual(packet.waiting, [{ session: 'S2', why: 'merge', pr: 1157 }, { session: 'S3', why: 'question', noText: true }], 'a question with no words listed says so (#1497)');
  const prompt = interpretPrompt(packet);
  for (const want of ['Heard: "merge the read-aloud one"', 'Open session: S1 "Onboarding guide"', '- 6 s ago, S2 "Proxy timeouts": "Proxy timeouts wants to merge eleven fifty-seven."',
    '- S2 "Proxy timeouts": merge (pull request #1157)', '- "open costs" → Opened Costs for scheduled runs.', 'Desks: Main (groups: Docket); Northwind', '- S3 "Costs for scheduled runs" (Northwind)']) assert.ok(prompt.includes(want), want);
  assert.equal(INTERPRET_MODEL, 'claude-haiku-5-5');
});

test('the packet stays small, and keeps the sessions it names even past the list', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ id: `s${i}`, title: `Session ${i}`, desk: 'Main' }));
  const { packet, refs } = buildPacket({ heard: 'x'.repeat(2000), sessions: many, open: 's199', lines: Array.from({ length: 9 }, (_, i) => ({ session: 's1', text: `line ${i}`, at: 0 })) });
  assert.equal(packet.sessions.length, 81);
  assert.equal(refs[packet.open], 's199');
  assert.equal(packet.lines.length, 5);
  assert.ok(packet.heard.length <= 500);
  assert.ok(interpretPrompt({ heard: 7, sessions: 'no', lines: [null] }).startsWith('Heard: ""'), 'a packet from the page is checked again');
});

test('the answer read back as an action; anything else is "none" with a reason', () => {
  const refs = { S1: 'o-1', S2: 'p-2' };
  assert.deepEqual(readAction('{"do":"merge","session":"S2","pr":1157}', refs), { do: 'merge', id: 'p-2', pr: 1157 });
  assert.deepEqual(readAction('Sure: {"do":"send","session":"s1","text":"Rerun it."}', refs), { do: 'send', id: 'o-1', text: 'Rerun it.' });
  assert.deepEqual(readAction('{"do":"answer","session":"S2","q":7,"text":"the second one"}', refs), { do: 'answer', id: 'p-2', q: 7, text: 'the second one' });
  assert.deepEqual(readAction('{"do":"new","desk":"Northwind","group":"","title":"Quote form","text":"Fix the quote form"}', refs), { do: 'new', desk: 'Northwind', group: '', title: 'Quote form', text: 'Fix the quote form' });
  assert.equal(readAction('{"do":"pilot","desk":"Main","on":false}', refs).do, 'none', 'no autopilot action any more (#1423)');
  assert.deepEqual(readAction('{"do":"none","why":"Which session?"}', refs), { do: 'none', why: 'Which session?' });
  assert.equal(readAction('{"do":"archive","session":"S9"}', refs).why, 'That session is not listed.');
  assert.equal(readAction('{"do":"archive"}', refs).why, 'Not sure which session you mean.');
  assert.equal(readAction('{"do":"send","session":"S1","text":""}', refs).do, 'none');
  assert.equal(readAction('{"do":"delete everything"}', refs).do, 'none');
  assert.equal(readAction('no json here', refs).do, 'none');
  assert.ok(ACTIONS.every((k) => typeof actionWords({ do: k, q: 1, desk: 'Main', on: true }) === 'string'));
});

test('each decision is a talk log row: heard, action, target, ms', () => {
  const row = cleanRow(listenRow({ at: 0, heard: 'merge the read-aloud one', action: 'merge #1157 in', target: 'Proxy timeouts', ms: 1234.4 }));
  assert.deepEqual(row, { at: '1970-01-01T00:00:00.000Z', event: 'listen', heard: 'merge the read-aloud one', action: 'merge #1157 in', target: 'Proxy timeouts', ms: 1234 });
  assert.equal(rowWords(row), 'Listen: "merge the read-aloud one" → merge #1157 in · Proxy timeouts · 1.2 s');
  assert.equal(cleanRow({ event: 'listen', at: 'nope' }), null);
});

// ---------- carried out through heard() ----------
function fakePage(store, answer) {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  globalThis.window = {};
  globalThis.addEventListener = () => {};
  const open = { id: 'o-1', title: 'Onboarding guide', client: 'd' }, other = { id: 'p-2', title: 'Proxy timeouts', client: 'd' }, costs = { id: 'c-3', title: 'Costs for scheduled runs', client: 'n' };
  const out = { sent: [], sentTo: [], merged: [], archived: [], logged: [], asked: [] };
  const page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => open, sessions: (all) => (all ? [open, other, costs] : [open, other]), deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    desks: () => [{ id: 'd', name: 'Main', groups: [] }, { id: 'n', name: 'Northwind', groups: [] }],
    needOf: (id) => ({ pr: id === 'p-2' ? 1157 : null, needs: id !== 'o-1', label: id === 'p-2' ? 'merge' : 'question' }), mergeState: () => 'ok',
    async mergeIn(t, n) { out.merged.push([t.id, n]); },
    boxText: '', box(t) { if (t !== undefined) this.boxText = t; return this.boxText; },
    async send(t) { out.sent.push(t); }, async sendTo(t, text) { out.sentTo.push([t.id, text]); }, async archive(id) { out.archived.push(id); },
    async interpret(packet) { out.asked.push(packet); const a = typeof answer === 'function' ? answer(packet) : answer; if (a instanceof Error) throw a; return { text: a, ms: 900 }; },
    logTalk: (row) => out.logged.push(row), nextWaiting: () => ({ session: null }),
  };
  const talk = start(page);
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'off', lastAsked: null, readLines: [], talks: [] });
  return { page, talk, ...out, out };
}

test('"merge the read-aloud one": the interpreter picks the session read aloud, and the merge asks first', async () => {
  const { talk, merged, sent, sentTo, logged, asked } = fakePage(new Map(), '{"do":"merge","session":"S2"}');
  talk.state.readLines.push({ session: 'p-2', text: 'Proxy timeouts wants to merge eleven fifty-seven.', at: Date.now() });
  await talk.heard('Merge the read-aloud one.');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].lines[0].session, 'S2');
  assert.match(talk.state.pending.about, /^Merge #1157 in Proxy timeouts\? Say yes or cancel\.$/);
  await talk.heard('Yes.');
  assert.deepEqual(merged, [['p-2', 1157]]);
  assert.deepEqual([sent, sentTo], [[], []]);
  assert.equal(logged[0].event, 'listen');
  assert.deepEqual([logged[0].heard, logged[0].action, logged[0].target], ['Merge the read-aloud one.', 'merge in', 'Proxy timeouts']);
  assert.equal(asked.length, 1, '"yes" is a fixed phrase: no model call');
});

test('"tell the costs session to rerun it" goes to that session, on another desk, as a message', async () => {
  const { talk, sentTo } = fakePage(new Map([['talk:readback', 'now']]), '{"do":"send","session":"S3","text":"Rerun it."}');
  await talk.heard('Tell the costs session to rerun it.');
  assert.deepEqual(sentTo, [['c-3', 'Rerun it.']]);
});

test('"no, the other one" has the last exchange in its packet', async () => {
  let n = 0;
  const { talk, asked, out } = fakePage(new Map([['talk:readback', 'now']]), () => (n++ ? '{"do":"send","session":"S3","text":"Rerun it."}' : '{"do":"send","session":"S2","text":"Rerun it."}'));
  await talk.heard('Rerun it there.');
  await talk.heard('No, the other one.');
  assert.equal(asked[1].talk.length, 1);
  assert.equal(asked[1].talk[0].said, 'Rerun it there.');
  assert.deepEqual(out.sentTo.map(([id]) => id), ['p-2', 'c-3']);
});

test('an answer, archive and a reason when it did not understand', async () => {
  const { talk, archived, out } = fakePage(new Map([['talk:readback', 'now']]), (p) => (/second/.test(p.heard) ? '{"do":"answer","session":"S2","q":3,"text":"the second option"}'
    : /close out/i.test(p.heard) ? '{"do":"archive","session":"S3"}' : '{"do":"none","why":"Not sure which session you mean."}'));
  await talk.heard('For the proxy one, go with the second option.');
  assert.deepEqual(out.sentTo, [['p-2', 'Q3 the second option']]);
  await talk.heard('Close out the costs work.');
  assert.match(talk.state.pending.about, /^Archive Costs for scheduled runs\? Say yes or cancel\.$/);
  await talk.heard('Yes.');
  assert.deepEqual(archived, ['c-3']);
  await talk.heard('Do the thing with the stuff.');
  assert.equal(talk.state.pending, null);
  assert.deepEqual([out.sent, out.sentTo.length], [[], 1], 'nothing goes to the open session just because nothing matched');
});

test('fixed phrases and "tell it" never call the model; off, or a failed call, sends as before', async () => {
  const { talk, asked, out } = fakePage(new Map([['talk:readback', 'now']]), new Error('offline'));
  await talk.heard('Next waiting.');
  await talk.heard('Tell it to use the second option.');
  assert.equal(asked.length, 0);
  assert.deepEqual(out.sent, ['To use the second option.']);
  await talk.heard('Rerun the tests please.');
  assert.equal(asked.length, 1);
  assert.deepEqual(out.sent.at(-1), 'Rerun the tests please.', 'the call failed: the open session gets it, as before');
  assert.match(out.logged.at(-1).why, /interpreter failed: offline/);
  const off = fakePage(new Map([['talk:readback', 'now'], ['talk:interpret', false]]), '{"do":"none","why":"x"}');
  await off.talk.heard('Rerun the tests please.');
  assert.deepEqual([off.asked.length, off.sent], [0, ['Rerun the tests please.']]);
});

// ---------- several actions in one message, the Summary's cards, the drawer's thread (#1470) ----------
test('the answer read back as a list: in order, the same one once, merge words wait for a yes', () => {
  const refs = { S1: 'o-1', S2: 'p-2', S3: 'c-3' };
  const list = readActions('{"actions":[{"do":"answer","session":"S2","q":12,"text":"Refresh in place"},{"do":"send","session":"S1","text":"Ship it."},{"do":"archive","session":"S3"},{"do":"archive","session":"S3"}]}', refs);
  assert.deepEqual(list, [{ do: 'answer', id: 'p-2', q: 12, text: 'Refresh in place' }, { do: 'send', id: 'o-1', text: 'Ship it.' }, { do: 'archive', id: 'c-3' }]);
  assert.deepEqual(readActions('[{"do":"open","session":"S1"}]', refs), [{ do: 'open', id: 'o-1' }], 'a bare list');
  assert.deepEqual(readActions('{"do":"open","session":"S1"}', refs), [{ do: 'open', id: 'o-1' }], 'one action alone, as before');
  assert.deepEqual(readActions('nothing', refs), [{ do: 'none', why: "Didn't understand that." }]);
  assert.equal(readActions('{"actions":[]}', refs)[0].do, 'none');
  assert.equal(readAction('{"actions":[{"do":"send","session":"S1","text":"go"}]}', refs).text, 'go');
  assert.equal(readActions('{"actions":[{"do":"send","session":"S1","text":"Merge it now."}]}', refs)[0].stop, 'merge');
  assert.equal(readActions('{"actions":[{"do":"send","session":"S1","text":"Don\'t merge yet."}]}', refs)[0].stop, undefined);
  assert.equal(readActions('{"actions":[{"do":"send","session":"S1","text":"Delete the old branch.","stop":"delete"}]}', refs)[0].stop, 'delete');
  assert.deepEqual(readActions('{"actions":[{"do":"say","text":"Two things wait: Q12 and a merge."}]}', refs), [{ do: 'say', text: 'Two things wait: Q12 and a merge.' }]);
  assert.ok(['merge', 'interrupt', 'archive', 'new'].every((k) => risky({ do: k })) && !risky({ do: 'send' }) && risky({ do: 'send', stop: 'merge' }) && !risky({ do: 'open' }));
  assert.ok(mergeWords('squash merge it') && !mergeWords('after it merges, ping me'));
});

test("the packet carries the Summary's cards: outcome, needs, open questions with options, pull requests", () => {
  const { packet } = buildPacket({ heard: 'Q12 refresh in place', sessions: SESSIONS, cards: [
    { id: 'p-2', out: 'Found two ways to refresh the token.', needs: 'Pick one', label: 'question', questions: [{ q: 12, text: 'Refresh in place, or rotate?', options: ['Refresh in place', 'Rotate'] }], prs: [] },
    { id: 'c-3', out: 'Draft 2 is done.', label: 'merge', prs: [{ number: 41, state: 'open', checks: 'pass' }] },
    { id: 'gone', out: 'x' }] });
  assert.equal(packet.cards.length, 2, 'a card for a session not listed is left out');
  const prompt = interpretPrompt(packet);
  for (const want of ['Summary cards (what each session last did and needs), oldest first:', '- S2 "Proxy timeouts": Found two ways to refresh the token. Needs: Pick one',
    '1. S2 "Proxy timeouts" Q12: Refresh in place, or rotate? (options: Refresh in place | Rotate)', '  - pull request #41: open, checks pass']) assert.ok(prompt.includes(want), want);
  const sys = interpretSystem(['merging a pull request', 'spending or moving money']);
  assert.match(sys, /\{"actions":\[\.\.\.\]\}/);
  assert.match(sys, /Never guess\./);
  assert.match(sys, /never decided by you: merging a pull request; spending or moving money\./);
});

test('"Q12 refresh in place, ship the onboarding one, close the costs work": one read-back, done in order after a yes', async () => {
  const { talk, out } = fakePage(new Map([['talk:readback', 'now']]), '{"actions":[{"do":"answer","session":"S2","q":12,"text":"Refresh in place"},{"do":"send","session":"S1","text":"Ship it."},{"do":"archive","session":"S3"}]}');
  talk.state.thread = [];
  await talk.heard('Q12 refresh in place, ship the onboarding one, close the costs work.');
  assert.match(talk.state.pending.about, /^3 things: answer Q12 in Proxy timeouts "Refresh in place" · send Onboarding guide "Ship it\." · archive Costs for scheduled runs\? Say yes or cancel\.$/);
  assert.equal(talk.state.pending.yes, 'Do all 3');
  assert.deepEqual([out.sent, out.sentTo, out.archived], [[], [], []], 'nothing is done before the yes, though the setting sends at once: the list has an archive');
  await talk.heard('Yes.');
  assert.deepEqual(out.sentTo, [['p-2', 'Q12 Refresh in place']]);
  assert.deepEqual(out.sent, ['Ship it.'], 'the open session gets its message as if typed');
  assert.deepEqual(out.archived, ['c-3']);
  assert.equal(out.logged.find((r) => r.event === 'listen').action, 'answer Q12 in · send to · archive');
  assert.deepEqual(talk.state.thread.map((x) => x.said), ['Q12 refresh in place, ship the onboarding one, close the costs work.', 'Yes.'], "the drawer's thread");
});

test('a list of messages only goes as "When I speak a message" says; an unclear part asks back and waits', async () => {
  const now = fakePage(new Map([['talk:readback', 'now']]), '{"actions":[{"do":"send","session":"S2","text":"Rerun it."},{"do":"send","session":"S3","text":"Ship it."}]}');
  await now.talk.heard('Rerun the proxy one and ship the costs one.');
  assert.equal(now.talk.state.pending, null);
  assert.deepEqual(now.out.sentTo, [['p-2', 'Rerun it.'], ['c-3', 'Ship it.']]);
  const unsure = fakePage(new Map([['talk:readback', 'now']]), '{"actions":[{"do":"send","session":"S2","text":"Rerun it."},{"do":"none","why":"Which bid one?"}]}');
  await unsure.talk.heard('Rerun the proxy one and ship the bid one.');
  assert.match(unsure.talk.state.pending.about, /^send Proxy timeouts "Rerun it\."\? Which bid one\? Say yes or cancel\.$/);
  assert.deepEqual(unsure.out.sentTo, [], 'never sent on a guess');
  const ask = fakePage(new Map([['talk:readback', 'now']]), '{"actions":[{"do":"none","why":"Which bid one?"}]}');
  await ask.talk.heard('Ship the bid one.');
  assert.equal(ask.talk.state.pending, null);
  assert.deepEqual([ask.out.sent, ask.out.sentTo], [[], []]);
});

test('words asking a session for something always yours wait for send, whatever the setting', async () => {
  const { talk, out } = fakePage(new Map([['talk:readback', 'now']]), '{"actions":[{"do":"send","session":"S2","text":"Merge it."}]}');
  await talk.heard('Tell the proxy one to merge it.');
  assert.match(talk.state.pending.about, /^Send to Proxy timeouts: "Merge it\."\? Say send or cancel\.$/);
  assert.deepEqual(out.sentTo, []);
  await talk.heard('Send.');
  assert.deepEqual(out.sentTo, [['p-2', 'Merge it.']]);
});

// ---------- asking about a session, and reading one, by voice (#1672) ----------
const T3_REPLY = `Compared Docket with T3 on the five areas.

Docket is ahead on desks and voice; T3 is ahead on plan review, where it shows each task's diff inline.

**Q4** Should I draft an issue for inline diffs?

- Desks: Docket
- Voice: Docket
- Plan review: T3`;

test('ask and read: read back as actions on a session, never risky, with words for the talk log', () => {
  const refs = { S3: 'c-3' };
  assert.ok(ACTIONS.includes('ask') && ACTIONS.includes('read'));
  assert.deepEqual(readAction('{"do":"ask","session":"S3","text":"What did it find?"}', refs), { do: 'ask', id: 'c-3', text: 'What did it find?' });
  assert.deepEqual(readAction('{"do":"read","session":"S3"}', refs), { do: 'read', id: 'c-3' });
  assert.equal(readAction('{"do":"ask","session":"S3","text":""}', refs).do, 'none', 'no question: asks back');
  assert.equal(readAction('{"do":"ask","text":"What did it say?"}', refs).do, 'none', 'never a guessed session');
  assert.equal(risky({ do: 'ask', id: 'c-3', text: 'x' }) || risky({ do: 'read', id: 'c-3' }), false);
  assert.equal(actionWords({ do: 'ask' }, 'Costs'), 'ask about Costs');
  assert.equal(actionWords({ do: 'read' }, 'Costs'), 'read Costs');
  const sys = interpretSystem();
  assert.match(sys, /"do":"ask","session":"S3"/);
  assert.match(sys, /"do":"read","session":"S3"/);
  assert.match(sys, /latest reply without waking it/);
});

test('the ask prompt: the title, the question as heard, and the reply, a long one cut in the middle', () => {
  const p = askPrompt({ title: 'Compare Docket with T3', question: 'What did it say about plan review?', reply: T3_REPLY });
  assert.match(p, /^Session: "Compare Docket with T3"\nQuestion: "What did it say about plan review\?"\nIts latest reply:\nCompared Docket/);
  const long = askPrompt({ title: 'x', question: 'y', reply: `START ${'a'.repeat(ASK_REPLY_CHARS * 2)} END` });
  assert.ok(long.includes('START') && long.includes('END') && long.includes('[…]') && long.length < ASK_REPLY_CHARS + 200);
  assert.match(askPrompt({ title: 'x', question: 'y' }), /\(no reply yet\)$/);
  assert.match(askSystem(), new RegExp(`at most ${ASK_WORDS} words`));
  assert.match(askSystem(), /never end with a question/i);
  // the answer as said: plain, and never much over ASK_WORDS words
  assert.equal(askAnswer('**T3** is ahead on `plan review`.'), 'T3 is ahead on plan review.');
  const said = askAnswer(`${'word '.repeat(30)}ends here. ${'more '.repeat(40)}`);
  assert.ok(said.endsWith('ends here.') && said.split(' ').length <= ASK_WORDS, said);
});

test('"what did the T3 one say about plan review?": answered from its reply, fetched without opening or sending', async () => {
  const { talk, page, out } = fakePage(new Map(), '{"actions":[{"do":"ask","session":"S3","text":"What did it say about plan review?"}]}');
  const fetched = [], asks = [];
  page.replyOf = async (id, desk) => { fetched.push([id, desk]); return T3_REPLY; };
  page.askAbout = async (b) => { asks.push(b); return { text: 'T3 is ahead on plan review: it shows each task\'s diff inline.', ms: 800 }; };
  page.open = async () => { throw new Error('never opened'); };
  const was = talk.said.length;
  await talk.heard('What did the costs one say about plan review?');
  assert.deepEqual(fetched, [['c-3', 'n']]);
  assert.deepEqual(asks, [{ title: 'Costs for scheduled runs', question: 'What did it say about plan review?', reply: T3_REPLY }]);
  assert.deepEqual([out.sent, out.sentTo], [[], []], 'the session is sent nothing');
  assert.deepEqual(talk.said.slice(was).map((x) => x.text), ["T3 is ahead on plan review: it shows each task's diff inline."]);
  assert.ok(out.logged.some((r) => /^answered: T3 is ahead/.test(r.action)));
  // no reply yet: says so, and asks no model
  page.replyOf = async () => '';
  await talk.heard('What did the costs one say?');
  assert.equal(asks.length, 1);
  assert.equal(talk.said.at(-1).text, 'Costs for scheduled runs has no reply yet.');
});

test('"read the costs one": its first paragraph and questions only, then "more" a part at a time', async () => {
  const { talk, page, out } = fakePage(new Map([['talk:readLevel', 'replies']]), '{"actions":[{"do":"read","session":"S3"}]}');
  const long = `${T3_REPLY}\n\n${Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'detail words here. '.repeat(8)}`).join('\n\n')}`;
  page.replyOf = async () => long;
  await null; talk.setLevel('replies'); // after the test copy's start turns it off
  await talk.heard('Read me what the costs one found.');
  const first = talk.said.at(-1).text;
  assert.match(first, /^Costs for scheduled runs\. Compared Docket with T3 on the five areas\. Q4 Should I draft an issue for inline diffs\? Say more for the rest\.$/);
  assert.deepEqual([out.sent, out.sentTo], [[], []]);
  const left = talk.state.reading.rest.length;
  await talk.heard('More.');
  assert.ok(talk.state.reading.rest.length > 0 && talk.state.reading.rest.length < left, 'one part, not the rest');
  assert.match(talk.said.at(-1).text, /Say more for the rest\.$/);
  for (let i = 0; i < 20 && talk.state.reading.rest.length; i++) await talk.heard('More.');
  assert.doesNotMatch(talk.said.at(-1).text, /Say more/);
  await talk.heard('More.');
  assert.equal(talk.said.at(-1).text, 'That is all.');
  // the fixed phrase, with no model call
  const fixed = fakePage(new Map(), () => { throw new Error('no model call'); });
  fixed.page.replyOf = async () => T3_REPLY;
  await null; fixed.talk.setLevel('replies');
  await fixed.talk.heard('Read costs for scheduled runs.');
  assert.equal(fixed.out.asked.length, 0);
  assert.match(fixed.talk.said.at(-1).text, /^Costs for scheduled runs\. Compared Docket/);
});

test('a Deep summary you pressed on a parent whose sessions still work gets "summary ready", open or not; one you did not start keeps today\'s rules', async () => {
  const parent = { said: 'reply', label: 'reply', turnLabel: 'reply', needs: true, needsTurn: true, kidsWorking: 2, turnNeeds: 'nothing', outcome: 'Summed up the three comparisons' };
  const run = async (level, mark, id = 'o-1') => {
    const { talk, page } = fakePage(new Map());
    page.needOf = () => ({ ...parent });
    page.parentOf = (x) => (x === 'p-2' ? 'o-1' : null);
    await null; talk.setLevel(level); talk.state.locked = true;
    if (mark) talk.userTurn(id, mark);
    if (id === 'o-1') talk.turnEnded(id); else talk.settled({ id, title: 'Proxy timeouts', client: 'd' });
    const items = [...talk.state.lines.items];
    clearTimeout(talk.state.lines.timer); talk.state.lines = { items: [], timer: null, doneAt: 0 };
    return { items, talk };
  };
  // before #1672 (and still, for a turn you did not start): held back as kids, nothing said
  assert.deepEqual((await run('done')).items, []);
  // pressed: said, though its sessions still work and you are looking at it
  const open = (await run('done', 'summary')).items;
  assert.equal(open.length, 1);
  assert.equal(open[0].asked, 'summary');
  assert.deepEqual(spokenLines(open, { level: 'done', fixes: true, now: 1e6 }).parts, ['Onboarding guide: summary ready.']);
  // at When something needs me too: you asked for it
  const low = (await run('needs', 'summary')).items;
  assert.deepEqual(spokenLines(low, { level: 'needs', fixes: true, now: 1e6 }).parts, ['Onboarding guide: summary ready.']);
  // a session not open, whose parent is open (held back as 'parent' before): its line, a message you sent
  const child = (await run('done', 'message', 'p-2')).items;
  assert.equal(child.length, 1);
  assert.deepEqual(spokenLines(child, { level: 'done', fixes: true, now: 1e6, doneAt: 1e6 - 1000 }).parts, ['Proxy timeouts is not done yet.'], 'not quieted by a done line just said; its sessions still work, so not "done" (#1726)');
  // a message you sent, its turn over while Docket waits for a pull request's checks: not done yet, and what it waits for (#1726)
  {
    const { talk, page } = fakePage(new Map());
    page.needOf = () => ({ said: 'reply', label: 'reply', turnLabel: 'reply', kidsWorking: 1, kids: 0, waits: ['pull request #1725 checks to finish'], turnNeeds: 'nothing', outcome: 'Fixed the failing check' });
    await null; talk.setLevel('done'); talk.state.locked = true;
    talk.userTurn('o-1', 'message'); talk.turnEnded('o-1');
    const items = [...talk.state.lines.items];
    clearTimeout(talk.state.lines.timer); talk.state.lines = { items: [], timer: null, doneAt: 0 };
    assert.equal(items[0]?.why, 'later');
    assert.deepEqual(spokenLines(items, { level: 'done', fixes: true, now: 1e6 }).parts, ['Onboarding guide is not done yet', '⁠pause 150', 'Docket is waiting for pull request #1725 checks to finish.']);
  }
  // the mark is used once: the next turn keeps today's rules
  const { talk } = await run('done', 'summary');
  talk.turnEnded('o-1');
  assert.deepEqual(talk.state.lines.items, []);
});
