// The Summary view (#1402): the one-liner a finished turn leaves, and which cards show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { turnSum, lastSentence, oneLine, clip, SUM_LEN, realNeed, dealtAt, summaryCards, landSum, sumUnread, recAnswers } from '../summary-view.mjs';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the outcome the session gave is the card line, and its needs with it', () => {
  const s = turnSum({ text: 'Long reply.\n\nSay merge and I will merge pull request #146.', outcome: 'Fixed the **cost** column; tests pass.\nPR #146 open', needs: 'Merge #146', label: 'merge', pr: 146, at: 5 });
  assert.deepEqual(s, { at: 5, out: 'Fixed the cost column; tests pass. PR #146 open', needs: 'Merge #146', label: 'merge', pr: 146, own: true });
});

test('a turn without an outcome falls back to its last sentence', () => {
  const s = turnSum({ text: 'I looked at the sheet.\n\n- Merged 41 duplicates in the vendor list for Northwind.\n- The sheet is saved in Files, beside the old one.', at: 1 });
  assert.equal(s.out, 'The sheet is saved in Files, beside the old one.');
  assert.equal(s.own, false);
  assert.equal(s.needs, '');
});

test('lastSentence: a short last sentence takes the one before it, a heading line is skipped, markdown goes', () => {
  assert.equal(lastSentence('Opened the pull request for the list spacing. See [#1392](https://x/1392).'), 'Opened the pull request for the list spacing. See #1392.');
  assert.equal(lastSentence('Found it: the token expires before the retry.\n\n**Next:**'), 'Found it: the token expires before the retry.');
  assert.equal(lastSentence('Q12: Refresh the token, or ask you to sign in again?'), 'Q12: Refresh the token, or ask you to sign in again?');
  assert.equal(lastSentence('Done.\n```\ncode here\n```'), 'Done.');
  assert.equal(lastSentence(''), '');
  assert.ok(lastSentence('word '.repeat(100)).length <= 200);
});

test('an error turn says it stopped, and a Needs of nothing is no need', () => {
  assert.equal(turnSum({ text: 'x', error: 'Prompt is too long\nmore' }).out, 'Stopped by an error: Prompt is too long');
  for (const n of ['nothing', 'Nothing.', 'none', 'Nothing needed', 'n/a', '']) assert.equal(realNeed(oneLine(n)), '', n);
  assert.equal(realNeed('Q9: ship now or wait?'), 'Q9: ship now or wait?');
});

test('a card shows until dealt with, never by time, and the next turn brings it back', () => {
  const day = 86400000, now = 10 * day;
  const recs = [
    ['old', { turnSum: { at: now - 3 * day, out: 'Finished days ago' } }], // never looked at: still there
    ['opened', { turnSum: { at: now - 100, out: 'a' }, seenAt: now - 50 }], // opened after the turn
    ['ticked', { turnSum: { at: now - 100, out: 'b' }, sumSeenAt: now - 10 }], // ✓ or a message sent
    ['back', { turnSum: { at: now - 5, out: 'c' }, sumSeenAt: now - 10, seenAt: now - 20 }], // a newer turn after that
    ['closed', { turnSum: { at: now - 1, out: 'd' } }],
    ['none', { seenAt: now }],
  ];
  const cards = summaryCards(recs, (id) => id === 'closed');
  assert.deepEqual(cards.map((c) => c.id), ['old', 'back']); // oldest first (#1441)
  assert.equal(dealtAt({ seenAt: 3, sumSeenAt: 7 }), 7);
});

// A desk of records, with turns landing the way the server lands them (#1441).
const desk = () => {
  const recs = {};
  return {
    recs,
    turn: (id, at, out = id + '@' + at) => landSum(recs[id] ||= {}, turnSum({ outcome: out, at })),
    ids: () => summaryCards(Object.entries(recs)).map((c) => c.id),
    card: (id) => summaryCards(Object.entries(recs)).find((c) => c.id === id),
  };
};

test('cards are a queue: oldest first appearance at the top, new ones join at the bottom', () => {
  const d = desk();
  d.turn('a', 10); d.turn('b', 20); d.turn('c', 30);
  assert.deepEqual(d.ids(), ['a', 'b', 'c']);
  d.turn('d', 40);
  assert.deepEqual(d.ids(), ['a', 'b', 'c', 'd']);
});

