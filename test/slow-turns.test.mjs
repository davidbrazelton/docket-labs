// The slowdown notice (#1392, thresholds #1401): whose hooks held a turn up, the detector's rules, the cause it names, and its words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hookPlan, hookRuns, matcherFits, hookTotals, statsOf, causeOf, slowNow, slowStep, bannerText, itText, report, fileLabel, secs, counts, windows, SLOW } from '../slow-turns.mjs';
import { managedSettingsDirs, managedSettingsFiles, hookSourceOf } from '../platform.mjs';
import { turnLine, leftOut, reportText } from '../turn-times.mjs';

// ---------- whose hooks ----------
const hooks = (event, matcher, ...list) => ({ hooks: { [event]: [{ matcher, hooks: list.map((async) => ({ type: 'command', command: 'x', ...(async ? { async: true } : {}) })) }] } });
const settings = [
  { file: 'C:\\Users\\pat\\.claude\\settings.json', source: 'yours', json: hooks('PreToolUse', 'Bash|PowerShell', false) },
  { file: 'C:\\ProgramData\\ClaudeCode\\managed-settings.d\\agent.json', source: 'company', json: { hooks: {
    PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'agent.exe' }] }],
    PostToolBatch: [{ matcher: '', hooks: [{ type: 'command', command: 'agent.exe', async: true }] }],
  } } },
  { file: 'C:\\Docket\\plugin\\hooks\\hooks.json', source: 'docket', json: hooks('PreToolUse', 'Bash', false, false) },
];

test('matcherFits: empty and * fit all, word lists fit their words, anything else is a whole-name pattern', () => {
  assert.equal(matcherFits('', 'Bash'), true);
  assert.equal(matcherFits('*', 'Read'), true);
  assert.equal(matcherFits('Bash|PowerShell', 'Bash'), true);
  assert.equal(matcherFits('Bash|PowerShell', 'BashOutput'), false);
  assert.equal(matcherFits('mcp__.*', 'mcp__portal__recycle'), true);
  assert.equal(matcherFits('Edit|mcp__.*', 'Read'), false);
  assert.equal(matcherFits('Bash', ''), true); // an event with no match query runs every group
});

test('hookRuns: each start of a batch is the next fitting hook in settings order, async ones left out', () => {
  const run = hookRuns(hookPlan(settings));
  const at = 1_000_000;
  // PreToolUse:Bash fits the user's hook, the company's and Docket's two, in that order.
  assert.deepEqual([0, 1, 2, 3].map((i) => run('PreToolUse', 'PreToolUse:Bash', at + i).source), ['yours', 'company', 'docket', 'docket']);
  // A Read fits only the company's.
  assert.equal(run('PreToolUse', 'PreToolUse:Read', at + 10).source, 'company');
  assert.match(run('PreToolUse', 'PreToolUse:Read', at + 11).file, /agent\.json$/); // a parallel Read: its own batch
  assert.equal(run('PostToolBatch', 'PostToolBatch', at + 20), null); // async: no hold-up
  assert.deepEqual(run('Stop', 'Stop', at + 30), { event: 'Stop', source: 'yours', file: '', match: '*', limitS: null }); // a hook Docket did not read
});

test('hookPlan: each hook keeps its time limit, 60 s when it sets none', () => {
  const plan = hookPlan([{ file: 'm.json', source: 'company', json: { hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'a.exe', timeout: 10 }, { type: 'command', command: 'b.exe' }] }] } } }]);
  assert.deepEqual(plan.get('Stop').map((h) => h.limitS), [10, 60]);
  const run = hookRuns(plan);
  assert.deepEqual([run('Stop', 'Stop', 0).limitS, run('Stop', 'Stop', 1).limitS], [10, 60]);
});

test('hookRuns: starts far apart are separate batches', () => {
  const run = hookRuns(hookPlan(settings));
  assert.equal(run('PreToolUse', 'PreToolUse:Bash', 0).source, 'yours');
  assert.equal(run('PreToolUse', 'PreToolUse:Bash', 5000).source, 'yours');
});

