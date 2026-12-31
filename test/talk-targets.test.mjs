// Tests for where Listen sends what it hears (#1364): the session a line was just read aloud about, and "merge"
// in any session waiting on one; and (#1371) the one pipeline push-to-talk and hands-free share: a desk named anywhere,
// new sessions with their first message, archive and interrupt by name. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../talk.mjs';

// The page talk mode runs in, as little of it as these tests need (as in talk-readback.test.mjs): two sessions, the
// first open, the second waiting to merge #1357.
function fakePage(store, more = {}) {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  globalThis.window = {};
  globalThis.addEventListener = () => {};
  const open = { id: 'o', title: 'Onboarding guide', client: 'd' }, other = { id: 'p', title: 'Proxy timeouts', client: 'd' };
  const sent = [], sentTo = [], merged = [], drafts = [], archived = [], stopped = [], page = {
    store: { get: (k, d) => (store.has(k) ? store.get(k) : d), set: (k, v) => store.set(k, v) },
    talkKey: ['ControlRight', 'Right Ctrl'], testCopy: true, tip: () => '', tipText: () => '', replies: () => [], lastReply: () => '',
    current: () => open, sessions: () => [open, other], desks: () => [], deskId: () => 'd', deskName: () => 'Main', draftGroup: () => null,
    needOf: (id) => ({ pr: id === 'p' ? 1357 : null }), mergeState: () => 'ok',
    async mergeIn(t, n) { merged.push([t.id, n]); },
    boxText: '', box(t) { if (t !== undefined) this.boxText = t; return this.boxText; },
    async send(t) { sent.push(t); }, async sendTo(t, text) { sentTo.push([t.id, text]); },
    async startDraft(d) { drafts.push(d); if (d.text) this.boxText = d.text; }, async archive(id) { archived.push(id); },
    isWorking: (id) => id === 'p', async interrupt(id, desk) { stopped.push([id, desk]); },
    ...more,
  };
  const talk = start(page);
  Object.assign(talk.state, { pending: null, lastHeard: '', listen: false, level: 'off', lastAsked: null });
  return { page, sent, sentTo, merged, drafts, archived, stopped, talk };
}

