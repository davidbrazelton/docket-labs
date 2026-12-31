// Tests for the session list's one row per schedule (in index.html). Run with: npm test
// The page is one file with no modules, so the part under test is read out of it between its markers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = page.indexOf('// ---------- one row per schedule');
const end = page.indexOf('// end of one row per schedule');
assert.ok(start > 0 && end > start, 'the one-row-per-schedule part of index.html has moved or lost its markers');
const { scheduleRows, runTime } = new Function('S', page.slice(start, end) + '\nreturn { scheduleRows, runTime };')({});

const run = (id, day, more = {}) => ({ id, scheduleId: 'retire', title: `Retire old URLs check`, runAt: `2026-10-${day}T13:00:00.000Z`, ...more });
const unread = (s) => !!s.unread && !s.archived;

test('all runs of a schedule collapse into one row, the newest run', () => {
  const rows = [run('a', 22), run('c', 28), run('b', 25), { id: 'x', title: 'Other work' }];
  const { hidden, info } = scheduleRows(rows, rows);
  assert.deepEqual([...hidden].sort(), ['a', 'b']);
  assert.deepEqual([...info.keys()], ['c']);
  assert.deepEqual(info.get('c').runs, ['c', 'b', 'a']);
});

test('each schedule gets its own row', () => {
  const rows = [run('a', 22), run('b', 25), { ...run('m', 1), scheduleId: 'monthly' }];
  const { hidden, info } = scheduleRows(rows, rows);
  assert.deepEqual([...hidden], ['a']);
  assert.deepEqual([...info.keys()].sort(), ['b', 'm']);
});

test('the row carries the schedule name, not the newest run\'s own title', () => {
  const rows = [run('a', 22), run('b', 25, { title: 'Renamed by Claude inside the run' })];
  const { info } = scheduleRows(rows, rows, { titles: { retire: 'Old links check' } });
  assert.equal(info.get('b').title, 'Old links check');
  // a schedule that was deleted falls back to the run's own title
  assert.equal(scheduleRows(rows, rows).info.get('b').title, 'Renamed by Claude inside the run');
});

test('unread runs are counted across the whole schedule, archived ones are not', () => {
  const all = [run('a', 22, { unread: true, archived: true }), run('b', 25, { unread: true }), run('c', 28, { unread: true })];
  const shown = all.filter((s) => !s.archived);
  const { info } = scheduleRows(shown, all, { unread });
  assert.equal(info.get('c').unread, 2);
  assert.equal(info.get('c').topUnread, true);
});

test('an archived schedule comes back as the new run once it fires', () => {
  const all = [run('a', 22, { archived: true }), run('b', 25, { archived: true }), run('c', 28, { unread: true })];
  const shown = all.filter((s) => !s.archived);
  const { hidden, info } = scheduleRows(shown, all, { unread });
  assert.equal(hidden.size, 0);
  assert.deepEqual([...info.keys()], ['c']);
  assert.equal(info.get('c').unread, 1);
});

test('a run with no run time falls back to when the session was made', () => {
  const rows = [{ id: 'old', scheduleId: 's', createdAt: Date.parse('2026-10-20') }, { id: 'new', scheduleId: 's', runAt: '2026-10-21T00:00:00Z' }];
  assert.equal(runTime(rows[0]), Date.parse('2026-10-20'));
  assert.deepEqual([...scheduleRows(rows, rows).info.keys()], ['new']);
});

test('the row opens the run worked in last: a reply in an older run makes that run the row\'s', () => {
  // c ran last, but the person went on talking in b after c finished
  const rows = [run('a', 22), run('b', 25, { lastModified: '2026-10-28T15:00:00.000Z' }), run('c', 28, { lastModified: Date.parse('2026-10-28T13:05:00Z') })];
  const { hidden, info } = scheduleRows(rows, rows);
  assert.deepEqual([...info.keys()], ['b']);
  assert.deepEqual([...hidden].sort(), ['a', 'c']);
  assert.deepEqual(info.get('b').runs, ['c', 'b', 'a']); // the runs list stays newest first
  // a new run firing after that takes the row back
  const next = [...rows, run('d', 29)];
  assert.deepEqual([...scheduleRows(next, next).info.keys()], ['d']);
});

