// The same-day pace note (#1835): today against a usual day, and what made the dearest session dear.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paceNote, whyDear, PACE } from '../pace-note.mjs';

const day = '2026-12-28';
const past = (n, cost) => ({ SessionId: 'old' + n, Date: `2026-12-${String(28 - n).padStart(2, '0')}`, Source: 'main', Cost: cost });
const usualDays = [1, 2, 3, 4, 5, 6].map((n) => past(n, 10)); // six days at $10

test('a day already past 1.5x a usual day, and $5 over it, gets a note naming the dearest session', () => {
  const rows = [...usualDays,
    { SessionId: 'a', Date: day, Source: 'main', Turns: 100, CacheRead: 2.4e7, InputTokens: 1e5, Cost: 14, CacheExpiry: 2 },
    { SessionId: 'b', Date: day, Source: 'main', Turns: 10, CacheRead: 1e5, Cost: 2 }];
  const n = paceNote({ rows, day, titles: { a: 'Big refactor' } });
  assert.equal(n.today, 16);
  assert.equal(n.usual, 10);
  assert.equal(n.times, 1.6);
  assert.equal(n.days, 6);
  assert.equal(n.top.id, 'a');
  assert.equal(n.top.title, 'Big refactor');
  assert.equal(n.top.share, 88);
  assert.deepEqual(n.top.why.map((w) => w.kind), ['context', 'expiry', 'turns']);
  assert.match(n.top.why[0].text, /241k tokens/);
});

test('no note on a usual day, a small overrun, or a desk with too little history', () => {
  assert.equal(paceNote({ rows: [...usualDays, { SessionId: 'a', Date: day, Source: 'main', Cost: 12 }], day }), null, 'under 1.5x');
  const cheap = [1, 2, 3, 4, 5].map((n) => past(n, 1));
  assert.equal(paceNote({ rows: [...cheap, { SessionId: 'a', Date: day, Source: 'main', Cost: 4 }], day }), null, '4x but only $3 over');
  assert.equal(paceNote({ rows: [past(1, 10), past(2, 10), { SessionId: 'a', Date: day, Source: 'main', Cost: 90 }], day }), null, `fewer than ${PACE.minDays} days`);
  assert.equal(paceNote({ rows: [...usualDays, past(20, 500), { SessionId: 'a', Date: day, Source: 'main', Cost: 12 }], day }), null, 'days before the window do not count');
});

test('helper agents that are most of a session\'s cost are named', () => {
  const why = whyDear([{ Source: 'main', Turns: 5, CacheRead: 1000, Cost: 1 }, { Source: 'agent', Cost: 3 }]);
  assert.deepEqual(why.map((w) => w.kind), ['agents', 'turns']);
  assert.match(why[0].text, /75%/);
});
