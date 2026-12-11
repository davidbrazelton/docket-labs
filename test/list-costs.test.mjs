// Tests for the list's cost figures by section and per schedule (#1352): a schedule's or an agent's runs (#1589) with no
// group of their own, and the sessions they started, count in ⏰ Schedules & Agents, not No group; a schedule's row totals
// all its runs.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const slice = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, `${from} has moved`); return src.slice(a, b); };
const server = read('server.mjs'), page = read('index.html');
const tallyCosts = new Function('setImmediate', slice(server, 'async function tallyCosts', '\n// Look at every session') + '\nreturn tallyCosts;')(setImmediate);

// two runs of "daily" (one with a session it started, one archived), a run gone, a run moved into a real group,
// a plain session in No group and one in a group; an agent's run with a session it started, one of its runs moved into a
// real group, and one a session in No group handed it (under that session)
const rows = [
  { id: 'a1', agentId: 'ag' }, { id: 'ka', parentId: 'a1' }, { id: 'a2', agentId: 'ag', groupId: 'g1' }, { id: 'h1', agentId: 'ag', parentId: 'p' },
  { id: 'r1', scheduleId: 'daily' }, { id: 'k1', parentId: 'r1' }, { id: 'r2', scheduleId: 'daily', archived: true },
  { id: 'r3', scheduleId: 'daily', gone: true }, { id: 'm1', scheduleId: 'weekly', groupId: 'g1' }, { id: 'km', parentId: 'm1', groupId: 'g1' },
  { id: 'p', }, { id: 'q', groupId: 'g1' },
];
const own = new Map(Object.entries({ r1: [1, 0.5], k1: [2, 1], r2: [4, 0], r3: [8, 0], m1: [16, 0], km: [32, 0], p: [64, 0], q: [128, 0], a1: [256, 0], ka: [512, 0], a2: [1024, 0], h1: [2048, 0] }));
const run = () => tallyCosts(new Map(rows.map((r) => [r.id, r])), own, { groupOf: (r) => r.groupId || null, schedOf: (r) => r.scheduleId || null, agentOf: (r) => r.agentId || null, pilot: () => false });

test('runs with no group, and the sessions they started, count in ⏰ Schedules & Agents, not No group', async () => {
  const out = await run();
  assert.deepEqual(out.g.__sched, [783, 1.5, 6, 1, 1], "the schedule's runs and the agent's run, each with the session it started");
  assert.deepEqual(out.g[''], [2112, 0, 2, 0, 0], 'a run a session handed it stays with that session');
  assert.deepEqual(out.g.g1, [1200, 0, 4, 0, 0], 'a run moved into a real group still counts there');
});

test('without agentOf, agent runs count as plain sessions', async () => {
  const out = await tallyCosts(new Map(rows.map((r) => [r.id, r])), own, { groupOf: (r) => r.groupId || null, schedOf: (r) => r.scheduleId || null, pilot: () => false });
  assert.deepEqual(out.g.__sched, [15, 1.5, 4, 1, 1]);
});

test('a schedule totals all its runs, gone and archived ones too, own and with the sessions they started', async () => {
  const out = await run();
  assert.deepEqual(out.sch.daily, [13, 0.5, 15, 1.5, 3, 1, 1, 1]);
  assert.deepEqual(out.sch.weekly, [16, 0, 48, 0, 1, 1, 0, 0]);
});

test('the page and the server use the same rule for the section', () => {
  assert.match(server, /const top = topOf\(r\), gid = groupOf\(r\) \|\| \(schedOf\(top\) \|\| agentOf\(top\) \? '__sched' : ''\);/);
  assert.match(server, /agentOf: \(r\) => r\.agentId \|\| state\.sessions\[r\.id\]\?\.agentId \|\| null,/);
  assert.match(page, /const sectionOf = \(s\) => \(s\.groupId && shownGroupIds\.has\(s\.groupId\)\) \? s\.groupId : !archiveMode && \(topOf\(s\)\.scheduleId \|\| topOf\(s\)\.agentId\) \? SCHED_GID : '';/);
  assert.match(page, /const SCHED_GID = '__sched';/);
});

const cell = (costRows, x, working = new Set()) => {
  const S = { costRows, costPeriod: 'ever' };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const esc = (s) => String(s).replace(/"/g, '&quot;');
  const rowById = (id) => ({ id }), isWorking = (s) => working.has(s.id);
  const f = new Function('S', 'plural', 'esc', 'rowById', 'working', 'costWorkingIds',
    slice(page, 'const costMoney', '// The sessions with a working') + slice(page, 'function schedCostCell', '// A group\'s total') + '\nreturn schedCostCell;')(
    S, plural, esc, rowById, isWorking, () => working);
  return f({ sch: { daily: x } }, { scheduleId: 'daily', runs: ['r1', 'r2'] });
};
const money = (n) => `$${n.toFixed(2)}`;
globalThis.money = money;

test('a schedule row shows its runs, or with Each family, plus what they started, in bold', () => {
  const x = [13, 0.5, 15, 1.5, 3, 1, 1, 1];
  const o = cell('session', x), f = cell('family', x);
  assert.match(o, />\$13\.00</); assert.doesNotMatch(o, /fam/);
  assert.match(f, /class="ccost fam"/); assert.match(f, />\$15\.00</);
  for (const h of [o, f]) assert.match(h, /its 3 runs: \$13\.00 .* With the 1 session they started: \$15\.00 \(\$2\.00 more\)\. Including 1 archived and 1 deleted\./);
  assert.match(cell('family', x, new Set(['r2'])), /class="ccost fam live"/);
  assert.match(cell('family', [13, 0, 13, 0, 3, 0, 0, 0]), /class="ccost"/, 'nothing started: not bold');
  assert.match(cell('session', undefined), /class="ccost none" title="Nothing yet\. 0 runs\."/);
});
