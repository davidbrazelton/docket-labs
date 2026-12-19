// A crossing card (Ask desk?, Hand over?, Hand to agent?) stays answerable when its tool call is gone, as after an app
// restart (#1526): Send still sends it, and the answer reaches the session as a note. Runs the crossing part of
// server.mjs on its own, with what it calls stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const part = src.slice(src.indexOf('function approveCrossing('), src.indexOf("// What ask_company's question session can search and read"));
assert.ok(part.includes('function answerCrossingLate(') && part.includes('async function proposeNow('), 'the crossing part of server.mjs has moved');

function load() {
  const did = { notes: [], asked: [], proposed: [], runs: [], approved: [], setups: [], gone: 0 };
  const state = { sessions: {} };
  const env = {
    state, did, randomUUID: () => 'abcdef12-0000', clip: (t) => t, saveState() {}, updateCard() {}, pushSession() {}, addEvent() {}, saveCard(s, ev) { (state.sessions[s.id] ||= {}).cards = [...(state.sessions[s.id]?.cards || []), { ev }]; },
    setUnread() {}, setStatus(s, st) { s.status = st; }, logEvent() {}, logCrossing() {}, companyName: (id) => id, clientById: (id) => ({ id, name: id }),
    isApproved: (s, to) => to === 'agent-setup:approved', approve: (s, to) => did.approved.push(to),
    // the call goes at once: as a restart cuts it off
    whenCallGone: (s, id, signal, { gone }) => { s.pendingAsks.delete(id); did.gone++; gone(); },
    savedCard: (sid, k, id) => state.sessions[sid]?.cards?.find((c) => c.ev.k === k && c.ev.id === id)?.ev,
    sessionToMessage: async (clientId, id) => ({ id, client: clientId, title: 'Mine' }),
    noticeToSession: async (clientId, id, text) => did.notes.push({ id, text }),
    crossTarget: (s, to) => ({ id: to, name: to.toUpperCase() }),
    askCompany: async (from, to, q) => { did.asked.push(q); return { answer: 'forty-two' }; },
    proposeToCompany: (s, to, it) => { did.proposed.push({ to: to.id, ...it }); return { title: it.title }; },
    sendMail: async () => { throw new Error('not here'); },
    findAgent: (list, id) => list.find((a) => a.id === id), agentsOf: () => [{ id: 'a1', name: 'Filer' }],
    startAgentRun: async (a, { task }) => { did.runs.push(task); return { id: 'run1', title: 'Run' }; },
    agentSetupNow: async (desk, st) => { did.setups.push([desk, st.act, st.body]); return { text: 'Added the agent Filer.' }; },
  };
  const names = Object.keys(env);
  const fns = new Function(...names, part + '\nreturn { approveCrossing, answerCrossing, answerCrossingLate };')(...names.map((n) => env[n]));
  return { ...fns, state, did };
}
const settle = () => new Promise((r) => setTimeout(r, 10));
const session = () => ({ id: 's1', client: 'acme', events: [], pendingAsks: new Map(), status: 'running' });

for (const [kind, to, args, check] of [
  ['ask', { id: 'globex', name: 'GLOBEX' }, { text: 'What did we pay?' }, (did) => { assert.deepEqual(did.asked, ['What did we pay?']); assert.match(did.notes[0].text, /forty-two/); }],
  ['handoff', { id: 'globex', name: 'GLOBEX' }, { title: 'File it', text: 'The brief', folder: 'C:/Work/globex/x' }, (did) => { assert.deepEqual(did.proposed, [{ to: 'globex', title: 'File it', brief: 'The brief', folder: 'C:/Work/globex/x' }]); }],
  ['agent', { id: 'agent:a1', name: 'Filer' }, { text: 'Sort the inbox' }, (did) => { assert.deepEqual(did.runs, ['Sort the inbox']); }],
]) {
  test(`a ${kind} card whose call is gone stays pending, and Send then sends it and tells the session in a note`, async () => {
    const { approveCrossing, answerCrossing, answerCrossingLate, state, did } = load();
    const s = session();
    approveCrossing(s, { kind, to, ...args, signal: {} });
    const ev = state.sessions.s1.cards[0].ev;
    assert.equal(did.gone, 1);
    assert.equal(ev.state, 'pending', 'still answerable, not expired');
    assert.equal(answerCrossing(s, ev.id, true), false, 'no call waits on it any more');
    assert.equal(answerCrossingLate({ id: 'acme' }, 's1', ev.id, true), true);
    assert.equal(ev.state, 'sent');
    await settle();
    check(did);
    assert.deepEqual(did.approved, [to.id], 'later crossings to that desk go without asking, as after an answer in time');
    assert.equal(did.notes.length, 1);
    assert.match(did.notes[0].text, /chose to send it/);
    assert.match(did.notes[0].text, /do not make it again/, 'the session does not send it a second time');
    assert.equal(answerCrossingLate({ id: 'acme' }, 's1', ev.id, true), false, 'answered once only');
  });
}

