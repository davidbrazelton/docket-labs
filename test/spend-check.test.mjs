// Tests for spend-check.mjs, the weekly spend check (#1078): each detector on made-up rows. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWeek, gearFinding, agentFinding, longFinding, cacheFinding, scheduleCosts, scheduleFindings, shortFinding, setupFinding, titleKind, whereItWent, spendCheck, reportText, readStep, SPEND_CHECK } from '../spend-check.mjs';

const GEARS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
const RATES = {
  'claude-opus-5-5': { input: 5, output: 25, cacheRead: 0.2, cacheWrite5m: 6.25, cacheWrite1h: 10 },
  'claude-sonnet-5-5': { input: 2.5, output: 12.5, cacheRead: 0.2, cacheWrite5m: 3.125, cacheWrite1h: 5 },
  'claude-haiku-5-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25, cacheWrite1h: 2 },
};
const rates = (m) => RATES[m] || null;
const week = { from: '2026-11-30', to: '2026-12-06' };
const row = (o) => ({ Source: 'main', Model: 'claude-opus-5-5', Turns: 10, InputTokens: 1000, OutputTokens: 5000, CacheRead: 0, CacheCreate: 0, Cost: 1, ...o });
const ctx = (o) => ({ ...week, rows: [], steps: [], schedules: [], gearIds: GEARS, gearNames: ['Haiku 5.5', 'Sonnet 5.5', 'Opus 5.5'], rates, titles: {}, ...o });

test('the week is the last whole Monday to Sunday, named for the Monday after it', () => {
  assert.deepEqual(checkWeek(new Date(2026, 11, 10, 9)), { from: '2026-11-30', to: '2026-12-06', day: '2026-12-07' }); // a Thursday
  assert.deepEqual(checkWeek(new Date(2026, 11, 7, 8)), { from: '2026-11-30', to: '2026-12-06', day: '2026-12-07' }, 'on the Monday itself');
  assert.deepEqual(checkWeek(new Date(2026, 11, 6, 23)), { from: '2026-11-23', to: '2026-11-29', day: '2026-11-30' }, 'a Sunday is still in its week');
});

test('reading and searching on the top gear is priced at the gear below, on the session\'s own tokens', () => {
  const rows = [row({ SessionId: 'a', Date: '2026-12-01', CacheRead: 1e6 })];
  const steps = [
    { SessionId: 'a', Date: '2026-12-01', Tool: 'Read', Detail: '', Steps: 4, Cost: 2 },
    { SessionId: 'a', Date: '2026-12-01', Tool: 'Bash', Detail: 'git log', Steps: 1, Cost: 1 },
    { SessionId: 'a', Date: '2026-12-01', Tool: 'Edit', Detail: '', Steps: 3, Cost: 5 }, // not a read
    { SessionId: 'a', Date: '2026-11-20', Tool: 'Read', Detail: '', Steps: 1, Cost: 9 }, // another week
  ];
  const [f] = gearFinding(ctx({ rows, steps }));
  // Opus list: 1000*5 + 5000*25 + 1e6*0.2 = 330000 / 1e6; Sonnet: 1000*2.5 + 5000*12.5 + 1e6*0.2 = 265000. Share saved 65/330.
  assert.equal(f.kind, 'gear');
  assert.equal(f.weekly, Math.round(3 * (65 / 330) * 100) / 100);
  assert.match(f.title, /\$3\.00/);
  assert.deepEqual(f.sessions, ['a']);
  assert.equal(readStep({ Tool: 'Bash', Detail: 'npm test' }), false);
});

