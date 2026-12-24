// The Usage page's Save diagnostics file (#1660): what woke a session's turns (costs.mjs sessionWakes), the kind of
// each wake message, the steps tables' grouping, and the file's shape. Covers usage-diagnostics.mjs. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionWakes, noticeKind } from '../costs.mjs';
import { buildDiagnostics, stepGroups, topSessionIds, STEP_VIEWS, FORMAT, activityOf, ACTIVITIES } from '../usage-diagnostics.mjs';

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
const PRICING = path.join(ROOT, 'pricing.json');
const T0 = new Date(2026, 9, 20, 10, 0, 0).getTime();
const at = (s) => new Date(T0 + s * 1000).toISOString();
let n = 0;
const usage = { input_tokens: 1000, output_tokens: 100 };
const msg = (s, text) => ({ type: 'user', uuid: `u${n++}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'text', text }] } });
const reply = (s, content = [{ type: 'text', text: 'ok' }]) => ({ type: 'assistant', uuid: `a${n++}`, requestId: `r${n}`, timestamp: at(s), message: { id: `m${n}`, model: 'claude-opus-5-5', content, usage } });
const result = (s, id) => ({ type: 'user', uuid: `t${n++}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] } });
const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const REPORT = (title) => `<session-report>\n- "${title}" finished: done.\n</session-report>`;
const NOTICE = (id, k) => `(From Docket: the pull request #${k} from session ${id} has passed its checks.)`;

