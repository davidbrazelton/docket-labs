// New session on a remote desk tab (#1323): connecting a remote desk loads its tabs again a few seconds later (the
// connect itself, the app's desk-list broadcast, the Connect button), and each load used to open the desk's last
// session over a New session draft opened meanwhile, so the message went into that session. Runs reloadClients from
// index.html with the rest of the page stubbed. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const grab = (head) => {
  const i = page.indexOf(head);
  assert.ok(i > 0, `${head} is not in index.html`);
  return page.slice(i, page.indexOf('\n}\n', i) + 2);
};
const ownDraftLine = page.match(/^const ownDraft = .*$/m)?.[0];
assert.ok(ownDraftLine, 'ownDraft is not in index.html');

// The desk list as the app sends it after a remote desk connected: tab rd-docket now connected, the page's copy not yet.
function run({ selected, draftAuto = false }) {
  const tab = { id: 'rd-docket', name: 'Docket', remote: { connected: true } };
  const S = { clients: [{ ...tab, remote: { connected: false } }], client: 'rd-docket', selected, draftAuto, history: { 'rd-docket': [] } };
  const calls = [];
  const stubs = {
    S, api: async () => [tab], seedRemoteDesks() {}, forgetRemote() {}, newDraft() { calls.push('newDraft'); }, showAccent() {}, showPlanOffer() {}, sgSoon() {},
    location: { reload() {} }, shownDesks: () => S.clients, selectClient: (id) => calls.push(`selectClient ${id}`), renderClients() {}, drawSignin() {},
    renderList() {}, loadSessions: async () => {}, loadGroups: async () => {},
  };
  const fn = new Function(...Object.keys(stubs), `${ownDraftLine}\n${grab('async function reloadClients()')}\nreturn reloadClients();`);
  return fn(...Object.values(stubs)).then(() => calls);
}

test('a New session draft the person opened stays open when the remote desk connects', async () => {
  assert.deepEqual(await run({ selected: 'draft' }), []);
});

test('the draft the page showed for a desk that was not connected still gives way to its last session', async () => {
  assert.deepEqual(await run({ selected: 'draft', draftAuto: true }), ['selectClient rd-docket']);
});

test('an open session is loaded again as before', async () => {
  assert.deepEqual(await run({ selected: 'abc-123' }), ['selectClient rd-docket']);
});

test('the page marks its own drafts, a draft the person opens is theirs, and Connect and a reload keep it', () => {
  assert.match(grab('function newDraft('), /S\.draftAuto = false;/, 'New session makes a draft of the person\'s');
  assert.match(grab('function selectClient('), /!c\.remote\.connected\) \{ newDraft\(\); S\.draftAuto = true;/, 'the draft in place of a desk not connected is the page\'s');
  assert.match(grab('async function reloadClients()'), /S\.selected !== 'draft'\) \{ newDraft\(\); S\.draftAuto = true; \}/, 'and so is the one shown when its connection ends');
  const connects = page.match(/if \(tab[^)]*\)+ selectClient\(tab\)/g) || [];
  assert.equal(connects.length, 2, 'both Connect buttons');
  for (const c of connects) assert.match(c, /tab === S\.client && ownDraft\(\)/, 'Connect leaves a draft opened while it connected');
  assert.match(grab('async function restoreAfterReload()'), /r\.selected === 'draft'\) \{ if \(S\.selected !== 'draft'\) newDraft\(\); \}/, 'a reload for an update reopens the draft, not the desk\'s last session');
});