test('helper agents on the top gear are priced at the gear below, with a button to move them (#1834)', () => {
  const rows = [
    row({ SessionId: 'a', Date: '2026-12-01', Source: 'agent', CacheRead: 1e6, Cost: 4 }),
    row({ SessionId: 'b', Date: '2026-12-02', Source: 'agent', CacheRead: 1e6, Cost: 1 }),
    row({ SessionId: 'c', Date: '2026-12-02', Source: 'agent', Model: 'claude-sonnet-5-5', Cost: 9 }), // already lower
    row({ SessionId: 'd', Date: '2026-12-02', Cost: 9 }), // the session itself
    row({ SessionId: 'a', Date: '2026-11-20', Source: 'agent', Cost: 9 }), // another week
  ];
  const keys = { gearKeys: ['haiku', 'sonnet', 'opus'] };
  const [f] = agentFinding(ctx({ rows, ...keys }));
  assert.equal(f.kind, 'agents');
  assert.equal(f.weekly, Math.round(5 * (65 / 330) * 100) / 100);
  assert.match(f.title, /Helper agents on Opus 5\.5 cost \$5\.00/);
  assert.deepEqual(f.sessions, ['a', 'b']);
  assert.deepEqual(f.action, { kind: 'agent-gear', gear: 'sonnet', name: 'Sonnet 5.5', id: 'a' });
  assert.deepEqual(agentFinding(ctx({ rows, ...keys, agentGear: 'sonnet' })), [], 'none once the desk runs its agents lower');
  assert.equal(agentFinding(ctx({ rows, ...keys, agentGear: 'opus' })).length, 1, 'the top gear named is no change');
});

test('a session that ran on a lower gear at all is left out of the gear finding', () => {
  const rows = [row({ SessionId: 'a', Date: '2026-12-01' }), row({ SessionId: 'a', Date: '2026-12-02', Model: 'claude-sonnet-5-5' })];
  assert.deepEqual(gearFinding(ctx({ rows, steps: [{ SessionId: 'a', Date: '2026-12-01', Tool: 'Read', Cost: 3 }] })), []);
});

test('long sessions: from the third day on, cache reads over a fresh start are the saving', () => {
  const big = (d) => row({ SessionId: 'L', Date: d, Turns: 10, InputTokens: 0, CacheRead: 2e6, CacheCreate: 0, Cost: 5 }); // 200k a call
  const rows = [big('2026-11-30'), big('2026-12-01'), big('2026-12-02'), big('2026-12-03'), row({ SessionId: 'S', Date: '2026-12-02', CacheRead: 2e6 })];
  const [f] = longFinding(ctx({ rows, titles: { L: 'Rebuild the pricing tables' } }));
  // Days 3 and 4 count: 2e6 * (1 - 20k/200k) * 0.2 / 1e6 = 0.36 each.
  assert.equal(f.weekly, 0.72);
  assert.deepEqual(f.sessions, ['L']);
  assert.match(f.lines[0], /Rebuild the pricing tables.*4 days.*200k/);
  assert.deepEqual(longFinding(ctx({ rows: rows.map((r) => ({ ...r, CacheRead: 2e5 })) })), [], 'a small context is not a long-session finding');
});

test('cache expiries: the re-write over a read, only for contexts keep-warm would keep, and the action follows the cache length', () => {
  const rows = [row({ SessionId: 'c', Date: '2026-12-02', Turns: 10, InputTokens: 0, CacheRead: 1e6, CacheExpiry: 2 }), // 100k a call
    row({ SessionId: 'd', Date: '2026-12-02', Turns: 10, InputTokens: 0, CacheRead: 1e5, CacheExpiry: 5 })]; // 10k: too small
  const [five] = cacheFinding(ctx({ rows, cacheTtl: 300 }));
  assert.equal(five.weekly, Math.round(2 * 1e5 * (6.25 - 0.2) / 1e6 * 100) / 100);
  assert.deepEqual(five.action, { kind: 'cache-1h' });
  assert.match(five.title, /^2 cache expiries/);
  const [hour] = cacheFinding(ctx({ rows, cacheTtl: 3600 }));
  assert.equal(hour.weekly, Math.round(2 * 1e5 * (10 - 0.2) / 1e6 * 100) / 100);
  assert.equal(hour.action.kind, 'session');
  assert.equal(hour.docket, true);
});

