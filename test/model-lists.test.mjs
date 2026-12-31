// Each brand's model list (#1625): reading each brand's own list, the store and what counts as new, the gears against
// the list (a gone gear falls back to the nearest listed one, also through gateway.mjs), the ☰ notes (no price, a
// newer model than a gear, a gone gear, what an unpriced model has cost), the new-model cards and their answers (only
// what was picked changes), the cost marked estimated, and a price row added later repricing past replies. All lists
// here are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  baseId, modelParts, newerThan, claudeList, codexList, grokList, gatewayList, emptyStore, recordList, isNew, listOf,
  listedGears, nearestGear, ownPrice, costEstimated, modelNotes, unpricedUse, modelOffers, applyOffer, dropOverride, pickerModels, NEW_DAYS, normalizeStored,
} from '../model-lists.mjs';
import { withOverrides, setGearOverrides, gearsOf, findGear, topGearOf, GEARS } from '../gears.mjs';
import { visibleGears, usableGear, useModelLists, modelFor } from '../gateway.mjs';
import { sessionCost } from '../costs.mjs';

const DAY = 864e5, NOW = Date.parse('2027-03-10T12:00:00Z');
// Made-up gears, as gears.mjs shapes them.
const G = {
  claude: [{ id: 'claude-wren-2-0', name: 'Wren 2', key: 'wren' }, { id: 'claude-kite-2-1', name: 'Kite 2.1', key: 'kite' }, { id: 'claude-hawk-2-1', name: 'Hawk 2.1', key: 'hawk' }],
  codex: [{ id: 'gpt-7-pebble', name: 'GPT-7 Pebble', key: 'pebble' }, { id: 'gpt-7.1-stone', name: 'GPT-7.1 Stone', key: 'stone' }],
};
const gearsOfTest = (b) => G[b];
const PRICES = { pricing_periods: [
  { start_date: '2020-01-01', end_date: '2026-12-31', models: {}, families: {} },
  { start_date: '2027-01-01', end_date: null, models: {
    'claude-wren-2-0': { input: 1, output: 5, cacheRead: 0.1, cacheWrite5m: 1.25 },
    'claude-kite-2-1': { input: 3, output: 15, cacheRead: 0.3, cacheWrite5m: 3.75 },
    'claude-hawk-2-1': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25 },
    'claude-hawk-2': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25 },
    'gpt-7-pebble': { input: 0.5, output: 4, cacheRead: 0.05 },
    'grok-9': { input: 2, output: 10, cacheRead: 0.2 },
  } },
] };

test('a model id read as family and version, Bedrock and date suffixes left out', () => {
  assert.equal(baseId('us.anthropic.claude-hawk-2-1-v1:0'), 'claude-hawk-2-1');
  assert.equal(baseId('claude-wren-1-5-20260101'), 'claude-wren-1-5');
  assert.deepEqual(modelParts('claude-hawk-2-2'), { family: 'hawk', version: [2, 2] });
  assert.deepEqual(modelParts('claude-hawk-3'), { family: 'hawk', version: [3, 0] });
  assert.deepEqual(modelParts('gpt-7.2-stone'), { family: 'gpt-stone', version: [7, 2] });
  assert.deepEqual(modelParts('grok-9.1-build-fast'), { family: 'grok-build-fast', version: [9, 1] });
  assert.deepEqual(modelParts('grok-9'), { family: 'grok', version: [9] });
  assert.equal(modelParts('codex-auto-review'), null);
  assert.ok(newerThan('claude-hawk-2-2', 'claude-hawk-2-1'));
  assert.ok(newerThan('claude-hawk-3', 'claude-hawk-2-9'));
  assert.ok(!newerThan('claude-hawk-2-1', 'claude-hawk-2-1'));
  assert.ok(!newerThan('claude-owl-9-9', 'claude-hawk-2-1'), 'another family is never newer');
  assert.ok(newerThan('gpt-7.2-stone', 'gpt-7.1-stone') && !newerThan('gpt-7.2-pebble', 'gpt-7.1-stone'));
});

