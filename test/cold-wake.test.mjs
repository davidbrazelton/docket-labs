// Offering a fresh start before waking a big session whose cache has gone cold (#1677). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coldWake, coldOffer, writeCost, freshContext, COLD_WAKE } from '../cold-wake.mjs';
import { RESTART } from '../plan-driver.mjs';

const now = Date.parse('2026-12-15T12:00:00Z');
const hour = 3600000;
// a session at 150k whose 5-minute cache ran out an hour ago
const cold = { status: 'idle', tokens: 150000, lastReplyAt: now - hour, cacheTtl: 300, now };

test('the threshold is the cold restart of a plan coordinator', () => {
  assert.equal(COLD_WAKE.minTokens, RESTART.coldTokens);
});

test('a big session whose cache has expired is offered a fresh start', () => {
  assert.deepEqual(coldWake(cold), { due: true, why: 'cold' });
  assert.equal(coldWake({ ...cold, status: 'ended' }).due, true, 'one Docket would resume');
  assert.equal(coldWake({ ...cold, status: '' }).due, true, 'one not running at all');
});

test('size: under the threshold it just sends', () => {
  assert.equal(coldWake({ ...cold, tokens: COLD_WAKE.minTokens - 1 }).why, 'small');
  assert.equal(coldWake({ ...cold, tokens: COLD_WAKE.minTokens }).due, true);
  assert.equal(coldWake({ ...cold, tokens: 0 }).why, 'unknown');
  assert.equal(coldWake({ ...cold, lastReplyAt: 0 }).why, 'unknown');
});

test("cache age: while the cache lasts it just sends, by the session's own cache length", () => {
  assert.equal(coldWake({ ...cold, lastReplyAt: now - 299000 }).why, 'warm');
  assert.equal(coldWake({ ...cold, lastReplyAt: now - 300000 }).due, true);
  const hourCache = { ...cold, cacheTtl: 3600 };
  assert.equal(coldWake({ ...hourCache, lastReplyAt: now - 59 * 60000 }).why, 'warm');
  assert.equal(coldWake({ ...hourCache, lastReplyAt: now - 61 * 60000 }).due, true);
  assert.equal(coldWake({ ...cold, cacheTtl: 0, lastReplyAt: now - 200000 }).why, 'warm', 'no length known: 5 minutes');
});

test('exclusions: waiting on the user, pull requests in review, plan coordinators and plan tasks', () => {
  assert.equal(coldWake({ ...cold, asked: true }).why, 'asked');
  assert.equal(coldWake({ ...cold, openPrs: 1 }).why, 'pr');
  assert.equal(coldWake({ ...cold, coordinates: true }).why, 'coordinator');
  assert.equal(coldWake({ ...cold, holdsTask: true }).why, 'task');
});

test('the desk setting, other brands and a session that is not between turns', () => {
  assert.equal(coldWake({ ...cold, on: false }).why, 'off');
  assert.equal(coldWake({ ...cold, engine: 'codex' }).why, 'engine');
  assert.equal(coldWake({ ...cold, engine: '' }).due, true, 'no brand saved: Claude');
  assert.equal(coldWake({ ...cold, status: 'running' }).why, 'working');
  assert.equal(coldWake({ ...cold, status: 'requires_action' }).why, 'working');
  assert.equal(coldWake({ ...cold, busy: true }).why, 'busy');
});

test('the reload and fresh-start costs follow the cache length', () => {
  const rates = { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 };
  assert.equal(writeCost(150000, rates, 300), 0.94);
  assert.equal(writeCost(150000, rates, 3600), 1.5);
  assert.equal(writeCost(150000, { cacheWrite5m: 6.25 }, 3600), 0.94, 'no 1-hour price: the 5-minute one');
  assert.equal(writeCost(150000, null), null);
  const long = { ...rates, longPromptOver: 200000, longPrompt: { cacheWrite5m: 12.5, cacheWrite1h: 20 } };
  assert.equal(writeCost(150000, long, 3600), 1.5, 'under the long-prompt mark');
  assert.equal(writeCost(300000, long, 3600), 6, 'past it, the long-prompt price');
  const o = coldOffer({ ...cold, rates, model: 'claude-opus-5-5' });
  assert.deepEqual(o, { tokens: 150000, model: 'claude-opus-5-5', cacheTtl: 300, reload: 0.94, fresh: 0.19, coldSince: now - hour + 300000, idleMs: hour });
});

test("the fresh session's brief carries the first ask, the last reply and where the conversation is", () => {
  const t = freshContext({ oldTitle: 'Fix the login', oldId: 'abc', tokens: 152000, firstAsk: 'Fix the login page.', lastReply: 'Done: PR #12 is merged.', file: 'C:/home/abc.jsonl' });
  assert.match(t, /^\(From Docket: this session continues the work of the session "Fix the login" \(id abc\)/);
  assert.match(t, /about 152k tokens/);
  assert.match(t, /Fix the login page\./);
  assert.match(t, /Done: PR #12 is merged\./);
  assert.match(t, /C:\/home\/abc\.jsonl/);
  assert.ok(t.endsWith(')'));
  const long = freshContext({ lastReply: 'x'.repeat(9000) });
  assert.ok(long.length < 6000, 'a long last reply is cut');
  assert.match(freshContext({}), /\(none\)/);
});