test('after "Proxy timeouts wants to merge #1357" is read aloud, "merge" with another session open merges #1357 there', async () => {
  const { sent, sentTo, merged, talk } = fakePage(new Map());
  talk.state.lastAsked = { id: 'p', at: Date.now(), open: 'o' };
  await talk.heard('Merge.');
  assert.match(talk.state.pending.about, /^Merge #1357 in Proxy timeouts\? Say yes or cancel\.$/);
  await talk.heard('Yes.');
  assert.deepEqual(merged, [['p', 1357]]);
  assert.deepEqual([sent, sentTo], [[], []]);
  await talk.heard('Merge 1357');
  assert.match(talk.state.pending.about, /^Merge #1357 in Proxy timeouts/, 'by its number, read aloud or not');
  await talk.heard('Cancel.');
  await talk.heard('Merge 99');
  assert.equal(talk.state.pending, null, 'no session waits on #99');
  assert.equal(merged.length, 1);
});

test('"merge 1478" finds the session owning #1478 without a merge ask, and a conflict sends it merge (#1493)', async () => {
  const owns = (id, n) => id === 'o' && Number(n) === 1478;
  const { sent, sentTo, merged, talk } = fakePage(new Map(), { ownsPr: owns, mergeState: (id, n) => (owns(id, n) ? 'conflict' : id === 'p' ? 'ok' : 'gone') });
  await talk.heard('Merge 1478');
  assert.equal(talk.state.pending.about, '#1478 has a conflict. Send merge to Onboarding guide? It brings in master first. Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(sentTo, [['o', 'merge']]);
  assert.deepEqual([sent, merged], [[], []], 'sent as a message, not merged');
  await talk.heard('Merge 99');
  assert.equal(talk.state.pending, null, 'no session owns #99');
  assert.equal(sentTo.length, 1);
  await talk.heard('Merge.');
  assert.match(talk.state.pending.about, /^Merge #1357 in Proxy timeouts\?/, 'plain merge: the session asking, as before');
});

test('"merge 1478" with failing checks sends merge too, and one that merges plainly still merges (#1493)', async () => {
  let how = 'checks';
  const { sentTo, merged, talk } = fakePage(new Map(), { ownsPr: (id, n) => id === 'o' && Number(n) === 1478, mergeState: () => how });
  await talk.heard('Merge 1478');
  assert.equal(talk.state.pending.about, '#1478 has failing checks. Send merge to Onboarding guide? It fixes its checks first. Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(sentTo, [['o', 'merge']]);
  how = 'ok';
  await talk.heard('Merge 1478');
  assert.match(talk.state.pending.about, /^Merge #1478 in Onboarding guide\?/);
  await talk.heard('Yes.');
  assert.deepEqual(merged, [['o', 1478]]);
});

test('a message that names no session goes to the one just read aloud, then to the open one once that is old', async () => {
  const { page, sent, sentTo, talk } = fakePage(new Map([['talk:readback', 'ask']]));
  talk.state.lastAsked = { id: 'p', at: Date.now(), open: 'o' };
  await talk.heard('Use the second option.');
  assert.equal(talk.state.pending.about, 'Send to Proxy timeouts: "Use the second option."? Say send or cancel.');
  assert.equal(page.box(), '', 'another session: the typing box of the open one stays as it was');
  await talk.heard('Send.');
  assert.deepEqual(sentTo, [['p', 'Use the second option.']]);
  await talk.heard('Q3 yes');
  await talk.heard('Yes.');
  assert.deepEqual(sentTo.at(-1), ['p', 'Q3 yes'], 'an answer to a question goes there too');

  talk.state.lastAsked.at = Date.now() - 10 * 60e3;
  await talk.heard('Run the tests.');
  assert.equal(talk.state.pending.about, 'Send to Onboarding guide: "Run the tests."? Say send or cancel.', 'the read-back names the open session');
  assert.equal(page.box(), 'Run the tests.');
  await talk.heard('Send.');
  assert.deepEqual(sent, ['Run the tests.']);
});

test('opening another session after the line was read aloud does not end it: the reply goes where it was read (#1645)', async () => {
  const { talk } = fakePage(new Map([['talk:readback', 'ask']]));
  talk.state.lastAsked = { id: 'p', at: Date.now() }; // read aloud while another session was open
  await talk.heard('Use the second option.');
  assert.match(talk.state.pending.about, /^Send to Proxy timeouts:/);
});
test('after a quiet while the talk ends: the open session again (#1645)', async () => {
  const { talk } = fakePage(new Map([['talk:readback', 'ask']]));
  talk.state.lastAsked = { id: 'p', at: Date.now() - 10 * 60e3 };
  await talk.heard('Use the second option.');
  assert.match(talk.state.pending.about, /^Send to Onboarding guide:/);
});

// ---------- one pipeline (#1371) ----------
const DESKS = [{ id: 'd', name: 'Main', groups: [] }, { id: 'a', name: 'Contoso', groups: [{ id: 'g1', name: 'Sales' }, { id: 'g2', name: 'Docket' }] }];
const hidden = { id: 'h', title: 'Hidden desks: one global mute for alerts and messages', client: 'd' };
const withHidden = (store) => {
  const open = { id: 'o', title: 'Onboarding guide', client: 'd' }, other = { id: 'p', title: 'Proxy timeouts', client: 'd' };
  return fakePage(store, { desks: () => DESKS, sessions: () => [open, other, hidden] });
};

test('"Archive hidden desks" right after a line about that session archives it, never sends it as a message', async () => {
  const { sent, sentTo, archived, talk } = withHidden(new Map());
  talk.state.lastAsked = { id: 'h', at: Date.now(), open: 'o' };
  await talk.heard('Archive hidden desks.');
  assert.equal(talk.state.pending.about, 'Archive Hidden desks: one global mute for alerts and messages? Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(archived, ['h']);
  assert.deepEqual([sent, sentTo], [[], []]);
});

test('archive with no name: the session just read aloud, else the open one; a name that fits nothing says so', async () => {
  const { sent, sentTo, archived, talk } = withHidden(new Map());
  talk.state.lastAsked = { id: 'h', at: Date.now(), open: 'o' };
  await talk.heard('Archive that one.');
  assert.match(talk.state.pending.about, /^Archive Hidden desks/);
  await talk.heard('Cancel.');
  talk.state.lastAsked = null;
  await talk.heard('Archive it.');
  assert.match(talk.state.pending.about, /^Archive Onboarding guide\?/);
  await talk.heard('Cancel.');
  await talk.heard('Archive quarterly taxes');
  assert.equal(talk.state.pending, null, 'nothing fits: nothing waits');
  assert.deepEqual([archived, sent, sentTo], [[], [], []], 'and nothing went as a message');
  await talk.heard('Close the dialog first.');
  assert.deepEqual(talk.state.pending?.filled, 'Close the dialog first.', '"close" with no session name is work for the session');
});

test('interrupt by name stops that session; with none, the working one just read aloud', async () => {
  const { stopped, sent, talk } = withHidden(new Map());
  await talk.heard('Interrupt proxy timeouts.');
  assert.equal(talk.state.pending.about, 'Stop Proxy timeouts? Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(stopped, [['p', 'd']]);
  await talk.heard('Stop the onboarding guide session');
  assert.equal(talk.state.pending, null, 'not working: said so, nothing waits');
  talk.state.lastAsked = { id: 'p', at: Date.now(), open: 'o' };
  await talk.heard('Stop the session.');
  assert.match(talk.state.pending.about, /^Stop Proxy timeouts\?/);
  assert.deepEqual(sent, []);
});

test('"Contoso, new session about X" and "start a session in Contoso in the sales group to do X" start it there, with X', async () => {
  const { drafts, sent, talk } = withHidden(new Map());
  await talk.heard('Contoso, new session about the quote form.');
  assert.equal(talk.state.pending.about, 'New session in Contoso called "The quote form": "The quote form."? Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(drafts.at(-1), { desk: 'a', group: undefined, title: 'The quote form' });
  assert.deepEqual(sent, ['The quote form.']);
  await talk.heard('Start a session in Contoso in the sales group to fix the quote form');
  assert.equal(talk.state.pending.about, 'New session in Contoso, group Sales: "Fix the quote form"? Say yes or cancel.');
  await talk.heard('Yes.');
  assert.deepEqual(drafts.at(-1), { desk: 'a', group: 'g1', title: '' });
  assert.equal(sent.at(-1), 'Fix the quote form');
  await talk.heard('New session in the Docket group to file an issue.');
  assert.match(talk.state.pending.about, /^New session in Contoso, group Docket: /, 'a group on another desk, with no desk said');
  await talk.heard('Cancel.');
  await talk.heard('New session in Northwind to do it');
  assert.equal(talk.state.pending, null, 'no such desk: said so');
});

test('the same sentence does the same thing from the key, with "Docket" first, and after a wake', async () => {
  const { merged, talk } = withHidden(new Map());
  const done = [];
  talk.state.lastAsked = { id: 'p', at: Date.now(), open: 'o' };
  await talk.heard('Docket, merge.');
  assert.match(talk.state.pending.about, /^Merge #1357 in Proxy timeouts/);
  await talk.heard('Yes.');
  await talk.heard('Merge.', {}, { compare: false, method: 'a', done: (out, to) => done.push([out, to]) });
  assert.match(talk.state.pending.about, /^Merge #1357 in Proxy timeouts/, 'after a wake: the same question');
  await talk.heard('Yes.');
  assert.deepEqual(merged, [['p', 1357], ['p', 1357]]);
  assert.deepEqual(done, [['confirmed', '']], 'the wake is logged once it is answered');
});

test('a wake\'s message follows "When I speak a message", with the pause, and is logged as sent', async () => {
  const { sentTo, talk } = withHidden(new Map([['talk:readback', 'pause']]));
  const done = [];
  talk.state.lastAsked = { id: 'p', at: Date.now(), open: 'o' };
  await talk.heard('Use the second option.', {}, { compare: false, method: 'a', done: (out, to) => done.push([out, to]) });
  assert.match(talk.state.pending.about, /^Sending to Proxy timeouts in 3 s/);
  assert.deepEqual(done, [], 'not yet: it may be cancelled');
  await talk.state.pending.run('wait');
  assert.deepEqual(sentTo, [['p', 'Use the second option.']]);
  assert.deepEqual(done, [['sent', 'Proxy timeouts']]);
});

test('compare only reads back what a wake would do and never does it', async () => {
  const { sent, sentTo, merged, talk } = withHidden(new Map());
  const done = [];
  await talk.heard('Merge 1357', {}, { compare: true, method: 'a', done: (out) => done.push(out) });
  assert.match(talk.state.pending.about, /^Compare only \(A\), nothing is sent: would do "Merge 1357"/);
  await talk.heard('Yes.');
  assert.deepEqual([sent, sentTo, merged], [[], [], []]);
  assert.deepEqual(done, ['confirmed']);
});

test('"Contoso, <message>": the session just read aloud on Contoso, else a new session there after a yes', async () => {
  const quote = { id: 'q', title: 'Quote form', client: 'a' };
  const { page, drafts, sent, sentTo, talk } = fakePage(new Map([['talk:readback', 'ask']]), { desks: () => DESKS, sessions: (all) => (all ? [quote] : []) });
  talk.state.lastAsked = { id: 'q', at: Date.now(), open: 'o' };
  await talk.heard('Contoso, use the second option.');
  assert.equal(talk.state.pending.about, 'Send to Quote form: "Use the second option."? Say send or cancel.');
  await talk.heard('Send.');
  assert.deepEqual(sentTo, [['q', 'Use the second option.']]);
  talk.state.lastAsked = null;
  await talk.heard('Contoso, add a test for the quote form.');
  assert.deepEqual(drafts.at(-1), { desk: 'a', text: 'Add a test for the quote form.' });
  assert.equal(page.box(), 'Add a test for the quote form.', 'in the box to confirm');
  assert.match(talk.state.pending.about, /^New session in Contoso: "Add a test for the quote form\."\? Say yes or cancel\.$/);
  await talk.heard('Yes.');
  assert.deepEqual(sent, ['Add a test for the quote form.']);
});