// #1314: the Schedules tab's count and the ⏰ Scheduled runs group's place.
const { scheduleNews } = new Function('S', page.slice(start, end) + '\nreturn { scheduleNews };')({});
const opened = (s) => !(s.seenAt >= runTime(s));

test('a schedule has news while a run is unread, and the newest of them is the one to open', () => {
  const all = [run('a', 22, { unread: true }), run('b', 25, { unread: true }), run('c', 28, { seenAt: Date.parse('2026-10-28T14:00:00Z') })];
  const news = scheduleNews(all, { unread, unopened: opened });
  assert.deepEqual(news.get('retire'), { n: 2, open: 'b' });
});

test('the newest run counts until it is opened, even one that finished with nothing for the person', () => {
  const quiet = [run('a', 22, { seenAt: Date.parse('2026-10-22T14:00:00Z') }), run('b', 25)];
  assert.deepEqual(scheduleNews(quiet, { unread, unopened: opened }).get('retire'), { n: 1, open: 'b' });
  // opened since it ran: nothing left
  quiet[1].seenAt = Date.parse('2026-10-25T13:30:00Z');
  assert.equal(scheduleNews(quiet, { unread, unopened: opened }).size, 0);
  // an older run never opened does not count: only an unread reply keeps an older run
  assert.equal(scheduleNews([run('a', 22), quiet[1]], { unread, unopened: opened }).size, 0);
});

test('each schedule counts once, and sessions without a schedule never', () => {
  const all = [run('a', 22, { unread: true }), { ...run('m', 1), scheduleId: 'monthly' }, { id: 'x', unread: true }];
  assert.deepEqual([...scheduleNews(all, { unread, unopened: opened }).keys()].sort(), ['monthly', 'retire']);
});

test('archiving picked schedule rows takes every run of each schedule, each session once', () => {
  const { withScheduleRuns } = new Function('S', page.slice(start, end) + '\nreturn { withScheduleRuns };')({});
  const all = [run('a', 22), run('b', 25), run('c', 28), { ...run('m1', '01'), scheduleId: 'monthly' }, { ...run('m2', '02'), scheduleId: 'monthly', archived: true },
    { ...run('m3', '03'), scheduleId: 'monthly' }, { id: 'x', title: 'Other work' }];
  const byId = (id) => all.find((s) => s.id === id);
  const { info } = scheduleRows(all, all);
  const picked = [byId('c'), byId('m3'), byId('x')];
  assert.deepEqual(withScheduleRuns(picked, (id) => info.get(id), byId).map((s) => s.id), ['c', 'b', 'a', 'm3', 'm1', 'x']);
  // an ordinary row stays just itself, and a row picked twice counts once
  assert.deepEqual(withScheduleRuns([byId('x'), byId('x')], (id) => info.get(id), byId).map((s) => s.id), ['x']);
});

// #1693: the section lists runs, so it is headed ⏰ Scheduled runs, not the tab's name, and a link under it counts the
// desk's schedules and agents and opens the tab, also before any of them has run.
test('⏰ Scheduled runs links to the Schedules & Agents tab with what the desk has, and is not named like the tab', () => {
  const a = page.indexOf('function schedAllHtml()'), b = page.indexOf('function renderGroupView(');
  assert.ok(a > 0 && b > a, 'schedAllHtml has moved');
  const make = (scheds, agents) => new Function('S', 'deskAgents', 'tip', page.slice(a, b) + '\nreturn schedAllHtml();')(
    { client: 'acme', deskSched: { acme: scheds } }, () => agents, () => '');
  assert.equal(make([], []), '', 'no schedules and no agents: no link');
  assert.match(make([{ id: '1' }, { id: '2' }, { id: '3', agentId: 'k' }], []), />2 schedules · see all ›</, "an agent's job is on its page, not counted");
  assert.match(make([{ id: '1' }], [{ id: 'k' }, { id: 'm' }]), />1 schedule and 2 agents · see all ›</);
  assert.match(make([], [{ id: 'k' }]), /data-sched-all/);
  assert.match(page, /section\(SCHED_GID, 'Scheduled runs', runs, null, more\)/);
  assert.doesNotMatch(page, /'⏰ Schedules & Agents'/);
  // shown with the link alone while nothing has run, but not while searching or in the needs-you view
  assert.match(page, /const runsHtml = runs\.length \|\| \(more && !q && !attn\) \? section/);
  assert.match(page, /if \(e\.target\.closest\('\[data-sched-all\]'\)\) \{ e\.preventDefault\(\); setMode\('schedules'\); return; \}/);
});