test('a newer turn changes the card text in place, never its place', () => {
  const d = desk();
  d.turn('a', 10); d.turn('b', 20);
  d.turn('a', 50, 'second turn');
  assert.deepEqual(d.ids(), ['a', 'b']);
  assert.equal(d.card('a').out, 'second turn');
  assert.equal(d.card('a').at, 50);
  assert.equal(d.card('a').since, 10);
});

test('dealt with, then a new turn: the card goes, and comes back at the bottom', () => {
  const d = desk();
  d.turn('a', 10); d.turn('b', 20);
  d.recs.a.sumSeenAt = 30; // ✓ or a message sent
  assert.deepEqual(d.ids(), ['b']);
  d.turn('a', 40);
  assert.deepEqual(d.ids(), ['b', 'a']);
  assert.equal(d.card('a').since, 40);
  d.recs.b.seenAt = 50; d.turn('b', 60); // opened, then a new turn
  assert.deepEqual(d.ids(), ['a', 'b']);
});

test('a record from before the queue (no sumSince) sits by its turn time', () => {
  assert.deepEqual(summaryCards([['old', { turnSum: { at: 25, out: 'x' } }], ['new', { turnSum: { at: 30, out: 'y' }, sumSince: 20 }]]).map((c) => c.id), ['new', 'old']);
});

test('Mark unread from the list brings an opened or ✓ card back in its old place', () => {
  for (const field of ['seenAt', 'sumSeenAt']) { // opened (looked), or ✓
    const d = desk();
    d.turn('a', 10); d.turn('b', 20); d.turn('c', 30); d.turn('b', 60);
    d.recs.b[field] = 100;
    assert.deepEqual(d.ids(), ['a', 'c'], field);
    assert.equal(sumUnread(d.recs.b, 110), true);
    assert.deepEqual(d.ids(), ['a', 'b', 'c'], 'back between a and c, where it first appeared');
    assert.equal(d.card('b').at, 60);
    assert.equal(d.recs.b[field], 100, 'the time the person dealt with it is kept');
    // a later turn keeps that place; dealing with it again takes it off
    d.turn('b', 120);
    assert.deepEqual(d.ids(), ['a', 'b', 'c']);
    d.recs.b[field] = 130;
    assert.deepEqual(d.ids(), ['a', 'c']);
  }
  assert.equal(sumUnread({}), false, 'no turn yet: nothing to bring back');
  const showing = { turnSum: { at: 5 }, sumSince: 5 };
  assert.equal(sumUnread(showing), false, 'already showing: unchanged');
  assert.equal(showing.sumBack, undefined);
});

