// Start fresh offers on the Usage page (#1836): read back from the events log, paired with their answers, and priced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOfferLog, pairOffers, priceOffers } from '../helper-offers.mjs';

const A = '11111111-2222-3333-4444-555555555555', B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', N = '99999999-8888-7777-6666-555555555555';
const LOG = [
  `2026-12-28T10:00:00.000Z  port 4400  cold wake`, `  "Big one" (${A}): 240k tokens, offered a fresh start`,
  `2026-12-28T10:00:30.000Z  port 4400  cold wake fresh start`, `  ${A} -> ${N}: 240k tokens`,
  `2026-12-28T11:00:00.000Z  port 4400  cold wake`, `  "Other" (${B}): 160k tokens, offered a fresh start`,
  `2026-12-28T11:00:05.000Z  port 4400  cold wake`, `  "Other" (${B}): 160k tokens, offered a fresh start`, // sent again before answering
  `2026-12-28T11:00:09.000Z  port 4400  cold wake continued`, `  ${B}`,
  `2026-12-28T12:00:00.000Z  port 4400  cold wake`, `  "Small" (${N}): 90k tokens, not offered (small)`,
  `2026-12-28T12:00:01.000Z  port 4400  something else`, `  detail`,
].join('\r\n');

test('offers and their answers are read back from the events log', () => {
  const ev = parseOfferLog(LOG);
  assert.deepEqual(ev.map((e) => e.kind), ['offered', 'fresh', 'offered', 'offered', 'here']);
  const offers = pairOffers(ev);
  assert.deepEqual(offers.map((o) => [o.id, o.outcome, o.tokens]), [[A, 'fresh', 240000], [B, 'here', 160000]]);
});

test('a fresh start long after the offer is not its answer, and an unanswered offer is unknown', () => {
  const ev = [{ at: 0, kind: 'offered', id: A, tokens: 1 }, { at: 3600e3, kind: 'fresh', id: A, tokens: 1 }];
  assert.equal(pairOffers(ev)[0].outcome, 'unknown');
});

test('offers are priced at the session\'s model, and an unanswered one with spend that day counts as Continue here', () => {
  const rows = [
    { SessionId: B, Client: 'd', Date: '2026-12-28', Source: 'main', Model: 'opus', Cost: 3 },
    { SessionId: B, Client: 'd', Date: '2026-12-27', Source: 'main', Model: 'opus', Cost: 9 },
  ];
  const writeCost = (tokens, rates, ttl) => (rates ? tokens * rates.w * (ttl >= 3600 ? 2 : 1) / 1e6 : null);
  const [o] = priceOffers({ offers: [{ id: B, at: Date.parse('2026-12-28T11:00:00Z'), tokens: 160000, outcome: 'unknown' }], rows,
    rates: (m) => (m === 'opus' ? { w: 5 } : null), ttlOf: () => 300, titleOf: () => 'Other', dateOf: () => '2026-12-28', writeCost, freshTokens: 30000 });
  assert.deepEqual(o, { id: B, client: 'd', date: '2026-12-28', at: o.at, tokens: 160000, outcome: 'here', inferred: true, reload: 0.8, fresh: 0.15, dayCost: 3, title: 'Other' });
});