test('each brand\'s own list read into one shape', () => {
  // Claude: aliases count once, under the model they resolve to; the default row is left out.
  assert.deepEqual(claudeList([
    { value: 'default', resolvedModel: 'claude-hawk-2-1', displayName: 'Default (recommended)' },
    { value: 'hawk', resolvedModel: 'claude-hawk-2-1', displayName: 'Hawk 2.1' },
    { value: 'claude-owl-3-0', resolvedModel: 'claude-owl-3-0', displayName: 'Owl 3' },
    { value: 'claude-wren-1-5-20260101', displayName: 'Wren 1.5' },
    { value: 'claude-hawk-2-1', displayName: 'Hawk 2.1 again' },
  ]), [{ id: 'claude-hawk-2-1', name: 'Hawk 2.1' }, { id: 'claude-owl-3-0', name: 'Owl 3' }, { id: 'claude-wren-1-5', name: 'Wren 1.5' }]);
  // Codex: models_cache.json's slugs, hidden ones marked.
  assert.deepEqual(codexList({ models: [{ slug: 'gpt-7.2-stone', display_name: 'GPT-7.2 Stone', visibility: 'list' }, { slug: 'gpt-helper', visibility: 'hide' }, { display_name: 'no slug' }] }),
    [{ id: 'gpt-7.2-stone', name: 'GPT-7.2 Stone' }, { id: 'gpt-helper', name: 'gpt-helper', hidden: true }]);
  // Grok: what `grok models` printed, with the cache's names; the cache alone when nothing was printed.
  const cache = { models: { 'grok-9': { info: { name: 'Grok 9' } }, 'grok-9-fast': { info: { name: 'Grok 9 Fast', hidden: true } }, 'grok-8': { info: { name: 'Grok 8' } } } };
  const printed = 'You are logged in with grok.com.\n\nDefault model: grok-9\n\nAvailable models:\n  * grok-9 (default)\n  - grok-9.1\n';
  assert.deepEqual(grokList(cache, printed), [{ id: 'grok-9', name: 'Grok 9' }, { id: 'grok-9.1', name: 'grok-9.1' }]);
  assert.deepEqual(grokList(cache, '').map((m) => m.id), ['grok-9', 'grok-9-fast', 'grok-8']);
  assert.deepEqual(gatewayList(['a', 'a', '', 'b']), [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }]);
});

test('a model Docket knew, or one a newer model of its family replaces, is not new; the rest are New for two weeks', () => {
  const store = emptyStore();
  const models = [{ id: 'claude-hawk-2-1', name: 'Hawk 2.1' }, { id: 'claude-hawk-2-2', name: 'Hawk 2.2' }, { id: 'claude-owl-1-0', name: 'Owl 1' },
    { id: 'claude-owl-1-1', name: 'Owl 1.1' }, { id: 'claude-secret', name: 'x', hidden: true }];
  const fresh = recordList(store, { desk: 'acme', brand: 'claude', models, now: NOW, known: new Set(['claude-hawk-2-1']) });
  assert.deepEqual(fresh, ['claude-hawk-2-2', 'claude-owl-1-1']);
  assert.equal(store.seen.claude['claude-hawk-2-1'], 0);
  assert.equal(store.seen.claude['claude-owl-1-0'], 0, 'Owl 1.1 replaces it');
  assert.equal(store.seen.claude['claude-secret'], 0);
  assert.ok(isNew(store, 'claude', 'claude-hawk-2-2', NOW + DAY));
  assert.ok(!isNew(store, 'claude', 'claude-hawk-2-2', NOW + (NEW_DAYS + 1) * DAY));
  // Seen once is enough: another desk listing it later finds nothing new, and its first-seen time stays.
  assert.deepEqual(recordList(store, { desk: 'beta', brand: 'claude', models, now: NOW + 5 * DAY }), []);
  assert.equal(store.seen.claude['claude-hawk-2-2'], NOW);
  assert.equal(listOf(store, 'beta', 'claude').at, NOW + 5 * DAY);
  // An empty answer keeps the list fetched before (a failed fetch never empties it).
  assert.deepEqual(recordList(store, { desk: 'acme', brand: 'claude', models: [], now: NOW + 6 * DAY }), []);
  assert.equal(listOf(store, 'acme', 'claude').at, NOW);
  // The picker: the list, hidden ones out, New marks; none fetched → null (the page keeps its own list).
  assert.deepEqual(pickerModels(store, 'acme', 'claude', NOW + DAY).filter((m) => m.new).map((m) => m.id), ['claude-hawk-2-2', 'claude-owl-1-1']);
  assert.ok(!pickerModels(store, 'acme', 'claude', NOW).some((m) => m.id === 'claude-secret'));
  assert.equal(pickerModels(store, 'nobody', 'claude'), null);
});