test('hookPlan: a managed file with allowManagedHooksOnly leaves only the company hooks', () => {
  const only = settings.map((x) => x.source === 'company' ? { ...x, json: { ...x.json, allowManagedHooksOnly: true } } : x);
  const run = hookRuns(hookPlan(only));
  assert.equal(run('PreToolUse', 'PreToolUse:Bash', 0).source, 'company');
});

test('hookTotals: each source gets its own time, time two sources share split evenly, rows by hook', () => {
  const runs = [
    { start: 0, end: 4000, event: 'PreToolUse', source: 'company', file: 'a.json', match: '*' },
    { start: 0, end: 1000, event: 'PreToolUse', source: 'docket', file: 'hooks.json', match: 'Bash' },
    { start: 10_000, end: 12_000, event: 'PostToolUse', source: 'company', file: 'a.json', match: '*' },
    { start: 20_000, end: 0, event: 'Stop', source: 'yours', file: 's.json', match: '*' }, // still running at the end
  ];
  const t = hookTotals(runs, 0, 21_000);
  assert.deepEqual([t.hookCompanyMs, t.hookOwnMs, t.hookDocketMs], [5500, 1000, 500]);
  assert.equal(t.hookCompanyMs + t.hookOwnMs + t.hookDocketMs, 7000); // the turn's hook time, overlaps once
  assert.deepEqual(t.hooks[0], { event: 'PreToolUse', source: 'company', file: 'a.json', match: '*', runs: 1, ms: 4000, maxMs: 4000 });
  assert.equal(t.hooks.length, 4);
  assert.deepEqual([t.hookRuns, t.hookDeadline, t.hookLimitS], [4, 0, null]);
});

test('hookTotals: runs that lasted their hook\'s time limit, less half a second, hit it', () => {
  const run = (start, ms, limitS) => ({ start, end: start + ms, event: 'PreToolUse', source: 'company', file: 'a.json', match: '*', limitS });
  const t = hookTotals([run(0, 9600, 10), run(10_000, 9400, 10), run(20_000, 60_000, 60), run(90_000, 50_000, null), { ...run(150_000, 0, 10), end: 0 }], 0, 170_000);
  assert.deepEqual([t.hookRuns, t.hookDeadline, t.hookLimitS], [5, 2, 60]); // still running at the end: not counted as hit
});

// ---------- the detector ----------
const H = 3600_000, MIN = 60_000;
const now = new Date(2026, 11, 2, 16, 30).getTime();
// A turn line: ms split into model, steps and hooks, the hooks all the company's unless said.
const line = (at, { ms = 20_000, modelMs, toolMs = 2000, tools = 2, outTok = 1000, company = 1000, yours = 0, docket = 200, legacy = false, ...rest } = {}) => {
  const hookMs = company + yours + docket;
  return { at: new Date(at).toISOString(), ms, modelMs: modelMs ?? ms - toolMs - hookMs, toolMs, hookMs, tools, outTok, cpu: 40, freeMb: 8000, working: 2, loopP99: 30, error: false,
    ...(legacy ? {} : { hookCompanyMs: company, hookOwnMs: yours, hookDocketMs: docket }), ...rest };
};
// 6 days × the hours 14 to 18 × 4 turns: 120 usual turns at these hours.
const usual = (o = {}) => { const out = []; for (let d = 1; d <= 6; d++) for (let h = 14; h <= 18; h++) for (let k = 0; k < 4; k++) out.push(line(new Date(2026, 11, 2 - d, h, 5 + k * 10).getTime(), o)); return out; };
const recent = (n, o, at = now) => Array.from({ length: n }, (_, i) => line(at - (i + 1) * 2 * MIN, o));
// Company hooks 40 s more a turn, same work.
const slowCompany = { ms: 60_000, company: 41_000 };

test('slowNow: slow when the recent median is 1.5× the usual and 15 s more for the same work; the cause is company hooks', () => {
  const r = slowNow([...usual(), ...recent(12, slowCompany)], now);
  assert.ok(r);
  assert.deepEqual(r.cause.names, ['company']);
  assert.ok(r.cause.share.company > 0.9);
  assert.equal(r.now.turns, 12);
  assert.equal(r.usual.turns, 120);
});

