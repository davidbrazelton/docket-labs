// Tests for the Merge card under a plain merge ask (index.html, #853, #951) and mark_turn's check of the pull
// request before it marks "merge" (reports.mjs, #951), and the card while checks still run (#996). Run with: npm test
// The page is one file with no modules, so the part under test is read out of it between its markers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mergeAskRefusal, mergeAskReply, mergeAskPrs } from '../reports.mjs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = page.indexOf('// ---------- merge ask');
const end = page.indexOf('// end of merge ask');
assert.ok(start > 0 && end > start, 'the merge ask part of index.html has moved or lost its markers');
const S = { prs: {}, asks: {} };
const prState = (p) => p.status === 'open' && p.draft ? 'draft' : p.status;
// the open asks a session's row carries (#1515), as the page reads them
const rows = {}, rowById = (id) => rows[id];
const { openAsks, keepsAsks } = new Function('S', ['openAsks', 'keepsAsks'].map((n) => page.match(new RegExp(`^const ${n} = .*$`, 'm'))[0]).join('\n') + '\nreturn { openAsks, keepsAsks };')(S);
const { mergeAskOf, MERGE_FIX } = new Function('S', 'prState', 'document', 'rowById', 'openAsks', 'keepsAsks', page.slice(start, end) + '\nreturn { mergeAskOf, MERGE_FIX };')(S, prState, { addEventListener() {} }, rowById, openAsks, keepsAsks);

const mine = (number, extra = {}) => ({ number, mine: true, status: 'open', draft: false, checks: '', url: `https://github.com/o/r/pull/${number}`, ...extra });
const markMerge = (pr) => ({ k: 'tool', id: 't1', name: 'mcp__portal__mark_turn', input: { label: 'merge', pr } });
const reply = (text) => ({ k: 'text', id: 'm1:0', text });
const done = { k: 'result' };

test('a marked merge ask with its pull request open gets the Merge card', () => {
  S.prs.a = [mine(940)];
  const m = mergeAskOf('a', [{ k: 'user' }, markMerge(940), reply('Say merge and I will merge pull request #940.'), done]);
  assert.equal(m.pr.number, 940);
  assert.equal(m.fix, undefined);
});