test('a gear whose model the list no longer has falls back to the nearest listed gear up, else the highest listed', () => {
  const gears = G.claude, entry = (ids) => ({ at: NOW, models: ids.map((id) => ({ id, name: id })) });
  assert.equal(listedGears(gears, null), gears, 'no list fetched: every gear');
  assert.equal(listedGears(gears, entry(['claude-other-1-0'])), gears, 'none of them listed: a list gone wrong, every gear');
  const shown = listedGears(gears, entry(['claude-wren-2-0', 'claude-hawk-2-1']));
  assert.deepEqual(shown.map((g) => g.key), ['wren', 'hawk']);
  assert.equal(nearestGear(gears, shown, gears[1]).key, 'hawk', 'Kite is gone: the next one up');
  const noTop = listedGears(gears, entry(['claude-wren-2-0', 'claude-kite-2-1']));
  assert.equal(nearestGear(gears, noTop, gears[2]).key, 'kite', 'the top is gone: the highest listed');
  assert.equal(nearestGear(gears, shown, gears[0]), gears[0]);
});

test('Docket\'s own gears skip a model the desk\'s list lacks: the shift tool, the start gear and a session\'s gear', () => {
  const lists = new Map();
  useModelLists((client, brand) => lists.get(client.id + '|' + brand) || null);
  try {
    const desk = { id: 'acme' }, other = { id: 'beta' }, lo = gearsOf('codex')[0], top = gearsOf('codex').at(-1);
    lists.set('acme|codex', { at: NOW, models: [{ id: top.id, name: top.name }] });
    assert.deepEqual(visibleGears(desk, 'codex').map((g) => g.id), [top.id], 'the low gear is gone on this desk');
    assert.equal(usableGear(desk, 'codex', lo).id, top.id, 'a session on it moves to the gear up');
    assert.equal(visibleGears(other, 'codex'), gearsOf('codex'), 'a desk with no list keeps every gear');
    // A gateway desk goes by the gateway's names, never by a fetched list.
    const gw = { id: 'gw', gateway: { url: 'https://gw.example', brands: ['codex'] } };
    lists.set('gw|codex', { at: NOW, models: [{ id: 'nothing-of-ours' }] });
    assert.equal(visibleGears(gw, 'codex'), gearsOf('codex'));
  } finally { useModelLists(() => null); }
});

test('gear overrides: a replaced gear keeps its key and place, a top gear goes above, and only the brand changed', () => {
  const base = G.claude;
  const o = { replace: { kite: { id: 'claude-kite-2-2', name: 'Kite 2.2' } }, top: { id: 'claude-owl-3-0', name: 'Owl 3', key: 'owl' } };
  const list = withOverrides(base, o);
  assert.deepEqual(list.map((g) => [g.key, g.id]), [['wren', 'claude-wren-2-0'], ['kite', 'claude-kite-2-2'], ['hawk', 'claude-hawk-2-1'], ['owl', 'claude-owl-3-0']]);
  assert.equal(list[1].builtIn, 'claude-kite-2-1');
  assert.equal(withOverrides(base, { top: { id: 'x', name: 'X', key: 'hawk' } }).at(-1).key, 'x', 'a key already taken: the model id');
  // In gears.mjs: the gears every caller sees, the same objects between calls, back to built in when cleared.
  const top = GEARS.claude.at(-1);
  setGearOverrides({ claude: { top: { id: 'claude-owl-3-0', name: 'Owl 3', key: 'owl' } } });
  try {
    assert.equal(topGearOf('claude').id, 'claude-owl-3-0');
    assert.equal(findGear('claude', 'owl').name, 'Owl 3');
    assert.equal(gearsOf('claude'), gearsOf('claude'));
    assert.equal(gearsOf('codex'), gearsOf('codex'));
    assert.deepEqual(gearsOf('codex').map((g) => g.id), GEARS.codex.map((g) => g.id), 'another brand is untouched');
  } finally { setGearOverrides({}); }
  assert.equal(topGearOf('claude'), top);
});

