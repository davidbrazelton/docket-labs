// The AWS profile card under a refused Bedrock turn (#1318) is saved, so it comes back after an app restart until it
// is answered, and its buttons still work then (#1527). Runs its part of server.mjs on its own, with what it calls stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { weaveCards, closeOnArchive } from '../handoff.mjs';

const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `moved in server.mjs: ${from}`); return src.slice(a, b); };
const cards = cut('const KEEP_CARDS', 'for (const [id, rec] of Object.entries(state.sessions)) for (const { ev } of rec.cards');
const fix = cut('const awsFixBusy', '// A program installed after Docket started');
const route = cut("if (action === 'aws-fix'", "if (action === 'offer')");
const ERR = 'API Error: 403 not authorized';

// One run of the app on this saved state; disk() is what a restart would read.
function app({ saved = { sessions: {} }, offer = {}, others = {} } = {}) {
  let disk = JSON.stringify(saved);
  const state = JSON.parse(disk), sent = [], desks = [{ id: 'acme', name: 'Acme', awsProfile: 'main' }], reloaded = [];
  const env = { state, live: new Map(), clientById: (id) => desks.find((d) => d.id === id), CLIENTS: desks,
    saveState: () => { disk = JSON.stringify(state); }, updateCard: (s, ev) => sent.push(ev.state), pushSession() {}, addEvent: (s, ev) => s.events.push(ev),
    failedModel: () => 'm1', gearsOf: () => [{ id: 'm1' }], awsProfiles: () => [], otherProfiles: () => ['b'],
    findOwn: async () => ({}), ownOffer: () => offer, findOtherProfile: async () => ({}), otherOffer: () => others,
    saveCompanies: (list) => desks.splice(0, desks.length, ...list), reloadSession: (s) => reloaded.push(s.id), retryText: () => 'again', json: (res, code, body) => ({ code, ...body }) };
  const fns = new Function(...Object.keys(env), `${cards}\n${fix}\nreturn { isOpenCard, offerBedrockFix, press: async (s, id, b) => { const action = 'aws-fix', req = { method: 'POST' }, res = null;\n${route}\n} };`)(...Object.values(env));
  return { ...fns, state, sent, desks, disk: () => JSON.parse(disk) };
}
const session = () => ({ id: 's1', client: 'acme', events: [{ k: 'text', text: 'Earlier reply' }, { k: 'user', text: 'Go on' }, { k: 'error', text: ERR }] });
const settle = () => new Promise((r) => setTimeout(r, 5));
const ASK = { askOthers: 1, text: 'Test the others?' };
const savedEv = (a) => a.state.sessions.s1.cards[0].ev;

test('a card with something to press is saved, counts as open, and goes back under the error', async () => {
  for (const offer of [ASK, { model: 'm2', text: 'Use m2?' }]) {
    const a = app({ offer });
    await a.offerBedrockFix(session(), ERR);
    const b = app({ saved: a.disk() });
    assert.ok(b.isOpenCard(savedEv(b)));
    const chat = weaveCards([...session().events, { k: 'text', text: 'A later reply' }], b.state.sessions.s1.cards);
    assert.deepEqual(chat.map((e) => e.k), ['text', 'user', 'error', 'aws-fix', 'text']);
  }
});

test('a card with nothing to offer is not saved', async () => {
  const a = app({ offer: { text: 'No access' } });
  await a.offerBedrockFix(session(), ERR);
  assert.equal(a.state.sessions.s1, undefined);
  assert.deepEqual(a.sent, ['none']);
});

test('a restart in the middle of testing the other profiles offers that test again', () => {
  const b = app({ saved: { sessions: { s1: { client: 'acme', cards: [{ anchor: ERR, ev: { k: 'aws-fix', id: 'a1', state: 'testing-others', ...ASK } }] } } } });
  assert.equal(savedEv(b).state, 'ask');
});

test('after a restart the buttons work with the session not running, and each answer is saved', async () => {
  const a = app({ offer: ASK });
  await a.offerBedrockFix(session(), ERR);
  const evId = savedEv(a).id;
  const b = app({ saved: a.disk(), others: { profile: 'b', text: 'Switch?' } });
  assert.equal((await b.press(undefined, 's1', { evId, act: 'test-others' })).code, 200);
  await settle();
  assert.equal(b.disk().sessions.s1.cards[0].ev.state, 'open');
  const c = app({ saved: b.disk() });
  assert.equal((await c.press(undefined, 's1', { evId, act: 'switch' })).code, 200);
  assert.equal(c.desks[0].awsProfile, 'b');
  assert.equal(c.disk().sessions.s1.cards[0].ev.state, 'done');
  assert.equal((await c.press(undefined, 's1', { evId, act: 'switch' })).code, 404, 'answered once only');
});

test('a model switch on a saved card is kept for when the session next runs', async () => {
  const a = app({ offer: { model: 'm2', text: 'Use m2?' } });
  await a.offerBedrockFix(session(), ERR);
  const b = app({ saved: a.disk() });
  assert.equal((await b.press(undefined, 's1', { evId: savedEv(b).id })).code, 200);
  assert.equal(b.disk().sessions.s1.settings.model, 'm2');
});

test('the other profiles found not to work leaves nothing open; Not now and archiving end the card', async () => {
  const a = app({ offer: ASK, others: { text: 'None works' } });
  const s = session();
  await a.offerBedrockFix(s, ERR);
  const before = a.disk(), evId = savedEv(a).id;
  await a.press(s, 's1', { evId, act: 'test-others' });
  await settle();
  assert.equal(a.disk().sessions.s1.cards[0].ev.state, 'none');
  assert.ok(!a.isOpenCard(savedEv(a)));
  const b = app({ saved: before });
  assert.equal((await b.press(undefined, 's1', { evId, act: 'no' })).code, 200);
  assert.equal(b.disk().sessions.s1.cards[0].ev.state, 'dismissed');
  assert.deepEqual(closeOnArchive({ k: 'aws-fix', state: 'ask' }), { state: 'dismissed' });
  assert.deepEqual(closeOnArchive({ k: 'aws-fix', state: 'open' }), { state: 'dismissed' });
});