test('the asked pull request turned conflicting: the card stays and offers the fix (#951, the case of #940)', () => {
  S.prs.a = [mine(940, { status: 'conflict' })];
  const m = mergeAskOf('a', [markMerge(940), reply('Say merge and I will merge pull request #940.'), done]);
  assert.equal(m?.fix, 'conflict');
  assert.match(MERGE_FIX.conflict.say(940), /#940 now has a conflict/);
  S.prs.a = [mine(940, { checks: 'fail' })];
  assert.equal(mergeAskOf('a', [markMerge(940), done])?.fix, 'checks');
});

test('another open pull request of its own no longer hides the card (#951)', () => {
  S.prs.a = [mine(930), mine(940, { checks: 'pass' })];
  assert.equal(mergeAskOf('a', [markMerge(940), done])?.pr.number, 940);
});

test('a final reply ending on the plain ask gets the card without mark_turn (#951)', () => {
  S.prs.a = [mine(940)];
  const m = mergeAskOf('a', [{ k: 'user' }, reply('Pull request #940 is open.\n\nSay merge and I will merge pull request #940.'), done]);
  assert.equal(m?.pr.number, 940);
  assert.equal(m.ask.id, 'm1:0');
  // not when the turn marked something else, nor when the reply asks something more after it
  assert.equal(mergeAskOf('a', [{ k: 'tool', id: 't', name: 'mcp__portal__mark_turn', input: { label: 'reply' } }, reply('Say merge and I will merge pull request #940.'), done]), null);
  assert.equal(mergeAskOf('a', [reply('Say merge and I will merge pull request #940. Or should I wait?'), done]), null);
});

test('no card while the turn runs, after a message, for a merged, draft or someone else\'s pull request', () => {
  S.prs.a = [mine(940)];
  assert.equal(mergeAskOf('a', [markMerge(940)]), null, 'turn still running');
  assert.equal(mergeAskOf('a', [markMerge(940), done, { k: 'user' }]), null, 'answered');
  for (const p of [mine(940, { status: 'merged' }), mine(940, { draft: true }), mine(940, { mine: false }), mine(941)]) {
    S.prs.a = [p];
    assert.equal(mergeAskOf('a', [markMerge(940), done]), null, JSON.stringify(p));
  }
});

test('mark_turn "merge" is refused for a pull request that cannot merge now, with what to do (#951)', () => {
  assert.equal(mergeAskRefusal(null, 940), '', 'GitHub could not say: marked');
  assert.equal(mergeAskRefusal({ status: 'unknown' }, 940), '');
  assert.equal(mergeAskRefusal({ status: 'open', checks: 'pass' }, 940), '');
  assert.equal(mergeAskRefusal({ status: 'open', checks: 'pending' }, 940), '', 'the card shows once checks pass');
  const conflict = mergeAskRefusal({ status: 'conflict' }, 940);
  assert.match(conflict, /^Not marked: pull request #940 has a conflict/);
  assert.match(conflict, /package\.json/);
  assert.match(conflict, /mark_turn with label "merge" again/);
  assert.match(mergeAskRefusal({ status: 'open', draft: true }, 940), /is a draft/);
  assert.match(mergeAskRefusal({ status: 'open', checks: 'fail' }, 940), /failing checks/);
  assert.match(mergeAskRefusal({ status: 'merged' }, 940), /already merged/);
  assert.match(mergeAskRefusal({ status: 'closed' }, 940), /is closed/);
});

test('server.mjs checks the asked pull request before it marks "merge" (#951)', () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const i = src.indexOf("tool('mark_turn',");
  const body = src.slice(i, src.indexOf("tool('set_parent',", i));
  assert.match(body, /now = await Promise\.all\(prs\.map\(\(n\) => askedPrNow\(parent, n\)\)\), why = prs\.map\(\(n, i\) => mergeAskRefusal\(now\[i\], n\)\)\.find\(Boolean\)/);
  assert.match(body, /mergeAskReply\(now, prs\)/);
  assert.match(body, /prs: z\.array/, 'mark_turn takes prs (#1457)');
  assert.ok(body.indexOf('mergeAskRefusal') < body.indexOf('parent.turnSaid = label'), 'checked before the label is kept');
});

test('checks still running: the card shows at once and asks the session to merge once they pass (#996, the case of #850)', () => {
  // a child's merge ask right after the push, in another repository, asked again on a turn a finished job woke
  S.prs.a = [mine(850, { checks: 'pending', url: 'https://github.com/o/other/pull/850' })];
  const evs = [{ k: 'user' }, markMerge(850), reply('Say merge and I will merge pull request #850.'), done];
  let m = mergeAskOf('a', evs);
  assert.equal(m?.pr.number, 850);
  assert.equal(m.fix, 'pending');
  assert.match(MERGE_FIX.pending.btn, /Merge when checks pass/);
  assert.match(MERGE_FIX.pending.say(850), /^merge once the checks on pull request #850 pass/);
  m = mergeAskOf('a', [...evs, { k: 'text', id: 'm2:0', text: 'The search finished.\n\nSay merge and I will merge pull request #850.' }, done]);
  assert.equal(m?.fix, 'pending', 'the repeated ask on a woken turn');
  assert.equal(m.ask.id, 'm2:0');
  S.prs.a[0].checks = 'pass';
  assert.equal(mergeAskOf('a', evs).fix, undefined, 'plain Merge once they pass');
});

test('mark_turn "merge" tells the session what the button sends while checks run (#996)', () => {
  assert.match(mergeAskReply({ status: 'open', checks: 'pending' }, 850), /Merge when checks pass/);
  assert.match(mergeAskReply({ status: 'open', checks: 'pending' }, 850), /wait_until/);
  assert.match(mergeAskReply({ status: 'open', checks: 'pass' }, 850), /sends "merge"/);
  assert.match(mergeAskReply(null, 850), /sends "merge"/);
});

// Several of its own in merge order, stacked: #1456's base is #1452's branch (#1457).
const markMerges = (prs) => ({ k: 'tool', id: 't2', name: 'mcp__portal__mark_turn', input: { label: 'merge', prs } });

test('several pull requests in merge order get one card naming them in order (#1457)', () => {
  S.prs.a = [mine(1452, { checks: 'pass' }), mine(1456, { base: 'merge-card-a' })];
  const evs = [{ k: 'user' }, markMerges([1452, 1456]), reply('Say merge and I will merge pull requests #1452, then #1456.'), done];
  const m = mergeAskOf('a', evs);
  assert.deepEqual(m?.prs.map((p) => p.number), [1452, 1456]);
  assert.equal(m.pr.number, 1452);
  assert.equal(m.fix, undefined, 'the stacked one, based on the first one\'s branch, does not stop it');
  // the order the session gave is kept
  assert.deepEqual(mergeAskOf('a', [markMerges([1456, 1452]), done]).prs.map((p) => p.number), [1456, 1452]);
  // the same ask in words, with no mark_turn
  assert.deepEqual(mergeAskOf('a', [{ k: 'user' }, reply('Both are open.\n\nSay merge and I will merge pull requests #1452, then #1456.'), done])?.prs.map((p) => p.number), [1452, 1456]);
});

test('no card for the set when one of them is not the session\'s own and open (#1457)', () => {
  for (const p of [mine(1456, { status: 'merged' }), mine(1456, { draft: true }), mine(1456, { mine: false })]) {
    S.prs.a = [mine(1452), p];
    assert.equal(mergeAskOf('a', [markMerges([1452, 1456]), done]), null, JSON.stringify(p));
  }
  S.prs.a = [mine(1452)];
  assert.equal(mergeAskOf('a', [markMerges([1452, 1456]), done]), null, 'one not seen at all');
});

test('the set: a conflict or failing checks on any one makes it the fix card for that one; running checks wait (#1457)', () => {
  S.prs.a = [mine(1452), mine(1456, { status: 'conflict' })];
  let m = mergeAskOf('a', [markMerges([1452, 1456]), done]);
  assert.equal(m.fix, 'conflict');
  assert.equal(m.pr.number, 1456);
  S.prs.a = [mine(1452, { checks: 'fail' }), mine(1456)];
  m = mergeAskOf('a', [markMerges([1452, 1456]), done]);
  assert.equal(m.fix, 'checks');
  assert.equal(m.pr.number, 1452);
  S.prs.a = [mine(1452, { checks: 'pass' }), mine(1456, { checks: 'pending' })];
  m = mergeAskOf('a', [markMerges([1452, 1456]), done]);
  assert.equal(m.fix, 'pending');
  assert.match(MERGE_FIX.pending.say('1452,1456'), /^merge #1452, then #1456 once the checks on them pass/);
  assert.match(MERGE_FIX.pending.say(850), /^merge once the checks on pull request #850 pass/, 'one stays as it was');
});

test('mark_turn "merge" with prs: the list in order, and what the button does (#1457)', () => {
  assert.deepEqual(mergeAskPrs({ prs: [1452, 1456] }), [1452, 1456]);
  assert.deepEqual(mergeAskPrs({ pr: 940 }), [940]);
  assert.deepEqual(mergeAskPrs({ pr: 940, prs: [1452, 1456, 1452] }), [1452, 1456], 'prs wins, each once');
  assert.deepEqual(mergeAskPrs({}), []);
  const r = mergeAskReply([{ status: 'open', checks: 'pass' }, { status: 'open', checks: '' }], [1452, 1456]);
  assert.match(r, /pull requests #1452, then #1456/);
  assert.match(r, /sends "merge"/);
  assert.match(r, /in that order/);
  assert.match(mergeAskReply([{ status: 'open', checks: 'pass' }, { status: 'open', checks: 'pending' }], [1452, 1456]), /Merge when checks pass.*wait_until/);
  assert.equal(mergeAskReply([{ status: 'open', checks: 'pass' }], [940]), mergeAskReply({ status: 'open', checks: 'pass' }, 940), 'a list of one reads as one');
});

// The case of #1501 (#1512): the last ask came seconds after Docket updated itself, and the reloaded page had no entry
// for the pull request yet, so the card waited on a list that had not loaded.
test('an accepted merge ask gets the card before the pull request list has it (#1512)', () => {
  const accepted = (pr, result) => ({ ...markMerge(pr), status: 'done', result });
  S.prs.a = [];
  let m = mergeAskOf('a', [{ k: 'user' }, accepted(1501, 'A Merge button for pull request #1501 shows under your reply while Docket sees it open, not a draft and without a conflict. A click sends "merge" as the user\'s message.'), reply('Say merge and I will merge pull request #1501.\n\n*Terms used: pull request, merge.*'), done]);
  assert.equal(m?.pr.number, 1501);
  assert.equal(m.fix, undefined);
  assert.ok(m.pr.standIn);
  delete S.prs.a; // a session the page never loaded links for
  m = mergeAskOf('a', [accepted(1501, 'A Merge button for pull request #1501 shows under your reply while Docket sees it open, not a draft and without a conflict. Its checks are still running, so for now the button says "Merge when checks pass"'), done]);
  assert.equal(m?.fix, 'pending', 'checks running as mark_turn saw them');
  // once the list has it, the list decides
  S.prs.a = [mine(1501, { status: 'merged' })];
  assert.equal(mergeAskOf('a', [accepted(1501, 'A Merge button…'), done]), null, 'merged since');
  S.prs.a = [mine(1501, { status: 'conflict' })];
  assert.equal(mergeAskOf('a', [accepted(1501, 'A Merge button…'), done])?.fix, 'conflict');
  // no stand-in for a refused mark_turn, nor for a plain reply with no mark_turn
  S.prs.a = [];
  assert.equal(mergeAskOf('a', [{ ...markMerge(1501), status: 'error', result: 'Not marked: pull request #1501 has a conflict' }, done]), null);
  assert.equal(mergeAskOf('a', [reply('Say merge and I will merge pull request #1501.'), done]), null);
});

test('an accepted merge ask ends the session\'s own wait for those checks, so its note does not start a turn (#1512)', () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const i = src.indexOf("tool('mark_turn',");
  const body = src.slice(i, src.indexOf("tool('set_parent',", i));
  assert.ok(body.indexOf('dropMergeAskWaits(parent, prs') > body.indexOf('parent.turnSaid = label; parent.turnPr'), 'only once the ask is accepted');
  assert.match(body, /Docket stopped your wait for the checks/);
});

// #1515: Docket keeps a marked merge ask open (asks.mjs). Its notes are user events in the chat (a child's report, a
// wait_until answer, a Docket-state note), and each starts a turn; the card no longer goes with them.
const keptAsk = (prs, extra = {}) => ({ id: `merge:b:1`, kind: 'merge', session: 'b', client: 'c', waitsFor: { prs, repo: 'o/r' }, at: 1, ref: 't1', ...extra });
const note = (text) => ({ k: 'user', text: `(From Docket: ${text})` });
const asked = [{ k: 'user' }, { ...markMerge(1515), status: 'done', result: 'A Merge button…' }, reply('Say merge and I will merge pull request #1515.'), done];

test('a kept merge ask keeps its card through a child report, a wait answer and a Docket-state note (#1515)', () => {
  S.prs.b = [mine(1515)];
  rows.b = { id: 'b', asks: [keptAsk([1515])] };
  for (const n of ['Session "Fix tests" reports: done.', 'wait_until: pull request #1515 checks passed.', '(Docket state: branch open-asks, pull request #1515, checks passing)']) {
    const evs = [...asked, note(n), reply('Noted.'), done];
    const m = mergeAskOf('b', evs);
    assert.equal(m?.pr.number, 1515, n);
    assert.equal(m.ask.id, 't1', 'the same card as before the note, so a click already made still counts');
    assert.ok(mergeAskOf('b', [...asked, note(n)]), 'and while the turn the note woke still runs');
  }
  // before Docket kept asks, the note took it away (still so for a server that keeps none)
  delete rows.b.asks;
  assert.equal(mergeAskOf('b', [...asked, note('wait_until: …'), reply('Noted.'), done]), null);
});

test('the card goes once Docket ends the ask: the person\'s message, merged or closed, or another label (#1515)', () => {
  S.prs.b = [mine(1515)];
  rows.b = { id: 'b', asks: [] }; // ended on the server, whatever the chat still shows
  assert.equal(mergeAskOf('b', asked), null);
  S.asks.b = [keptAsk([1515])]; // an 'asks' message wins over the row
  assert.equal(mergeAskOf('b', asked)?.pr.number, 1515);
  S.asks.b = [];
  assert.equal(mergeAskOf('b', asked), null);
  delete S.asks.b;
  // merged in the list: no card even with the ask kept (the server ends it on its next look)
  rows.b = { id: 'b', asks: [keptAsk([1515])] };
  S.prs.b = [mine(1515, { status: 'merged' })];
  assert.equal(mergeAskOf('b', asked), null);
  // a plain reply's ask (#951) still goes by the chat
  S.prs.b = [mine(1515)];
  rows.b = { id: 'b', asks: [] };
  assert.equal(mergeAskOf('b', [{ k: 'user' }, reply('Say merge and I will merge pull request #1515.'), done])?.pr.number, 1515);
});

test('a kept ask stands in before the list loads, with its checks as mark_turn saw them (#1512, #1515)', () => {
  delete S.prs.b;
  rows.b = { id: 'b', asks: [keptAsk([1515], { pending: true })] };
  const m = mergeAskOf('b', [note('a sign-in finished'), done]);
  assert.ok(m?.pr.standIn);
  assert.equal(m.fix, 'pending');
  rows.b = { id: 'b', asks: [keptAsk([1452, 1456])] };
  assert.deepEqual(mergeAskOf('b', [done]).prs.map((p) => p.number), [1452, 1456], 'several in merge order');
});

test('server.mjs keeps the merge ask: set and ended at the turn\'s end, ended by the person\'s message (#1515)', () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(!system && !from\) \{ endAsk\(s\.id, 'message'\);/, 'only the person\'s own message, never a note');
  const end = src.indexOf('if (!s.pingTurn) asksTurnEnd(s, err);'); // the merge ask and the question (#1524)
  assert.ok(end > 0 && end < src.indexOf('const endedQuietly = !quiet && endTurnMark(s, err)', end) && src.indexOf('const endedQuietly', end) - end < 200, 'before the result reaches the page');
  assert.match(src, /endMergedAsks\(links\)/, '/api/prs ends merged or closed ones');
  assert.match(src, /const hist = allHist\.filter\(\(r\) => !ids\.has\(r\.id\)\)\.map\(\(r\) => askRow\(/, 'a saved or cached list gets the asks of now');
  const i = src.indexOf("tool('mark_turn',"), body = src.slice(i, src.indexOf("tool('set_parent',", i));
  assert.match(body, /parent\.turnPrs = prs;/);
  assert.equal(body.match(/mergeAskEnding\(parent\.id, label\)/g)?.length, 2, 'another label is told it ends the ask, and how to keep it');
  assert.ok(body.indexOf('parent.turnMarked = true') < body.indexOf("if (!label) return"), 'any accepted mark counts, even one with only outcome or needs');
});