function session(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-'));
  const file = path.join(dir, 'S1.jsonl');
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

test('a wake message’s kind leaves out what changes from one to the next', () => {
  assert.equal(noticeKind(NOTICE('73d70e03-a8c1-452d-af08-d43574aced09', 12)), noticeKind(NOTICE('11111111-2222-3333-4444-555555555555', 1650)));
  assert.equal(noticeKind(REPORT('Fix it')), noticeKind(REPORT('Build the other thing')));
  assert.match(noticeKind(REPORT('Fix it')), /^<session-report>/);
  assert.equal(noticeKind('<task-notification><status>completed</status></task-notification>'), '<task-notification> completed');
  assert.ok(noticeKind('(From Docket: ' + 'x'.repeat(500) + ')').length <= 90);
});

test("the turns something else started, each with its cost and message; the person's words left out", () => {
  const file = session([
    msg(0, 'my secret plan for the login page'), reply(10),
    msg(100, REPORT('Fix it')), reply(110, [tool('b1', 'Bash')]), result(120, 'b1'), reply(130),
    msg(200, REPORT('Other')), reply(210, [tool('q', 'mcp__portal__report_quiet', { reason: 'news' })]), result(215, 'q'), reply(220),
    msg(300, NOTICE('73d70e03-a8c1-452d-af08-d43574aced09', 9)), reply(310),
    msg(400, '<command-name>/model</command-name>'), reply(410), // not a turn: stays in the notice's turn
  ]);
  const w = sessionWakes(file, 'S1', PRICING);
  assert.equal(w.personTurns, 1);
  assert.ok(w.personCost > 0);
  assert.equal(w.wakes, 3);
  assert.deepEqual(w.turns.map((t) => t.cause).sort(), ['notice', 'report', 'report-quiet']);
  assert.ok(!JSON.stringify(w).includes('secret plan'));
  const report = w.turns.find((t) => t.cause === 'report'), notice = w.turns.find((t) => t.cause === 'notice');
  assert.ok(Math.abs(report.cost - 2 * w.personCost) < 1e-4, 'a report turn of two replies costs two replies');
  assert.ok(Math.abs(notice.cost - 2 * w.personCost) < 1e-4, 'the local command is not a turn of its own');
  assert.match(report.text, /^<session-report> - "Fix it" finished/);
  // the two report wakes are one kind, costliest kind first
  assert.equal(w.kinds.length, 2);
  assert.equal(w.kinds.find((k) => k.cause === 'report').turns, 2);
  assert.ok(w.kinds[0].cost >= w.kinds[1].cost);
  // only the days asked for
  const none = sessionWakes(file, 'S1', PRICING, () => false);
  assert.deepEqual([none.wakes, none.personTurns, none.turns.length], [0, 0, 0]);
  // the costliest turns, at most max
  assert.equal(sessionWakes(file, 'S1', PRICING, undefined, null, 1).turns.length, 1);
});

const STEPS = [
  { SessionId: 'a', Date: '2026-12-01', Tool: 'Bash', Detail: 'git diff', Steps: 3, Cost: 0.3, Chars: 300, Asked: 0.01 },
  { SessionId: 'a', Date: '2026-12-01', Tool: 'mcp__portal__mark_turn', Steps: 2, Cost: 0.2, Chars: 20 },
  { SessionId: 'b', Date: '2026-12-01', Tool: 'Agent', Detail: 'Explore', Steps: 1, Cost: 1 },
  { SessionId: 'b', Date: '2026-12-01', Tool: '(start of turn)', Steps: 4, Cost: 0.4 },
];

test('the steps tables group as the page shows them', () => {
  const tool = stepGroups(STEPS, 'tool');
  assert.deepEqual(tool.lines.map((g) => g.key), ['Agent', 'Bash', 'mcp__portal__mark_turn', '(start of turn)']); // not-a-step last
  assert.equal(Math.round(tool.untied * 10), 4);
  assert.deepEqual(stepGroups(STEPS, 'command').lines.map((g) => g.key), ['git diff']);
  assert.deepEqual(stepGroups(STEPS, 'mcp').lines.map((g) => g.key), ['portal']);
  assert.deepEqual(stepGroups(STEPS, 'agent').lines.map((g) => g.key), ['Explore']);
  assert.deepEqual(stepGroups(STEPS, 'activity').lines.map((g) => g.key), ['Helper agents', 'Git and pull requests', 'Docket bookkeeping']);
});

test('each step falls in one activity (#1771)', () => {
  const cases = [
    ['Bash', 'gh pr', 'Git and pull requests'], ['PowerShell', 'git worktree', 'Git and pull requests'],
    ['Bash', 'npm test', 'Running scripts and tests'], ['Bash', 'python3.12', 'Running scripts and tests'], ['PowerShell', 'Stop-Process', 'Running scripts and tests'],
    ['Bash', 'sed', 'Reading code and files'], ['PowerShell', 'Get-Content', 'Reading code and files'], ['Read', '', 'Reading code and files'],
    ['Edit', '', 'Editing files'], ['Bash', 'mkdir', 'Editing files'],
    ['mcp__portal__mark_turn', '', 'Docket bookkeeping'], ['ToolSearch', '', 'Docket bookkeeping'],
    ['mcp__portal__start_session', '', 'Coordinating sessions'], ['mcp__portal__plan_claim_task', '', 'Coordinating sessions'],
    ['mcp__playwright__browser_click', '', 'Browser and web'], ['mcp__portal__mouse_click', '', 'Browser and web'], ['WebFetch', '', 'Browser and web'],
    ['AskUserQuestion', '', 'Asking you'], ['Workflow agent', 'x', 'Helper agents'],
    ['mcp__claude_ai_Slack__slack_read_channel', '', 'Other connectors'], ['Bash', 'foreach', 'Other commands'], ['Bash', '', 'Other commands'], ['Mystery', '', 'Other tools'],
  ];
  for (const [tool, detail, want] of cases) assert.equal(activityOf(tool, detail), want, `${tool} ${detail}`);
  for (const [, , want] of cases) assert.ok(ACTIVITIES.includes(want) || want.startsWith('Other '), want);
});

test('the file holds the rows, totals, four steps tables, the 10 costliest sessions with their wakes, and the app’s facts', () => {
  const rows = [];
  for (let i = 0; i < 12; i++) for (const cause of ['person', 'report']) rows.push({ SessionId: `s${i}`, Date: '2026-12-01', Client: 'd1', GroupId: 'g1', Title: `Session ${i}`,
    Family: `s${i}`, FamilyTitle: `Session ${i}`, Gone: '', Brand: 'claude', Source: 'main', Model: 'claude-opus-5-5', Cause: cause, Turns: 2, Cost: i + (cause === 'report' ? 0.5 : 0) });
  const report = { rows, models: { 'claude-opus-5-5': 'Opus 5.5' }, shift: { s11: { shifted: true } },
    connections: [{ key: 'apikey:host:abcd1234', label: 'API key …wxyz', kind: 'apikey', detail: 'private detail', exact: true, brands: ['claude'], desks: ['d1'] }],
    companies: [{ id: 'd1', name: 'Northwind', color: '#123456', groups: [{ id: 'g1', name: 'Web', color: null }] }] };
  const server = { about: { version: '9.9.9', commit: 'abc1234', platform: 'win32' }, desks: [{ id: 'd1', name: 'Northwind', startGear: { claude: 'sonnet' } }],
    wakes: { s11: { personTurns: 2, personCost: 1, wakes: 1, turns: [{ at: '2026-12-01T10:00:00Z', cause: 'report', cost: 0.5, text: '<session-report> x' }],
      kinds: [{ kind: '<session-report> x', cause: 'report', turns: 1, cost: 0.5 }] },
    s10: { kinds: [{ kind: '<session-report> x', cause: 'report', turns: 3, cost: 0.2 }], turns: [] } } };
  const totals = { cost: 72, coord: 6, byCause: { person: 66, report: 6, '': 0 }, compactions: 0, expiries: 3, startCost: 1 };
  const d = buildDiagnostics({ report, rows, steps: STEPS, range: { from: '2026-12-01', to: '2026-12-01' }, filters: { dates: 'custom' }, totals,
    overhead: [['Coordination', 6], ['Docket notices', 0]], shift: { sessions: 1, saved: 2 }, server, made: '2026-12-14T00:00:00.000Z' });

  assert.equal(d.kind, 'docket-usage-diagnostics');
  assert.equal(d.format, FORMAT);
  for (const k of ['made', 'range', 'filters', 'readme', 'about', 'desks', 'totals', 'overhead', 'shift', 'steps', 'topSessions', 'wakeKinds', 'sessions', 'rows', 'models', 'connections', 'companies']) assert.ok(k in d, k);
  assert.deepEqual(d.about, server.about);
  // rows as columns + data, the session-wide fields once per session
  assert.equal(d.rows.data.length, rows.length);
  assert.equal(d.rows.columns[0], 'SessionId');
  assert.ok(!d.rows.columns.includes('Title'));
  const col = (name) => d.rows.columns.indexOf(name);
  assert.equal(d.rows.data[1][col('Cause')], 'report');
  assert.deepEqual(d.sessions.s3, { title: 'Session 3', desk: 'd1', deskName: 'Northwind', group: 'Web', brand: 'claude', family: 's3', familyTitle: 'Session 3', gone: '' });
  // totals with the unrecorded cause named, the overhead's share of spend
  assert.equal(d.totals.byCause.none, 0);
  assert.deepEqual(d.overhead[0], { part: 'Coordination', cost: 6, share: 8.33 });
  assert.deepEqual(Object.keys(d.steps), Object.keys(STEP_VIEWS));
  assert.deepEqual(d.steps.tool.at(-1), { notAStep: '(start of turn)', steps: 4, sessions: 1, cost: 0.4, avgCost: 0.1, avgResultChars: 0, asked: 0 });
  // the 10 costliest, costliest first, each by cause, source and model, with its wakes
  assert.equal(d.topSessions.length, 10);
  assert.deepEqual(d.topSessions.map((s) => s.id), topSessionIds(rows));
  assert.equal(d.topSessions[0].id, 's11');
  assert.deepEqual(d.topSessions[0].byCause, { person: { turns: 2, cost: 11 }, report: { turns: 2, cost: 11.5 } });
  assert.deepEqual(d.topSessions[0].byModel, { 'Opus 5.5': { turns: 4, cost: 22.5 } });
  assert.deepEqual(d.topSessions[0].shift, { shifted: true });
  assert.equal(d.topSessions[0].wakes.turns[0].text, '<session-report> x');
  assert.equal(d.topSessions[9].wakes, null);
  assert.deepEqual(d.wakeKinds, [{ kind: '<session-report> x', cause: 'report', turns: 4, cost: 0.7, sessions: 2 }]);
  // nothing the desk list or the connections keep beyond names: no details, colors, folders
  assert.deepEqual(d.connections[0], { key: 'apikey:host:abcd1234', label: 'API key …wxyz', kind: 'apikey', brands: ['claude'], desks: ['d1'] });
  assert.ok(!JSON.stringify(d).includes('private detail'));
  assert.deepEqual(d.companies, [{ id: 'd1', name: 'Northwind', groups: [{ id: 'g1', name: 'Web' }] }]);
  // it survives being written as JSON
  assert.deepEqual(JSON.parse(JSON.stringify(d)).topSessions.length, 10);
});