test("Don't send on a late card sends nothing and tells the session so", async () => {
  const { approveCrossing, answerCrossingLate, state, did } = load();
  approveCrossing(session(), { kind: 'ask', to: { id: 'globex', name: 'GLOBEX' }, text: 'Q', signal: {} });
  const ev = state.sessions.s1.cards[0].ev;
  assert.equal(answerCrossingLate({ id: 'acme' }, 's1', ev.id, false), true);
  assert.equal(ev.state, 'stopped');
  await settle();
  assert.deepEqual(did.asked, []);
  assert.deepEqual(did.approved, []);
  assert.match(did.notes[0].text, /chose not to send it\. Nothing was sent/);
});

test('a card saved before a restart, with no session running, is answered from its saved copy', async () => {
  const { answerCrossingLate, state, did } = load();
  const ev = { k: 'cross', id: 'cross_9', kind: 'handoff', to: 'globex', toName: 'GLOBEX', title: 'T', text: 'B', state: 'pending' };
  state.sessions.s1 = { cards: [{ ev }] };
  assert.equal(answerCrossingLate({ id: 'acme' }, 's1', 'cross_9', true), true);
  await settle();
  assert.equal(did.proposed.length, 1);
  assert.match(did.notes[0].text, /Hand over\? card for GLOBEX \("T"\)/);
});

test('the card route answers a late card rather than calling it expired', () => {
  const route = src.slice(src.indexOf("if (action === 'cross') {"), src.indexOf("if (action === 'aws-fix'"));
  assert.match(route, /answerCrossingLate\(client, id, crossId, b\.send === true\)/);
  assert.doesNotMatch(route, /409/);
});

// A session's create_agent, update_agent and remove_agent (#1541) ask on a Set up agent? card every time.
test('a Set up agent? card asks even where a crossing would go without asking, and Allow saves without approving more', async () => {
  const { approveCrossing, answerCrossing, answerCrossingLate, state, did } = load();
  const s = session();
  const setup = { act: 'add', id: '', body: { name: 'Filer' }, view: { name: 'Filer' } };
  approveCrossing(s, { kind: 'setup', to: { id: 'agent-setup:approved', name: 'Filer' }, title: 'Add agent', text: 'Name: Filer', setup, signal: {} });
  const ev = state.sessions.s1.cards[0].ev;
  assert.equal(ev.state, 'pending', 'an earlier Allow does not carry over');
  assert.deepEqual(ev.setup, setup, 'the card keeps what to save, for an answer after a restart');
  assert.equal(answerCrossing(s, ev.id, true), false);
  assert.equal(answerCrossingLate({ id: 'acme' }, 's1', ev.id, true), true);
  await settle();
  assert.deepEqual(did.setups, [['acme', 'add', { name: 'Filer' }]]);
  assert.deepEqual(did.approved, [], 'the next change asks again');
  assert.match(did.notes[0].text, /Set up agent\? card for Filer \("Add agent"\)/);
});

test("Don't allow on a Set up agent? card saves nothing", async () => {
  const { approveCrossing, answerCrossingLate, state, did } = load();
  approveCrossing(session(), { kind: 'setup', to: { id: 'agent-setup:filer', name: 'Filer' }, title: 'Add agent', text: 'Name: Filer', setup: { act: 'add', body: {} }, signal: {} });
  const ev = state.sessions.s1.cards[0].ev;
  assert.equal(answerCrossingLate({ id: 'acme' }, 's1', ev.id, false), true);
  await settle();
  assert.deepEqual(did.setups, []);
  assert.match(did.notes[0].text, /Nothing was sent/);
});