test('the ☰ notes: no price of its own, a newer model than a gear, a gear gone on a desk', () => {
  const store = emptyStore();
  recordList(store, { desk: 'acme', brand: 'claude', now: NOW, models: ['claude-wren-2-0', 'claude-hawk-2-1', 'claude-hawk-2-2', 'claude-hawk-1-0', 'claude-owl-1-0'].map((id) => ({ id, name: id })) });
  recordList(store, { desk: 'beta', brand: 'claude', now: NOW, models: ['claude-wren-2-0', 'claude-kite-2-1', 'claude-hawk-2-1'].map((id) => ({ id, name: id })) });
  const desks = [{ id: 'acme', name: 'Acme' }, { id: 'beta', name: 'Beta' }];
  const usable = (d, b, g) => nearestGear(G[b], listedGears(G[b], listOf(store, d.id, b)), g);
  const r = modelNotes({ store, brands: ['claude'], gearsOf: gearsOfTest, desks, usable, prices: PRICES, today: '2027-03-10' });
  const notes = r.brands[0].notes;
  assert.deepEqual(notes.filter((n) => n.kind === 'gone'), [{ kind: 'gone', gear: 'Kite 2.1', desk: 'Acme', to: 'Hawk 2.1' }]);
  assert.deepEqual(notes.filter((n) => n.kind === 'newer').map((n) => [n.gear, n.id]), [['Hawk 2.1', 'claude-hawk-2-2']]);
  // Hawk 2.2 starts with claude-hawk-2's row but has none of its own; Owl is the newest of its family; Hawk 1 is
  // replaced by newer Hawks and unused, so it needs no price.
  assert.deepEqual(notes.filter((n) => n.kind === 'unpriced').map((n) => n.id).sort(), ['claude-hawk-2-2', 'claude-owl-1-0']);
  assert.equal(r.count, notes.length);
  assert.ok(ownPrice(PRICES, 'claude-hawk-2-1-20270101', '2027-03-10'));
  assert.ok(!ownPrice(PRICES, 'claude-hawk-2-2', '2027-03-10'));
});

test('an unpriced model\'s use, and a suggested rate where the brand reports its own cost', () => {
  const rows = [{ Brand: 'grok', Model: 'grok-9.1', Date: '2027-03-09', Turns: 10, InputTokens: 1e6, OutputTokens: 1e5, CacheRead: 0, CacheCreate: 0, Cost: 1.5 }];
  const ref = { name: 'Grok 9', rates: PRICES.pricing_periods[1].models['grok-9'] };
  // At Grok 9's rates it would be $2 + $1 = $3; Grok charged $1.50, so half of Grok 9's rates.
  const u = unpricedUse(rows, 'grok', ref);
  assert.deepEqual(u.suggest, { ref: 'Grok 9', share: 50, input: 1, output: 5, cacheRead: 0.1 });
  assert.equal(u.turns, 10); assert.ok(u.observed);
  assert.equal(unpricedUse([{ ...rows[0], Brand: 'codex' }], 'codex', ref).suggest, undefined, 'Docket\'s own estimate says nothing of the rate');
  const store = emptyStore();
  recordList(store, { desk: 'acme', brand: 'grok', now: NOW, models: [{ id: 'grok-9', name: 'Grok 9' }, { id: 'grok-9.1', name: 'Grok 9.1' }] });
  const r = modelNotes({ store, brands: ['grok'], gearsOf: () => [{ id: 'grok-9', name: 'Grok 9', key: 'full' }], desks: [{ id: 'acme', name: 'Acme' }], usable: (d, b, g) => g, prices: PRICES, rows, today: '2027-03-10', rateOf: () => ref });
  const n = r.brands[0].notes.find((x) => x.kind === 'unpriced');
  assert.equal(n.id, 'grok-9.1'); assert.equal(n.cost, 1.5); assert.equal(n.suggest.share, 50);
});

test('a cost is marked estimated only where its period prices the brand row by row and it has no row', () => {
  assert.ok(costEstimated(PRICES, 'claude-hawk-2-2', '2027-03-10'), 'a newer Hawk on the older row');
  assert.ok(costEstimated(PRICES, 'gpt-7.1-stone', '2027-03-10'), 'no rate at all');
  assert.ok(!costEstimated(PRICES, 'claude-hawk-2-1', '2027-03-10'));
  assert.ok(!costEstimated(PRICES, 'claude-hawk-2-2', '2026-05-01'), 'a family-rates period prices on purpose');
});