test('the server records a turn and serves the cards; the page has the tray and the card actions', () => {
  const server = read('server.mjs'), page = read('index.html');
  assert.match(server, /noteTurnSum\(s, \{ said, error: err \?/);
  assert.match(server, /landSum\(rec, turnSum\(\{ text: turnText\(s\), outcome/, 'a finished turn keeps a showing card in its place');
  assert.match(server, /if \(sumUnread\(state\.sessions\[id\]\)\) \{ saveState\(\); broadcast\(\{ t: 'summary'/, 'Mark unread brings the card back');
  assert.match(page, /const sumKey = \(c\) => `\$\{c\.id\}:\$\{c\.since\}:\$\{c\.back\}`/);
  assert.match(server, /p === '\/api\/summary'/);
  assert.match(server, /action === 'summary-seen'/);
  assert.match(server, /noteAskSum\(s, ev\); \/\/ its Summary card/, 'a form or Allow? mid-turn leaves its card at once');
  assert.match(server, /sumDealt\(id, target\.client\)/, 'a message sent deals with the card');
  assert.match(server, /outcome: z\.string\(\)\.optional\(\)/);
  assert.match(read('prompts/turns.md'), /mark_turn once at the end of every turn, before your final reply, with outcome/);
  assert.match(page, /id="sumView"/);
  assert.doesNotMatch(page, /id="sumSw"/, 'the Sessions | Summary switch left the list bar (#1568)');
  for (const a of ['open', 'seen', 'merge', 'close']) assert.match(page, new RegExp(`data-sum-act="${a}"`));
  assert.match(page, /m\.t === 'summary'/);
});

test('Take recommended: a form with a Recommended option for every question, keyed by its text (#1471)', () => {
  const qs = [
    { question: 'Q3: Which colour?', options: [{ label: 'Blue (Recommended)' }, { label: 'Red' }] },
    { question: 'Q4: Ship it?', multiSelect: true, options: [{ label: 'Wait' }, { label: 'Now (recommended)' }] },
  ];
  assert.deepEqual(recAnswers(qs), { 'Q3: Which colour?': 'Blue (Recommended)', 'Q4: Ship it?': 'Now (recommended)' });
  assert.equal(recAnswers([...qs, { question: 'Name?', options: [{ label: 'Ada' }, { label: 'Recommended by Bo' }] }]), null); // one has none: no button
  assert.equal(recAnswers([]), null);
  assert.equal(recAnswers(undefined), null);
});

test('Take recommended is on the form, Waiting on you, numbered questions and the Summary (#1471)', () => {
  const page = read('index.html');
  assert.match(page, /recPicks\(qs\) \? `<button data-qrec/); // the form, only when every question has one
  assert.match(page, /data-strip-act="rec"/); // the form's line in Waiting on you presses it
  assert.match(page, /recSay\(x\) \? recBtn\('qt-b', recSay\(x\)\)/); // an open numbered question's line
  assert.match(page, /recSay\(o \|\| \{ q: n, text: qAskText\(el, false\) \}\)/); // its line in the chat
  assert.match(page, /data-sum-act="rec"/); // the Summary card
  assert.match(page, /permission`, \{ reqId: c\.rec\.reqId, allow: true, answers: c\.rec\.answers \}/); // through the form's own answer path
  assert.match(read('server.mjs'), /if \(answers\) c\.rec = \{ reqId: ask\.ev\.id, answers \}/);
});

test("Take recommended reads a numbered question's Recommended option from its form's options or its own words (#1471)", () => {
  const page = read('index.html');
  const src = page.match(/const isRec = [^\n]*\n/)[0] + page.match(/function recSay\(x\) \{[\s\S]*?\n\}\n/)[0];
  const recSay = new Function(src + 'return recSay;')();
  assert.equal(recSay({ q: 3, opts: ['Pear', 'Apple (Recommended)'] }), 'Q3: Apple');
  assert.equal(recSay({ q: 1, text: 'Which fruit? Apple (recommended) or Pear?' }), 'Q1: Apple');
  assert.equal(recSay({ q: 2, text: 'Which drink? Tea or Water (recommended)?' }), 'Q2: Water');
  assert.equal(recSay({ q: 5, text: 'Keep the old label (Recommended), or rename it?' }), 'Q5: Keep the old label');
  assert.equal(recSay({ q: 6, text: 'Which order: "oldest first" (recommended), or newest first?' }), 'Q6: oldest first');
  assert.equal(recSay({ q: 7, text: 'Keep the old label, or rename it?' }), ''); // none marked: no button
  assert.equal(recSay({ q: 8, opts: ['Ada', 'Bo'] }), '');
});

test('a card that needs nothing from a session still working goes to the bottom, until it stops (#1533)', () => {
  const page = read('index.html');
  const src = page.match(/const sumLow = [^\n]*\n/)[0] + page.match(/const sumOrder = [^\n]*\n/)[0];
  const { sumLow, sumOrder } = new Function('working', src + 'return { sumLow, sumOrder };')((s) => s.busy);
  const busy = { busy: true }, idle = { busy: false };
  assert.equal(sumLow({ cls: 'none', text: 'Nothing needed' }, busy), true);
  assert.equal(sumLow({ cls: 'none', text: 'Nothing needed' }, idle), false); // stopped: back in its place
  assert.equal(sumLow({ cls: 'none', text: 'Done, nothing left for you', close: true }, busy), false);
  assert.equal(sumLow({ cls: 'q', text: 'Asks you something' }, busy), false);
  assert.equal(sumLow({ cls: 'm', text: 'Merge #146' }, busy), false);
  // oldest first within each part (#1441): quiet working cards below the rest, still all shown
  const cards = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  assert.deepEqual(sumOrder(cards, (c) => 'ac'.includes(c.id)).map((c) => c.id), ['b', 'd', 'e', 'a', 'c']);
  assert.deepEqual(sumOrder(cards, () => false).map((c) => c.id), ['a', 'b', 'c', 'd', 'e']);
  assert.match(page, /return sumOrder\(cards, \(c\) => \{ const s = sumRow\(c\); return sumLow\(sumNeed\(c, s\), s\); \}\);/); // the badge counts sumShown, which keeps them
  assert.match(page, /el\.hasAttribute\('data-sum-low'\) !== at\.low\) continue;/); // a card that changed part is no scroll anchor
});

test('the Summary tray: every desk shown here in one request, a scope, kept-out desks and cross-desk actions (#1568)', () => {
  const server = read('server.mjs'), page = read('index.html');
  // one request for every desk shown here (a hidden desk is out), each card with its desk; ?client= still gives one desk
  assert.match(server, /const desks = new Map\(\(client \? \[client\] : CLIENTS\.filter\(\(c\) => !c\.hidden\)\)/);
  assert.match(server, /\.map\(\(c\) => \(\{ \.\.\.c, client: state\.sessions\[c\.id\]\.client \}\)\)/);
  assert.match(page, /S\.sumAll = \(await api\('\/api\/summary'\)\)\.cards/);
  // the desk setting is kept, saved and sent to the page
  assert.match(server, /const sumOut = \(c\.sumOut !== undefined \? c\.sumOut : before\.sumOut\) === true;/);
  assert.match(server, /\.\.\.\(c\.sumOut \? \{ sumOut: true \} : \{\}\), color:/);
  assert.match(page, /querySelectorAll\('input\[data-sumout\]'\)\) rows\[\+inp\.dataset\.i\]\.sumOut = inp\.checked/);
  // the control, the view in the session panel's place (#1600), its scope menu and its list
  for (const id of ['sumTop', 'sumView', 'sumScopeBtn', 'sumScopeMenu', 'sumList']) assert.match(page, new RegExp(`id="${id}"`));
  for (const id of ['sumTray', 'sumStrip', 'sumFold']) assert.doesNotMatch(page, new RegExp(`id="${id}"`), 'no tray column, strip or fold any more (#1600)');
  // a card's actions name its own desk
  assert.match(page, /summary-seen\?client=\$\{desk\}/);
  assert.match(page, /await archive\(id, true, \[\], desk\)/);
  assert.match(page, /if \(c\.client !== S\.client\) selectClient\(c\.client, c\.id\); else openSession\(c\.id\);/);
  assert.match(page, /else return openSession\(openId\)\.catch/, 'selectClient waits for the session it opens');
  // Summary and Queue take the session panel's place; a desk tab brings the list back
  assert.match(page, /aside\.side\.placed > :not\(\.place-view\):not\(\.resizer\) \{ display: none !important; \}/);
  assert.match(page, /selectClient\(b\.dataset\.c\); if \(S\.place !== 'sessions'\) placeTo\('sessions'\);/);
  assert.match(page, /if \(on && narrow\('no-list'\)\) overPane\('side', true\);/, 'a narrow window shows it over the chat, as the list');
});

test('the tray scope: All desks leaves out kept-out desks, This desk follows the tab, a picked desk stays (#1568)', () => {
  const page = read('index.html');
  const src = page.match(/const sumDesks = [^\n]*\n/)[0] + page.match(/function sumScopeDesks\(\) \{[\s\S]*?\n\}\r?\n/)[0];
  const S = { client: 'b', sumScope: 'all' };
  const desks = [{ id: 'a' }, { id: 'b', sumOut: true }, { id: 'c' }, { id: 'r', remote: {} }];
  const scope = new Function('S', 'shownDesks', src + 'return sumScopeDesks;')(S, () => desks);
  const ids = () => scope().map((d) => d.id);
  assert.deepEqual(ids(), ['a', 'c'], 'all desks: less the kept-out one and the remote one');
  S.sumScope = 'here';
  assert.deepEqual(ids(), ['b'], 'this desk shows its own cards, kept out of All desks or not');
  S.client = 'r';
  assert.deepEqual(ids(), [], 'a remote desk tab: none here');
  S.sumScope = 'c';
  assert.deepEqual(ids(), ['c']);
  S.sumScope = 'gone';
  assert.deepEqual(ids(), ['a', 'c'], 'a desk since removed: all desks');
});

test('a long card line is clipped at a space, never inside a word (#1689)', () => {
  const words = 'version zero point twelve live and the tests pass; ';
  const t = words.repeat(8);
  const c = clip(t);
  assert.ok(c.length <= SUM_LEN && c.endsWith('…'));
  const kept = c.slice(0, -1);
  assert.ok(t.startsWith(kept) && /\s/.test(t[kept.length]) || /[;,]/.test(t[kept.length]), `cut at a word's end: "${kept.slice(-20)}"`);
  assert.equal(clip('a'.repeat(300)).length, SUM_LEN, 'one long word is cut where it falls');
  assert.equal(clip('short'), 'short');
});