test('slowNow: no answer until the usual has 100 turns and the last 60 minutes have 6', () => {
  assert.equal(slowNow([...usual().slice(0, 99), ...recent(12, slowCompany)], now), null);
  assert.equal(slowNow([...usual(), ...recent(5, slowCompany)], now), null);
  assert.ok(slowNow([...usual(), ...recent(6, slowCompany)], now));
  // 6 turns spread over the hour (one every 10 minutes) are enough; a turn older than the hour is not one of them.
  const spread = Array.from({ length: 6 }, (_, i) => line(now - (i * 10 + 5) * MIN, slowCompany));
  assert.ok(slowNow([...usual(), ...spread], now));
  assert.equal(slowNow([...usual(), ...spread.slice(0, 5), line(now - 61 * MIN, slowCompany)], now), null);
});

test('windows: the usual is the same hours (±2 h), or all hours of the 7 days when those have under 100 turns', () => {
  const w = windows([...usual(), ...recent(6, slowCompany)], now);
  assert.deepEqual([w.scope, w.base.length, w.recent.length], ['hours', 120, 6]);
  // 3 to 5 in the morning is over 2 hours away: with 108 of those in the 7 days and 30 at these hours, all hours stand in.
  const early = []; for (let d = 1; d <= 7; d++) for (let h = 3; h <= 5; h++) for (let k = 0; k < 6; k++) early.push(line(new Date(2026, 11, 2 - d, h, k * 9).getTime()));
  const fb = windows([...early, ...usual().slice(0, 30), ...recent(6, slowCompany)], now);
  assert.deepEqual([fb.scope, fb.base.length], ['all', 138]);
  const r = slowNow([...early, ...recent(6, slowCompany)], now);
  assert.equal(r.scope, 'all');
  assert.match(bannerText(r).html, /With 2 sessions working; usual is 2\.$/);
  assert.match(itText(report([...early, ...recent(6, slowCompany)], now)), /7 days at all hours, as these hours had too few turns, 108 turns\)/);
  // under 100 in all: no usual, no notice
  assert.equal(slowNow([...early.slice(0, 99), ...recent(6, slowCompany)], now), null);
});