// #1711: a schedule's row lights its dot while a run is news, as an unread session does elsewhere; its header says nothing extra.
test("a schedule's row lights its dot for a run not read or its newest not opened, and keeps a stronger state", () => {
  const line = page.split('\n').find((l) => l.startsWith('const runsDot = '));
  assert.ok(line, 'runsDot has moved');
  const make = (c, unopened = false) => new Function('dotClass', 'runUnopened', line + '\nreturn runsDot;')(() => c, () => unopened);
  const run = (unread) => ({ runs: ['a', 'b'], unread });
  assert.equal(make('ended')({}, run(16)), 'needs', '16 older runs unread, newest read: lit');
  assert.equal(make('ended', true)({}, run(0)), 'needs', 'newest not opened yet: lit');
  assert.equal(make('ended')({}, run(0)), 'ended', 'every run opened: grey');
  assert.equal(make('idle')({}, run(2)), 'needs');
  for (const c of ['running', 'starting', 'failed', 'asking', 'needs']) assert.equal(make(c)({}, run(3)), c, `${c} keeps its own dot`);
  assert.equal(make('ended')({}), 'ended', 'an ordinary row is unchanged');
  assert.doesNotMatch(page, /gunread/, 'the header has no unread count');
  assert.match(page, /\$\{run\.unread\} new<\/span>/, 'the chip says new');
});

test('an older run knows its schedule has newer runs, newest first, archived ones left out (#1844)', () => {
  const { newerRuns } = new Function('S', page.slice(start, end) + '\nreturn { newerRuns };')({});
  const rows = [run('a', 22), run('b', 25), run('c', 28), run('d', 27, { archived: true }), { ...run('m', 29), scheduleId: 'monthly' }];
  assert.deepEqual(newerRuns(rows[0], rows).map((x) => x.id), ['c', 'b']);
  assert.deepEqual(newerRuns(rows[2], rows), [], 'the newest run has none');
  assert.deepEqual(newerRuns({ id: 'x', title: 'Other work' }, rows), [], 'a session no schedule started has none');
});

// An agent's run waiting on the person shows as its own row (#1869); the rest of its job's runs stay folded.
const alone = (s) => !!s.agentId && !!s.needs;
test('an agent\'s older run waiting on you gets its own row, beside its job\'s row', () => {
  const rows = [run('a', 22, { agentId: 'ag_1', needs: true, unread: true }), run('b', 25, { agentId: 'ag_1' }), run('c', 28, { agentId: 'ag_1', unread: true })];
  const { hidden, info } = scheduleRows(rows, rows, { unread, alone });
  assert.deepEqual([...hidden], ['b']);
  assert.deepEqual([...info.keys()], ['c']);
  assert.deepEqual(info.get('c').alone, ['a']);
  assert.deepEqual(info.get('c').runs, ['c', 'b', 'a']); // the job's row still lists every run
  assert.equal(info.get('c').unread, 1); // the waiting run is not counted again on the job's row
});

test('once it stops waiting, the agent\'s run folds back under its job\'s row', () => {
  const rows = [run('a', 22, { agentId: 'ag_1' }), run('c', 28, { agentId: 'ag_1' })];
  const { hidden, info } = scheduleRows(rows, rows, { unread, alone });
  assert.deepEqual([...hidden], ['a']);
  assert.deepEqual(info.get('c').alone, []);
});

test('the newest run waiting on you stays the job\'s row, not a second one', () => {
  const rows = [run('a', 22, { agentId: 'ag_1' }), run('c', 28, { agentId: 'ag_1', needs: true })];
  const { hidden, info } = scheduleRows(rows, rows, { unread, alone });
  assert.deepEqual([...hidden], ['a']);
  assert.deepEqual([...info.keys()], ['c']);
  assert.deepEqual(info.get('c').alone, []);
});

test('a plain schedule\'s run waiting on you stays folded: only agents\' runs get their own row', () => {
  const rows = [run('a', 22, { needs: true }), run('c', 28)];
  assert.deepEqual([...scheduleRows(rows, rows, { unread, alone }).hidden], ['a']);
});