test('schedules: cost a run and a week from their runs\' sessions; only those running more than weekly are findings', () => {
  const rows = [row({ SessionId: 'r1', Date: '2026-12-01', Cost: 2 }), row({ SessionId: 'r2', Date: '2026-12-02', Cost: 2 }), row({ SessionId: 'w1', Date: '2026-12-01', Cost: 3 })];
  const runs = (ids, from) => ids.map((sessionId, i) => ({ sessionId, at: new Date(2026, 10, from + i * 2, 9).toISOString() }));
  const daily = { id: 'daily', title: 'Daily log rebuild', enabled: true, runs: runs(['r1', 'r2', ...Array.from({ length: 10 }, (_, i) => `x${i}`)], 10) };
  const weekly = { id: 'weekly', title: 'Monday tidy', enabled: true, runs: runs(['w1'], 30) };
  const list = scheduleCosts(ctx({ rows, schedules: [daily, weekly] }));
  assert.equal(list[0].id, 'daily');
  assert.equal(list[0].runs, 12);
  assert.equal(list[0].weekly, 1, '$4 over 4 weeks');
  const found = scheduleFindings(ctx({ rows: [...rows, ...Array.from({ length: 10 }, (_, i) => row({ SessionId: `x${i}`, Date: '2026-11-25', Cost: 1 }))], schedules: [daily, weekly] }));
  assert.equal(found.length, 1);
  assert.equal(found[0].weekly, 1.75, 'half of $14 over 4 weeks');
  assert.deepEqual(found[0].action, { kind: 'schedule', id: 'daily' });
});

test('short children come from the start-cost tally, with splitting off as the action only while it is on', () => {
  const rows = [
    row({ SessionId: 'k1', Date: '2026-12-01', Starts: 1, StartCost: 0.6, Child: 1, ShortChild: 1 }),
    row({ SessionId: 'k2', Date: '2026-12-02', Starts: 1, StartCost: 0.6, Child: 1, ShortChild: 1 }),
    row({ SessionId: 'k3', Date: '2026-12-02', Starts: 1, StartCost: 0.6, Child: 1 }),
  ];
  const [f] = shortFinding(ctx({ rows, split: true }));
  assert.equal(f.weekly, 1.2);
  assert.deepEqual(f.action, { kind: 'split-off' });
  assert.match(f.lines[0], /2 of 3 child sessions/);
  assert.equal(shortFinding(ctx({ rows, split: false }))[0].action, null);
});

test('the setup check\'s monthly figure becomes a weekly one', () => {
  assert.deepEqual(setupFinding(ctx({ setup: null })), []);
  assert.equal(setupFinding(ctx({ setup: { slimMonthly: 30, slim: 12000 } }))[0].weekly, 7);
});

test('titles of one kind match without their numbers', () => {
  assert.equal(titleKind('Plan review #41'), titleKind('Plan review #57'));
  assert.equal(titleKind('Daily activity log 2026-12-01'), titleKind('Daily activity log 2026-12-02'));
  assert.notEqual(titleKind('Plan review'), titleKind('Fix the build'));
});

test('where it went: totals, budget days and recurring kinds', () => {
  const rows = [
    row({ SessionId: 'p1', Date: '2026-12-01', Cost: 40, Group: 'Ops' }), row({ SessionId: 'p2', Date: '2026-11-20', Cost: 10 }), row({ SessionId: 'p3', Date: '2026-11-12', Cost: 10 }),
    row({ SessionId: 'q', Date: '2026-12-02', Cost: 5, Group: 'Ops' }),
  ];
  const titles = { p1: 'Plan review #1', p2: 'Plan review #2', p3: 'Plan review #3', q: 'Fix the build' };
  const w = whereItWent(ctx({ rows, titles, budget: 30 }));
  assert.equal(w.total, 45);
  assert.equal(w.sessions, 2);
  assert.equal(w.budgetDays, 1);
  assert.deepEqual(w.byGroup[0], { name: 'Ops', cost: 45 });
  assert.equal(w.recurring.length, 1);
  assert.equal(w.recurring[0].sessions, 3);
  assert.equal(w.recurring[0].week, 40);
  assert.equal(whereItWent(ctx({ rows, titles })).budgetDays, null, 'no budget: nothing to say');
});