test('slowNow: company hook runs that hit their time limit far more often than usual are slow on their own', () => {
  // Turns no longer than usual, but 3 of every 20 hook runs hit the 10 s limit (15%), usual 1 in 50 (2%).
  const base = usual({ hookRuns: 50, hookDeadline: 1, hookLimitS: 10 });
  const r = slowNow([...base, ...recent(8, { hookRuns: 20, hookDeadline: 3, hookLimitS: 10 })], now);
  assert.ok(r);
  assert.equal(r.longer, false);
  assert.deepEqual([r.deadline.now, r.deadline.runs, r.deadline.slow], [24, 160, true]);
  assert.deepEqual(r.cause.names, ['company']);
  const b = bannerText(r);
  assert.equal(b.kind, 'warn');
  assert.match(b.html, /^<b>Hooks set by your company are backed up<\/b> on this computer: 24 hook runs hit the 10 s limit in the last hour \(15% of runs, usual 2%\)\./);
  assert.match(itText(report([...base, ...recent(8, { hookRuns: 20, hookDeadline: 3, hookLimitS: 10 })], now)), /24 hook runs hit the 10 s limit in the last hour \(15% of 160 runs; usual 2%\)\./);
  // With slower turns too, the count is said after the cause.
  const both = bannerText(slowNow([...base, ...recent(8, { ...slowCompany, hookRuns: 20, hookDeadline: 3, hookLimitS: 10 })], now));
  assert.match(both.html, /^Turns are taking .* usual 1\.0 s\. 24 hook runs hit the 10 s limit in the last hour\. Docket's own share/);
  // the usual share, under 2× it, or fewer than 10 runs: no sign
  assert.equal(slowNow([...usual({ hookRuns: 20, hookDeadline: 3 }), ...recent(8, { hookRuns: 20, hookDeadline: 3 })], now), null);
  assert.equal(slowNow([...usual({ hookRuns: 20, hookDeadline: 2 }), ...recent(8, { hookRuns: 20, hookDeadline: 3 })], now), null);
  assert.equal(slowNow([...base, ...recent(8, { hookRuns: 6, hookDeadline: 1 })], now), null); // 8 runs, 17%
  assert.equal(slowNow([...base, ...recent(8, { hookRuns: 40, hookDeadline: 2 })], now), null); // 16 runs, 5%
});

test('slowNow: under 1.5×, or under 15 s more, is not slow', () => {
  assert.equal(slowNow([...usual(), ...recent(12, { ms: 29_000, company: 10_000 })], now), null); // 1.45×
  const quick = usual({ ms: 4000, toolMs: 500, company: 500, docket: 0 });
  assert.equal(slowNow([...quick, ...recent(12, { ms: 14_000, toolMs: 500, company: 10_500, docket: 0 })], now), null); // 3.5× but only 10 s more
});

test('slowNow: turns that only did more work are not slow', () => {
  // Three times the steps and output, each as quick as usual: the turns are longer, nothing is slower.
  const more = { ms: 60_000, tools: 6, toolMs: 6000, outTok: 3000, modelMs: 54_000 - 4000, company: 3000, docket: 600 };
  more.modelMs = 60_000 - 6000 - 3600;
  const base = usual({ ms: 20_000, tools: 2, toolMs: 2000, outTok: 1000, company: 1000, docket: 200, modelMs: 16_800 });
  assert.equal(slowNow([...base, ...recent(12, more)], now), null);
});

test('slowNow: turns that failed, mostly waited on a person or overlapped sleep are left out', () => {
  assert.equal(counts(line(0, { error: true })), false);
  assert.equal(counts(line(0, { waitMs: 15_000 })), false);
  assert.equal(counts(line(0, { slept: true })), false);
  assert.equal(counts(line(0, { waitMs: 2000 })), true);
  assert.equal(slowNow([...usual(), ...recent(12, { ...slowCompany, waitMs: 40_000 })], now), null);
});

test('leftOut: older lines with no slept that spanned a night are left out, here and in the report', () => {
  const night = { ms: 56_669_400, toolMs: 56_336_200, tools: 3 }; // hour 08's p90 on the work computer: one turn across a night
  assert.equal(leftOut(line(0, night)), true);
  assert.equal(leftOut(line(0, { ms: 3 * H, toolMs: 60_000, tools: 200 })), true, '3 hours or more');
  assert.equal(leftOut(line(0, { ms: 4_000_000, toolMs: 3_900_000, tools: 1 })), true, 'an hour-plus turn whose one step took over 30 minutes');
  assert.equal(leftOut(line(0, { ms: 4_000_000, toolMs: 3_000_000, tools: 40 })), false, 'a long turn of many steps is real work');
  assert.equal(counts(line(0, night)), false);
  // two of six slow turns spanned a night: too few left to judge
  assert.equal(slowNow([...usual(), ...recent(4, slowCompany), ...recent(2, { ...slowCompany, ...night })], now), null);
  const text = reportText([...usual().slice(0, 20), line(now - H, night)]);
  assert.match(text, /^20 turns from .* \(1 more left out: they spanned sleep or standby, or mostly waited on you\)\./);
  assert.doesNotMatch(text, /56669/);
});

test('slowStep: shows after 10 slow minutes, stays through a normal stretch under 10 minutes, ends after 10', () => {
  const lines = [...usual(), ...recent(40, slowCompany, now + 30 * MIN)]; // slow turns every 2 minutes, through now + 30 min
  let st = slowStep({}, { lines, now });
  assert.equal(st.show, false);
  st = slowStep(st, { lines, now: now + 9 * MIN });
  assert.equal(st.show, false);
  st = slowStep(st, { lines, now: now + 10 * MIN });
  assert.equal(st.show, true);
  assert.deepEqual(st.report.cause.names, ['company']);
  // The slow turns age out of the hour: normal from 90 minutes on, the banner stays for 10 more.
  const later = [...lines, ...recent(12, {}, now + 90 * MIN)];
  st = slowStep(st, { lines: later, now: now + 90 * MIN });
  assert.equal(st.show, true);
  assert.ok(st.report); // its last report stays with it
  st = slowStep(st, { lines: later, now: now + 99 * MIN });
  assert.equal(st.show, true);
  st = slowStep(st, { lines: later, now: now + 100 * MIN });
  assert.equal(st.show, false);
});

test('slowStep: a normal look in the first 10 minutes starts the hold again', () => {
  const lines = [...usual(), ...recent(40, slowCompany, now + 30 * MIN)];
  let st = slowStep({}, { lines, now });
  st = slowStep(st, { lines: usual(), now: now + 5 * MIN });
  st = slowStep(st, { lines, now: now + 12 * MIN });
  assert.equal(st.show, false);
  st = slowStep(st, { lines, now: now + 22 * MIN });
  assert.equal(st.show, true);
});

test('slowStep: Not now quiets it while it stays on', () => {
  const lines = [...usual(), ...recent(40, slowCompany, now + 30 * MIN)];
  let st = slowStep({}, { lines, now });
  st = slowStep(st, { lines, now: now + 10 * MIN, quietUntil: now + 2 * H });
  assert.equal(st.on, true);
  assert.equal(st.show, false);
  st = slowStep(st, { lines, now: now + 10 * MIN, quietUntil: now });
  assert.equal(st.show, true);
});

test('causeOf: the model when output got slower, steps when each step took longer, the top two when none has half', () => {
  const base = usual({ ms: 20_000, modelMs: 16_800, outTok: 1000 });
  const model = slowNow([...base, ...recent(12, { ms: 50_000, modelMs: 46_800, outTok: 1000, retries: 1 })], now);
  assert.deepEqual(model.cause.names, ['model']);
  assert.match(bannerText(model).html, /Claude's servers answering slowly<\/b>: 21 tokens\/s, usual 60, and 12 requests retried/);
  const steps = slowNow([...usual(), ...recent(12, { ms: 50_000, toolMs: 32_000, modelMs: 16_800 })], now);
  assert.deepEqual(steps.cause.names, ['steps']);
  assert.match(bannerText(steps).html, /the steps' own commands<\/b>: 16 s a step, usual 1\.0 s/);
  const mixed = slowNow([...usual(), ...recent(12, { ms: 50_000, company: 12_000, yours: 12_000, toolMs: 9000, modelMs: 16_800 })], now); // steps grew too, so neither hook source has half
  assert.deepEqual(mixed.cause.names, ['yours', 'company']);
  assert.match(bannerText(mixed).html, /mostly in two places: <b>your own hooks<\/b>.*; and <b>hooks set by your company<\/b>/);
});

test('causeOf: Docket is named, and the banner turns red, when its own lag is high and well over usual', () => {
  const r = slowNow([...usual(), ...recent(12, { ...slowCompany, loopP99: 1200, working: 14 })], now);
  assert.equal(r.cause.lag, true);
  assert.deepEqual(r.cause.names, ['company', 'docket']);
  const b = bannerText(r);
  assert.equal(b.kind, 'bad');
  assert.match(b.html, /<b>Docket itself<\/b> is part of it: its server lagged 1200 ms at times \(usual 30 ms\)\. With 14 sessions working; usual at this hour is 2\.$/);
  // Lag that is high only with the computer busy is no cause: it is said beside Docket's share.
  const busy = bannerText(slowNow([...usual(), ...recent(12, { ...slowCompany, loopP99: 600 })], now));
  assert.equal(busy.kind, 'warn');
  assert.match(busy.html, /Docket's own share: under 1% \(its server lagged 600 ms at times, usual 30 ms\)\. With 2 sessions working/);
});

test('bannerText: the company case says how much longer, the hooks\' time now and usual, and Docket\'s share', () => {
  const b = bannerText(slowNow([...usual(), ...recent(12, slowCompany)], now));
  assert.equal(b.kind, 'warn');
  assert.equal(b.html, 'Turns are taking <b>3.0× as long as usual</b> on this computer (median 1 min, usual 20 s). Most of the extra time is <b>hooks set by your company</b>: they held turns up 41 s each, usual 1.0 s. Docket\'s own share: under 1%. With 2 sessions working; usual at this hour is 2.');
});

test('statsOf: lines from before hook sources were kept share their hook time out as the recent turns do', () => {
  const r = slowNow([...usual({ legacy: true }), ...recent(12, slowCompany)], now);
  assert.equal(r.usual.estimated, true);
  assert.ok(r.usual.parts.company > 900 && r.usual.parts.company < 1200, `usual company ${r.usual.parts.company}`);
  assert.deepEqual(r.cause.names, ['company']);
  // With no line saying whose, hooks are not called the person's own.
  const none = slowNow([...usual({ legacy: true }), ...recent(12, { ...slowCompany, legacy: true })], now);
  assert.match(bannerText(none).html, /<b>hooks<\/b> \(whose, Docket can tell only for turns from now on\)/);
  assert.equal(statsOf([]).turns, 0);
});

test('itText: plain text for a ticket, with the computer, the parts now and usual, the slowest hooks and the share', () => {
  const hook = { event: 'PreToolUse', source: 'company', file: 'C:\\ProgramData\\ClaudeCode\\managed-settings.d\\agent.json', match: '*', runs: 3, ms: 30_000, maxMs: 12_000 };
  const lines = [...usual(), ...recent(12, { ...slowCompany, hooks: [hook] })];
  const text = itText(report(lines, now), { computer: 'CRLT-1234', version: '1.300.0' });
  assert.match(text, /^Claude Code slowdown on CRLT-1234, 2026-12-02 \d\d:\d\d–\d\d:\d\d \(12 turns\)\n/);
  assert.match(text, /Median turn: 1 min \(this computer's usual: 20 s, 7 days at the same hours, 120 turns\)\nSessions working: 2 \(usual at this hour 2\)\n/);
  assert.match(text, /  Company hooks \(managed settings\)  41 s +\/  1\.0 s +\+40 s/);
  assert.match(text, /Slowest hooks \(all from managed settings\):\n  PreToolUse \(\*\) +managed-settings\.d\/agent\.json: 36 runs, 10 s each, slowest 12 s, total 6 min/);
  assert.match(text, /Hooks set by policy accounted for (9\d|100)% of the added time\./);
  assert.match(text, /Measured by Docket 1\.300\.0/);
  assert.equal(itText(report(usual(), now)), 'No turns in the last hour to compare.\n');
});

test('secs and fileLabel', () => {
  assert.deepEqual([secs(300), secs(8400), secs(42_000), secs(72_000), secs(60_000), secs(3_840_000)], ['0.3 s', '8.4 s', '42 s', '1 min 12 s', '1 min', '1 h 4 min']);
  assert.equal(fileLabel('C:\\Program Files\\ClaudeCode\\managed-settings.json'), 'managed-settings.json');
  assert.equal(fileLabel('/Library/Application Support/ClaudeCode/managed-settings.d/audit.json'), 'managed-settings.d/audit.json');
  assert.equal(fileLabel('C:\\Users\\pat\\.claude\\settings.json', 'C:\\Users\\pat\\.claude'), '~/.claude/settings.json');
  assert.equal(fileLabel('C:\\Docket\\plugin\\hooks\\hooks.json'), "Docket's plugin");
  assert.equal(fileLabel(''), 'a plugin');
});

// ---------- where the managed settings are, on each platform ----------
test('hookSourceOf: managed settings are the company\'s on each platform, Docket\'s plugin is Docket\'s, the rest yours', () => {
  assert.equal(hookSourceOf('C:\\ProgramData\\ClaudeCode\\managed-settings.d\\agent.json', { platform: 'win32' }), 'company');
  assert.equal(hookSourceOf('c:\\program files\\claudecode\\managed-settings.json', { platform: 'win32' }), 'company'); // no case on Windows
  assert.equal(hookSourceOf('C:\\ProgramData\\ClaudeCodeX\\managed-settings.json', { platform: 'win32' }), 'yours'); // a folder that only starts the same
  assert.equal(hookSourceOf('/Library/Application Support/ClaudeCode/managed-settings.json', { platform: 'darwin' }), 'company');
  assert.equal(hookSourceOf('/etc/claude-code/managed-settings.d/a.json', { platform: 'linux' }), 'company');
  assert.equal(hookSourceOf('/Users/pat/.claude/settings.json', { platform: 'darwin' }), 'yours');
  assert.equal(hookSourceOf('C:\\Docket\\plugin\\hooks\\hooks.json', { platform: 'win32', pluginDir: 'C:\\Docket\\plugin' }), 'docket');
  assert.equal(hookSourceOf('/opt/docket/plugin/hooks/hooks.json', { platform: 'darwin', pluginDir: '/opt/docket/plugin' }), 'docket');
});

test('managedSettingsFiles: managed-settings.json, then managed-settings.d/*.json in name order, in each folder', () => {
  const list = (d) => { if (d === 'C:\\ProgramData\\ClaudeCode\\managed-settings.d') return ['z.json', 'a.json', 'notes.txt']; throw new Error('none'); };
  assert.deepEqual(managedSettingsFiles('win32', list), [
    'C:\\Program Files\\ClaudeCode\\managed-settings.json', 'C:\\ProgramData\\ClaudeCode\\managed-settings.json',
    'C:\\ProgramData\\ClaudeCode\\managed-settings.d\\a.json', 'C:\\ProgramData\\ClaudeCode\\managed-settings.d\\z.json',
  ]);
  assert.deepEqual(managedSettingsFiles('darwin', () => ['x.json']), ['/Library/Application Support/ClaudeCode/managed-settings.json', '/Library/Application Support/ClaudeCode/managed-settings.d/x.json']);
  assert.deepEqual(managedSettingsDirs('linux'), ['/etc/claude-code']);
});

test('turnLine: the hooks by source and the turn\'s other figures', () => {
  const l = turnLine({ at: 1_000_000, ms: 10_000, split: { modelMs: 4000, toolMs: 1000, hookMs: 5000 }, working: 1,
    byHook: { hookCompanyMs: 4000, hookOwnMs: 600, hookDocketMs: 400, hooks: [{ event: 'Stop', source: 'company', file: 'a', match: '*', runs: 1, ms: 4000, maxMs: 4000 }] },
    extra: { waitMs: 0, retries: 2, pageMs: null } });
  assert.deepEqual([l.hookCompanyMs, l.hookOwnMs, l.hookDocketMs, l.hooks.length, l.retries, l.waitMs], [4000, 600, 400, 1, 2, 0]);
  const t = turnLine({ at: 1, ms: 20_000, split: { modelMs: 1, toolMs: 1, hookMs: 1 }, working: 1, byHook: { hookCompanyMs: 1, hookOwnMs: 0, hookDocketMs: 0, hooks: [], hookRuns: 6, hookDeadline: 2, hookLimitS: 10 } });
  assert.deepEqual([t.hookRuns, t.hookDeadline, t.hookLimitS], [6, 2, 10]);
  assert.equal('hookRuns' in l, false);
  assert.equal('hookCompanyMs' in turnLine({ at: 1, ms: 1, working: 0 }), false);
});

test('SLOW: the thresholds the issue set', () => {
  assert.deepEqual([SLOW.ratio, SLOW.addMs, SLOW.holdMs, SLOW.normalMs, SLOW.quietMs, SLOW.baseTurns, SLOW.minTurns, SLOW.windowMs], [1.5, 15_000, 600_000, 600_000, 7_200_000, 100, 6, 3_600_000]);
  assert.deepEqual([SLOW.deadlineRuns, SLOW.deadlineShare, SLOW.deadlineTimes], [10, 0.06, 2]);
});