test('one card per new model, with the decision it needs; an answered or older one gets none', () => {
  const store = emptyStore();
  recordList(store, { desk: 'acme', brand: 'claude', now: NOW, known: new Set(G.claude.map((g) => g.id)),
    models: ['claude-wren-2-0', 'claude-kite-2-1', 'claude-hawk-2-1', 'claude-hawk-2-2', 'claude-owl-3-0', 'claude-kite-1-9'].map((id) => ({ id, name: id })) });
  const cards = modelOffers({ store, brands: ['claude'], gearsOf: gearsOfTest, brandName: () => 'Claude' });
  assert.deepEqual(cards.map((c) => [c.id, c.kind]), [['claude-hawk-2-2', 'replace'], ['claude-owl-3-0', 'top']]);
  assert.deepEqual(cards[0].gear, { key: 'hawk', name: 'Hawk 2.1', id: 'claude-hawk-2-1' });
  assert.deepEqual(cards[0].options, ['replace', 'keep']);
  store.answers['claude:claude-owl-3-0'] = { answer: 'keep', at: NOW };
  assert.deepEqual(modelOffers({ store, brands: ['claude'], gearsOf: gearsOfTest }).map((c) => c.id), ['claude-hawk-2-2']);
  // Once a gear runs on it, no card.
  assert.deepEqual(modelOffers({ store, brands: ['claude'], gearsOf: (b) => withOverrides(G[b], { replace: { hawk: { id: 'claude-hawk-2-2', name: 'Hawk 2.2' } } }) }), []);
});

test('answering a card changes only what was picked, and only from the server\'s own card', () => {
  const before = { codex: { replace: { stone: { id: 'gpt-7.2-stone', name: 'GPT-7.2 Stone' } } } };
  const replace = { brand: 'claude', id: 'claude-hawk-2-2', name: 'Hawk 2.2', kind: 'replace', gear: { key: 'hawk', name: 'Hawk 2.1', id: 'claude-hawk-2-1' }, options: ['replace', 'keep'] };
  const top = { brand: 'claude', id: 'claude-owl-3-0', name: 'Owl 3', kind: 'top', options: ['top', 'keep'] };
  assert.deepEqual(applyOffer(before, replace, 'keep'), before);
  const a = applyOffer(before, replace, 'replace');
  assert.deepEqual(a, { ...before, claude: { replace: { hawk: { id: 'claude-hawk-2-2', name: 'Hawk 2.2' } } } });
  assert.equal(a.codex, before.codex, 'another brand is the same object');
  const b = applyOffer(a, top, 'top');
  assert.deepEqual(b.claude, { replace: { hawk: { id: 'claude-hawk-2-2', name: 'Hawk 2.2' } }, top: { id: 'claude-owl-3-0', name: 'Owl 3', key: 'owl' } });
  assert.throws(() => applyOffer(before, replace, 'top'), /replace or keep/, 'an answer the card does not offer');
  assert.throws(() => applyOffer(before, null, 'keep'), /not for an open card/);
  assert.deepEqual(before, { codex: { replace: { stone: { id: 'gpt-7.2-stone', name: 'GPT-7.2 Stone' } } } }, 'the overrides passed in are not changed');
  // Taken back one at a time.
  assert.deepEqual(dropOverride(b, 'claude', 'top').claude, { replace: { hawk: { id: 'claude-hawk-2-2', name: 'Hawk 2.2' } } });
  assert.deepEqual(dropOverride(dropOverride(b, 'claude', 'top'), 'claude', 'hawk'), before);
});