test('the check ranks findings by the saving, drops the small ones, and the report says each one\'s rule', () => {
  const rows = [
    row({ SessionId: 'k1', Date: '2026-12-01', Starts: 1, StartCost: 3, Child: 1, ShortChild: 1, Cost: 3 }),
    row({ SessionId: 'c', Date: '2026-12-02', Turns: 10, InputTokens: 0, CacheRead: 1e6, CacheExpiry: 20, Cost: 4 }),
  ];
  const check = spendCheck(ctx({ rows, cacheTtl: 300, split: true, setup: { slimMonthly: 2, slim: 5000 } }));
  assert.deepEqual(check.findings.map((f) => f.kind), ['cache', 'short'], 'the setup finding, under $1 a week, is left out');
  assert.ok(check.findings[0].weekly > check.findings[1].weekly);
  assert.equal(check.weekly, Math.round((check.findings[0].weekly + check.findings[1].weekly) * 100) / 100);
  const text = reportText('Northwind', check, { titles: { c: 'Big review' }, made: new Date(2026, 11, 7, 9) });
  assert.match(text, /^# Weekly spend check: Northwind, 2026-11-30 to 2026-12-06/);
  assert.match(text, /no AI call/);
  assert.match(text, /## 1\. .*cache expiries.*a week/);
  assert.match(text, /\*How it is priced:\*/);
  assert.match(text, /"Big review" \(c\)/);
  assert.ok(SPEND_CHECK.min > 0);
});

// ---------- the opt-in weekly spend review ----------
import { REVIEW, reviewScheduleId, isReviewSchedule, reviewEstimate, estimateWords, capStep, capMessage, REVIEW_PROMPT, reviewContext } from '../spend-check.mjs';

test('the review is one schedule per desk, with an id the scheduler takes', () => {
  assert.equal(reviewScheduleId('north_wind 2'), 'spend-review-north-wind-2');
  assert.match(reviewScheduleId('Acme'), /^[a-z0-9][a-z0-9-]{1,60}$/);
  assert.equal(isReviewSchedule('spend-review-acme'), true);
  assert.equal(isReviewSchedule('daily-log'), false);
  assert.equal(REVIEW.cron, '0 8 * * 1', 'Monday at 8');
});

test('the estimate before it is on: a typical run at the start gear\'s prices, then its own last runs', () => {
  const first = reviewEstimate({ rates: RATES['claude-sonnet-5-5'] });
  assert.equal(first.basis, 'prices');
  assert.ok(first.perRun > 0.3 && first.perRun < 1.5, `about a dollar a run, got ${first.perRun}`);
  assert.ok(Math.abs(first.monthly - first.perRun * 52 / 12) < 0.02, 'a month is 52 runs over 12 months');
  assert.match(estimateWords(first), /^About \$0\.\d\d a run, about \$\d\.\d\d a month on this desk's prices\.$/);
  const later = reviewEstimate({ runs: [1.2, 0.8, 1, 1, 5], rates: RATES['claude-sonnet-5-5'] });
  assert.deepEqual([later.perRun, later.basis, later.runs], [1, 'runs', 4], 'the last 4 runs only');
  assert.match(estimateWords(later), /from its last 4 runs/);
});

test('the cap: write up at the limit, stop for good at half as much again', () => {
  assert.equal(capStep({ cost: 1.99, cap: 2 }), null);
  assert.equal(capStep({ cost: 2, cap: 2 }), 'wrap');
  assert.equal(capStep({ cost: 2.5, cap: 2, capped: true }), null, 'writing up');
  assert.equal(capStep({ cost: 3, cap: 2, capped: true }), 'stop');
  assert.equal(capStep({ cost: 9, cap: 0 }), null, 'no cap: never');
  assert.match(capMessage(2, 2.1), /\$2\.10.*\$2\.00 limit/);
});

test('the review reads the report and a few flagged sessions, and states its own cost', () => {
  assert.match(REVIEW_PROMPT, /at most 5 of the flagged sessions/);
  assert.match(REVIEW_PROMPT, /read_group_session \(whole_desk true\)/);
  assert.match(REVIEW_PROMPT, /what this review cost last month/);
  const rows = [row({ SessionId: 'c', Date: '2026-12-02', Turns: 10, InputTokens: 0, CacheRead: 1e6, CacheExpiry: 20, Cost: 4 })];
  const check = spendCheck(ctx({ rows, cacheTtl: 300 }));
  const text = reviewContext({ desk: 'Northwind', report: 'C:/data/spend-checks/northwind/2026-12-07.md', check, lastMonth: 3.4, runsLastMonth: 4, cap: 2, titles: { c: 'Big review' } });
  assert.match(text, /report: C:\/data\/spend-checks\/northwind\/2026-12-07\.md/);
  assert.match(text, /c \("Big review"\)/);
  assert.match(text, /cost \$3\.40 over the last 30 days \(4 runs\)/);
  assert.match(reviewContext({ desk: 'Northwind', report: '', check: null }), /no report for last week/);
});
