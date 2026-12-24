// Tests for a sign-in needed on the session being looked at (#1358): Read aloud says it, as it does for any other
// session, since the sign-in may time out; only the chime and the system notification leave the open session out.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from '../talk.mjs';

test('the page hands a new sign-in to Read aloud before it skips the open session for the chime', () => {
  const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function watchSignin('), src.indexOf('\nfunction beepFor('));
  const said = body.indexOf('talk?.signinNeeded(s)'), skip = body.indexOf("you are looking at it'); continue;");
  assert.ok(said > 0 && skip > 0, 'watchSignin still says the sign-in and skips the open session for the chime');
  assert.ok(said < skip, 'the sign-in is said before the open session is skipped');
});

// The page talk mode runs in, as little of it as these tests need: every element takes anything and does nothing.
function fakePage(need, { remote = false } = {}) {
  const el = () => new Proxy(function () {}, { get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false } : k === 'style' || k === 'dataset' ? {} : k === 'hidden' ? true : el()), set: () => true, apply: () => el() });
  globalThis.document = { getElementById: el, addEventListener() {} };
  globalThis.window = {};
  globalThis.addEventListener = () => {};
  const store = new Map(), logged = [], page = {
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
const open = { id: 's1', title: 'Relay', client: 'd' };
const signin = { label: 'signin', site: 'github.com', muted: false };

test('a sign-in on the open session is said, at any level above Off', () => {
  for (const level of ['needs', 'done', 'replies']) {
    const { talk, logged } = fakePage(signin);
    talk.state.level = level;
    talk.signinNeeded(open);
    assert.match(talk.said.map((x) => x.text).join(' '), /Relay needs you to sign in to github\.com/, level);
    const row = [...talk.state.recs, ...logged].find((r) => r.event === 'signin'); // data/talk-log.jsonl's record, once said
    assert.equal(row?.session, 's1', level); assert.equal(row.state.viewed, true); 
    assert.ok(!['viewed', 'off', 'level', 'muted', 'other computer'].includes(row.dropped?.why), row.dropped?.why); // the test has no voice to say it with
  }
});

test('a sign-in is not said when muted, at Off, or for a remote desk the page is not showing', () => {
  const quiet = (need, setup = {}, opts, s = open) => { const { talk } = fakePage(need, opts); Object.assign(talk.state, setup); talk.signinNeeded(s); return talk.said.length; };
  assert.equal(quiet({ ...signin, muted: true }), 0);
  assert.equal(quiet(signin, { level: 'off' }), 0);
  assert.equal(quiet(signin, {}, { remote: true }, { id: 's2', title: 'Far', client: 'r' }), 0); // #1357: said only on a page showing that desk
});
