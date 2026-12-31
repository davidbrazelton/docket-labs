// Tests for checkin.mjs: offering a check-in for something that happens later (#1840), and when not to (#1896). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { phraseTimes, parseWhen, checkinDraft, checkinRefusal, checkinTurnedDown } from '../checkin.mjs';

const NOW = new Date(2026, 11, 28, 10, 0); // Monday 28 Dec 2026, 10:00 local
const first = (text) => phraseTimes(text, NOW)[0];
const local = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi).getTime();

test('hours and minutes count from now', () => {
  assert.equal(first('In the next 12 hours the relay worktree folder will be removed.').getTime(), local(2026, 11, 28, 22));
  assert.equal(first('It should finish within 2h.').getTime(), local(2026, 11, 28, 12));
  assert.equal(first('Give it about 30 minutes.'), undefined); // no in/within: not a plan
  assert.equal(first('The cache clears in 45 minutes.').getTime(), local(2026, 11, 28, 10, 45));
  assert.equal(first('Back in an hour.').getTime(), local(2026, 11, 28, 11));
});

test('days, weeks and months land at 9 in the morning', () => {
  assert.equal(first('Check back in a week once the rollout finishes.').getTime(), local(2027, 0, 4, 9));
  assert.equal(first('In 3 days the token expires.').getTime(), local(2026, 11, 31, 9));
  assert.equal(first('over the next few days').getTime(), local(2026, 11, 31, 9));
  assert.equal(first('in a couple of weeks').getTime(), local(2027, 0, 11, 9));
  assert.equal(first('in two months').getTime(), local(2027, 1, 28, 9));
  assert.equal(first('two days from now').getTime(), local(2026, 11, 30, 9));
});

test('named days', () => {
  assert.equal(first("Tomorrow's nightly run should pick it up.").getTime(), local(2026, 11, 29, 9));
  assert.equal(first('tomorrow afternoon').getTime(), local(2026, 11, 29, 13));
  assert.equal(first('It runs overnight.').getTime(), local(2026, 11, 29, 9));
  assert.equal(first('next week').getTime(), local(2027, 0, 4, 9));
  assert.equal(first('It should be merged by Friday.').getTime(), local(2027, 0, 1, 16));
  assert.equal(first('on Wednesday').getTime(), local(2026, 11, 30, 9));
  assert.equal(first('next Tuesday').getTime(), local(2027, 0, 5, 9)); // the day after tomorrow is "this" Tuesday
  assert.equal(first('by end of day').getTime(), local(2026, 11, 28, 17));
  assert.equal(first('by the end of the week').getTime(), local(2027, 0, 1, 16));
});

test('parseWhen reads dates and phrases', () => {
  assert.equal(parseWhen('2027-01-04T15:30', NOW).at.getTime(), local(2027, 0, 4, 15, 30));
  assert.equal(parseWhen('2027-01-04', NOW).at.getTime(), local(2027, 0, 4, 9));
  assert.equal(parseWhen('in 1 week', NOW).at.getTime(), local(2027, 0, 4, 9));
  assert.equal(parseWhen('1 week', NOW).at.getTime(), local(2027, 0, 4, 9));
  assert.equal(parseWhen('6 hours', NOW).at.getTime(), local(2026, 11, 28, 16));
  assert.equal(parseWhen('tomorrow morning', NOW).at.getTime(), local(2026, 11, 29, 9));
  assert.equal(parseWhen('next Monday', NOW).at.getTime(), local(2027, 0, 4, 9));
  assert.match(parseWhen('soonish', NOW).error, /not a time/);
  assert.match(parseWhen('in 5 minutes', NOW).error, /too soon/);
  assert.match(parseWhen('2026-12-01T09:00', NOW).error, /too soon/);
  assert.match(parseWhen('2028-06-01', NOW).error, /more than a year/);
});

test('only a session of its own, outside runs and plans, may offer one (#1896)', () => {
  assert.equal(checkinRefusal({}), '');
  assert.match(checkinRefusal({ child: true }), /^No card: the session that started this one/);
  assert.match(checkinRefusal({ run: true }), /^No card: this is a run/);
  assert.match(checkinRefusal({ plan: true }), /^No card: this session works in a plan/);
  assert.match(checkinRefusal({ turnedDown: true }), /^No card: the user already said No thanks/);
});

test('a No thanks carries over to the session that takes over the work (#1896)', () => {
  const card = (state) => ({ ev: { k: 'checkin', state } });
  const all = { a: { cards: [card('dismissed')] }, b: { handoffFrom: 'a' }, c: { handoffFrom: 'b', cards: [card('open')] },
    d: { cards: [card('added'), { ev: { k: 'offer', state: 'dismissed' } }] }, x: { handoffFrom: 'y' }, y: { handoffFrom: 'x' } };
  assert.equal(checkinTurnedDown(all, 'a'), true);
  assert.equal(checkinTurnedDown(all, 'c'), true, 'two handoffs on');
  assert.equal(checkinTurnedDown(all, 'd'), false, 'an added one, or another card turned down, is no No thanks');
  assert.equal(checkinTurnedDown(all, 'x'), false, 'a loop ends');
  assert.equal(checkinTurnedDown(all, 'gone'), false);
});

test('the tool asks for the refusal first, and nothing else makes a card (#1896)', () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const tool = src.slice(src.indexOf("tool('propose_checkin'")), run = tool.slice(tool.indexOf('async ({ when, what })'));
  assert.ok(run.indexOf('checkinRefused(') < run.indexOf('offerCheckin('));
  assert.equal(src.match(/\bofferCheckin\(/g).length, 2, 'its definition and the tool');
});

test('the draft points back at the session', () => {
  const d = checkinDraft({ what: 'Was the folder removed?', title: 'Relay cleanup', sessionId: 'abc-123' });
  assert.match(d, /"Relay cleanup" \(id abc-123\): Was the folder removed\?/);
  assert.match(d, /read_group_session/);
});