test('a price row added to the current period reprices replies already made', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-lists-'));
  const pricing = path.join(dir, 'pricing.json'), main = path.join(dir, 'S1.jsonl');
  const day = new Date(); day.setHours(12, 0, 0, 0);
  fs.writeFileSync(main, [
    { type: 'user', uuid: 'u1', timestamp: day.toISOString(), message: { role: 'user', content: 'go' } },
    { type: 'assistant', uuid: 'a1', requestId: 'r1', timestamp: new Date(+day + 1000).toISOString(), message: { id: 'm1', model: 'claude-hawk-2-2', content: [], usage: { input_tokens: 1e6, output_tokens: 0 } } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const periods = (models) => ({ pricing_periods: [{ start_date: '2020-01-01', end_date: null, models, families: {} }] });
  fs.writeFileSync(pricing, JSON.stringify(periods({ 'claude-hawk-2': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25 } })));
  assert.equal(sessionCost(main, 'S1', pricing).cost, 5, 'priced at the older Hawk\'s row for now');
  fs.writeFileSync(pricing, JSON.stringify(periods({ 'claude-hawk-2': { input: 5, output: 25, cacheRead: 0.5, cacheWrite5m: 6.25 }, 'claude-hawk-2-2': { input: 2, output: 10, cacheRead: 0.2, cacheWrite5m: 2.5 } })));
  const later = new Date(Date.now() + 5000); fs.utimesSync(pricing, later, later); // a new mtime, as an edit gives it
  assert.equal(sessionCost(main, 'S1', pricing).cost, 2, 'its own row, once added');
});

// What supportedModels() gives on a desk that runs Claude on Amazon Bedrock (#1715): Bedrock ids, a 1M-context
// variant with [1m] after the -v1, and models older than the built-in gears.
const BEDROCK_ROWS = [
  { value: 'default', resolvedModel: 'us.anthropic.claude-opus-4-6-v1', displayName: 'Default (recommended)' },
  { value: 'opus[1m]', resolvedModel: 'us.anthropic.claude-opus-4-6-v1[1m]', displayName: 'Opus 4.6 (1M context)' },
  { value: 'opus', resolvedModel: 'us.anthropic.claude-opus-4-6-v1', displayName: 'Opus 4.6' },
  { value: 'sonnet', resolvedModel: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Sonnet 4.5' },
  { value: 'haiku', resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', displayName: 'Haiku 4.5' },
];

test('Bedrock: a [1m] id reads as its model, the list keeps the id Bedrock runs, and an older model gets no card', () => {
  assert.equal(baseId('us.anthropic.claude-opus-4-6-v1[1m]'), 'claude-opus-4-6');
  assert.equal(baseId('claude-opus-4-6-v1[1m]'), 'claude-opus-4-6', 'as an older Docket stored it');
  assert.equal(baseId('claude-opus-4-6[1m]'), 'claude-opus-4-6');
  assert.deepEqual(modelParts('us.anthropic.claude-opus-4-6-v1[1m]'), { family: 'opus', version: [4, 6] });
  const models = claudeList(BEDROCK_ROWS);
  assert.deepEqual(models, [
    { id: 'claude-opus-4-6', name: 'Opus 4.6 (1M context)', run: 'us.anthropic.claude-opus-4-6-v1' },
    { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5', run: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0' },
    { id: 'claude-haiku-4-5', name: 'Haiku 4.5', run: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' },
  ], 'the [1m] is left off the run id: the plain one is known to run on Bedrock');
  assert.equal(claudeList([{ value: 'opus', resolvedModel: 'claude-opus-5-5' }])[0].run, undefined, 'a first-party id needs none');
  const store = emptyStore();
  recordList(store, { desk: 'bed', brand: 'claude', models, now: NOW, known: new Set(GEARS.claude.map((g) => g.id)) });
  assert.deepEqual(modelOffers({ store, brands: ['claude'], gearsOf: () => GEARS.claude }), [], 'Opus 4.6 is older than the Opus gear: no card');
});

test('Bedrock: each desk is sent the id its own list names, and a gear changed on a card falls back where it is not listed', () => {
  const lists = new Map();
  useModelLists((client, brand) => lists.get(client.id + '|' + brand) || null);
  const bed = { id: 'bed' }, sub = { id: 'sub' }, bare = { id: 'bare' };
  lists.set('bed|claude', { at: NOW, models: claudeList(BEDROCK_ROWS) });
  lists.set('sub|claude', { at: NOW, models: claudeList([...GEARS.claude.map((g) => ({ value: g.key, resolvedModel: g.id, displayName: g.name })), { value: 'claude-opus-4-6', displayName: 'Opus 4.6' }]) });
  try {
    // Opus 4.6 made the top gear on a card: it runs on the Bedrock desk by its Bedrock id, and is no gear elsewhere.
    setGearOverrides({ claude: { top: { id: 'claude-opus-4-6', name: 'Opus 4.6 (1M context)', key: 'claude-opus-4-6' } } });
    assert.deepEqual(visibleGears(bed, 'claude').map((g) => g.id), ['claude-opus-4-6']);
    assert.equal(modelFor(bed, 'claude', topGearOf('claude').id), 'us.anthropic.claude-opus-4-6-v1');
    assert.deepEqual(visibleGears(sub, 'claude').map((g) => g.id), GEARS.claude.map((g) => g.id), 'listed there too, but never above the newer Opus 5.5');
    assert.deepEqual(visibleGears(bare, 'claude').map((g) => g.id), GEARS.claude.map((g) => g.id), 'nor on a desk with no list');
    assert.equal(modelFor(sub, 'claude', 'claude-opus-5-5'), 'claude-opus-5-5');
    assert.equal(modelFor(bed, 'claude', 'claude-sonnet-4-5'), 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'a model picked on the page');
    assert.equal(modelFor(bed, 'claude', 'opus'), 'opus', 'an alias is left to Claude Code');
    assert.equal(modelFor(bare, 'claude', 'claude-opus-4-6'), 'claude-opus-4-6', 'no list fetched: as given');
    // A gear replaced on a card: the desk whose list lacks the new model runs the gear on its built-in one.
    setGearOverrides({ claude: { replace: { opus: { id: 'claude-opus-5-6', name: 'Opus 5.6' } } } });
    const opus = findGear('claude', 'opus');
    assert.ok(visibleGears(sub, 'claude').includes(opus), 'still a gear on the desk without Opus 5.6');
    assert.equal(modelFor(sub, 'claude', opus.id), 'claude-opus-5-5');
    assert.equal(modelFor(bare, 'claude', opus.id), 'claude-opus-5-6');
    lists.set('sub|claude', { at: NOW, models: [...lists.get('sub|claude').models, { id: 'claude-opus-5-6', name: 'Opus 5.6' }] });
    assert.equal(modelFor(sub, 'claude', opus.id), 'claude-opus-5-6', 'once listed, the new model');
  } finally { useModelLists(() => null); setGearOverrides({}); }
});

test('Bedrock: ids stored before the fix are read again on start, so an accepted card works without Undo', () => {
  const T = NOW - DAY, bad = 'claude-opus-4-6-v1[1m]';
  const store = emptyStore({
    desks: { bed: { claude: { at: T, models: [{ id: bad, name: 'Opus 4.6 (1M context)' }, { id: 'claude-opus-4-6', name: 'Opus 4.6' }, { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5' }] },
      codex: { at: T, models: [{ id: 'gpt-7-pebble-v2', name: 'x' }] } } },
    seen: { claude: { [bad]: T, 'claude-sonnet-4-5': 0 }, codex: { 'gpt-7-pebble-v2': 0 } },
    answers: { [`claude:${bad}`]: { answer: 'top', at: T } },
  });
  const overrides = { claude: { top: { id: bad, name: 'Opus 4.6 (1M context)', key: bad } } };
  assert.equal(normalizeStored(store, overrides), true);
  assert.deepEqual(store.desks.bed.claude, { at: 0, models: [{ id: 'claude-opus-4-6', name: 'Opus 4.6 (1M context)' }, { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5' }] }, 'one entry per model, fetched again at the next check');
  assert.deepEqual(store.seen.claude, { 'claude-opus-4-6': T, 'claude-sonnet-4-5': 0 });
  assert.deepEqual(Object.keys(store.answers), ['claude:claude-opus-4-6']);
  assert.deepEqual(overrides.claude.top, { id: 'claude-opus-4-6', name: 'Opus 4.6 (1M context)', key: 'claude-opus-4-6' });
  assert.equal(store.desks.bed.codex.models[0].id, 'gpt-7-pebble-v2', 'other brands as they were');
  assert.equal(normalizeStored(store, overrides), false, 'nothing more the second time');
  // With the list fetched again, the top gear reaches Bedrock by the id it runs.
  const lists = new Map([['bed|claude', { at: NOW, models: claudeList(BEDROCK_ROWS) }]]);
  useModelLists((client, brand) => lists.get(client.id + '|' + brand) || null);
  try {
    setGearOverrides(overrides);
    assert.equal(modelFor({ id: 'bed' }, 'claude', topGearOf('claude').id), 'us.anthropic.claude-opus-4-6-v1');
  } finally { useModelLists(() => null); setGearOverrides({}); }
});
