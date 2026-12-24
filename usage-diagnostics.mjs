// The Usage page's Save diagnostics file (#1660): one JSON file with everything behind the page for the dates shown,
// so a session on another computer can break the spend down from it alone. The page adds up what it shows (its cards'
// totals) and asks the app for what only the app has (version, commit, desks' gear settings, and the messages that
// woke the costliest sessions' turns, /api/usage/diagnostics); this module puts them together. It also holds the
// steps table's grouping, so the file's steps tables are the ones the page shows. Runs in the page and in node.
export const FORMAT = 1;

// ---------- spend by step (#1094) ----------
export const NO_STEP = { '(start of turn)': 'Start of a turn: the first call after a message, no tool result to read', '(compaction)': 'Compactions (estimated), and the call after each' };
const mcpServer = (tool) => tool.match(/^mcp__(.+?)__/)?.[1] || '';
// What a step was for, in a short fixed list (#1771): to find work a script, or Docket itself, could do with no model call.
// A shell call goes by its command's first word (steps.mjs commandKind), so a chained one counts as its first command.
const READ_CMDS = new Set(['grep', 'rg', 'sed', 'awk', 'cat', 'head', 'tail', 'less', 'ls', 'dir', 'find', 'wc', 'od', 'xxd', 'diff', 'jq', 'sort', 'uniq',
  'cut', 'tr', 'file', 'stat', 'du', 'tree', 'type', 'findstr', 'Get-Content', 'Get-ChildItem', 'Select-String', 'Get-Item', 'Test-Path', 'Measure-Object']);
const EDIT_CMDS = new Set(['mkdir', 'cp', 'mv', 'rm', 'touch', 'tee', 'chmod', 'ln', 'unzip', 'tar', 'Copy-Item', 'Move-Item', 'Remove-Item', 'New-Item',
  'Set-Content', 'Add-Content', 'Out-File', 'Rename-Item', 'Expand-Archive']);
const RUN_CMDS = new Set(['node', 'python', 'py', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'pytest', 'jest', 'vitest', 'curl', 'wget', 'bash', 'sh',
  'pwsh', 'powershell', 'cmd', 'kill', 'lsof', 'ps', 'netstat', 'taskkill', 'tasklist', 'Invoke-WebRequest', 'Invoke-RestMethod', 'Start-Process',
  'Stop-Process', 'Get-Process', 'Get-NetTCPConnection']);
const BOOKKEEPING = new Set(['ToolSearch', 'TodoWrite', 'TaskStop', 'KillShell', 'BashOutput', 'Monitor', 'ScheduleWakeup', 'Skill']);
const COORDINATING = /^(start_session|send_to_session|get_session_report|close_session|list_sessions|link_session|set_parent|search_group_sessions|read_group_session|ask_desk|propose_|plan_|send_to_agent|run_schedule)/;
export const ACTIVITIES = ['Git and pull requests', 'Running scripts and tests', 'Reading code and files', 'Editing files', 'Docket bookkeeping',
  'Coordinating sessions', 'Browser and web', 'Asking you', 'Helper agents', 'Other connectors', 'Other commands', 'Other tools'];
export function activityOf(tool, detail = '') {
  if (tool === 'Bash' || tool === 'PowerShell') {
    const first = String(detail).split(' ')[0].replace(/[\d.]+$/, ''); // python3.12 is python
    return first === 'git' || first === 'gh' ? ACTIVITIES[0] : RUN_CMDS.has(first) ? ACTIVITIES[1] : READ_CMDS.has(first) ? ACTIVITIES[2]
      : EDIT_CMDS.has(first) ? ACTIVITIES[3] : 'Other commands';
  }
  if (['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'].includes(tool)) return ACTIVITIES[2];
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) return ACTIVITIES[3];
  if (BOOKKEEPING.has(tool)) return ACTIVITIES[4];
  if (['WebFetch', 'WebSearch'].includes(tool)) return ACTIVITIES[6];
  if (tool === 'AskUserQuestion') return ACTIVITIES[7];
  if (['Agent', 'Task', 'Workflow', 'Workflow agent'].includes(tool)) return ACTIVITIES[8];
  const server = mcpServer(tool), name = tool.slice(`mcp__${server}__`.length);
  if (server === 'portal') return COORDINATING.test(name) ? ACTIVITIES[5] : /^(screen_shot|mouse_|key_)/.test(name) ? ACTIVITIES[6] : ACTIVITIES[4];
  if (/playwright|browser|chrome|computer/i.test(server)) return ACTIVITIES[6];
  return server ? 'Other connectors' : 'Other tools';
}
export const STEP_VIEWS = {
  tool: { head: 'Tool', key: (s) => s.Tool },
  command: { head: 'Command', key: (s) => (s.Tool === 'Bash' || s.Tool === 'PowerShell' ? s.Detail || '(other)' : null) },
  mcp: { head: 'MCP server', key: (s) => mcpServer(s.Tool) || null },
  agent: { head: 'Agent kind', key: (s) => (s.Tool === 'Agent' || s.Tool === 'Task' ? s.Detail || 'general-purpose' : s.Tool === 'Workflow' || s.Tool === 'Workflow agent' ? 'Workflow' : null) },
  activity: { head: 'Activity', key: (s) => activityOf(s.Tool, s.Detail) },
};
// The step lines grouped one view's way, costliest first, the lines that are not a step (only in the tool view) last;
// untied and tied: what those two kinds cost in all.
export function stepGroups(steps, view) {
  const v = STEP_VIEWS[view] || STEP_VIEWS.tool, groups = new Map();
  let untied = 0, tied = 0;
  for (const s of steps) {
    if (NO_STEP[s.Tool]) { untied += s.Cost; if (view !== 'tool') continue; }
    else tied += s.Cost;
    const k = NO_STEP[s.Tool] ? s.Tool : v.key(s);
    if (k == null) continue;
    const g = groups.get(k) || { key: k, steps: 0, cost: 0, chars: 0, asked: 0, sessions: new Set(), untied: !!NO_STEP[s.Tool] };
    g.steps += s.Steps; g.cost += s.Cost; g.chars += s.Chars || 0; g.asked += s.Asked || 0; g.sessions.add(s.SessionId);
    groups.set(k, g);
  }
  return { lines: [...groups.values()].sort((x, y) => x.untied - y.untied || y.cost - x.cost), untied, tied };
}
// One view's lines as the steps CSV has them.
const r4 = (n) => Math.round(n * 10000) / 10000;
export const stepTable = (lines) => lines.map((g) => ({ [g.untied ? 'notAStep' : 'key']: g.key, steps: g.steps, sessions: g.sessions.size, cost: r4(g.cost),
  avgCost: r4(g.steps ? g.cost / g.steps : 0), avgResultChars: Math.round(g.steps ? g.chars / g.steps : 0), asked: r4(g.asked) }));

// ---------- the costliest sessions ----------
export function topSessionIds(rows, n = 10) {
  const cost = new Map();
  for (const r of rows) cost.set(r.SessionId, (cost.get(r.SessionId) || 0) + (r.Cost || 0));
  return [...cost].sort((a, b) => b[1] - a[1]).slice(0, n).map(([id]) => id);
}
const addTo = (m, k, r) => { const x = (m[k || ''] ||= { turns: 0, cost: 0 }); x.turns += r.Turns || 0; x.cost = r4(x.cost + (r.Cost || 0)); };

// Fields that are the same on every row of a session: kept once per session, not on each row.
const SESSION_FIELDS = ['Title', 'Family', 'FamilyTitle', 'Gone', 'Client', 'GroupId', 'Group', 'Brand'];

// report: /api/usage/report; rows and steps: those the page shows (its filters and dates); range: { from, to };
// filters: the page's filters; totals: its cards' sums (usage.html totals()); overhead: [[part, cost]] of the Docket
// overhead card; shift: the Shift savings card's sums or null; server: /api/usage/diagnostics for these dates and the
// costliest sessions; made: when the file was made (ISO).
export function buildDiagnostics({ report, rows, steps, range, filters = {}, totals = {}, overhead = [], shift = null, server = {}, made = new Date().toISOString() }) {
  const companies = new Map((report.companies || []).map((c) => [c.id, c]));
  const groupName = (desk, id) => companies.get(desk)?.groups?.find((g) => g.id === id)?.name || '';
  const cost = totals.cost || rows.reduce((a, r) => a + (r.Cost || 0), 0);
  const share = (v) => (cost ? Math.round((v / cost) * 10000) / 100 : 0);

  const sessions = {};
  for (const r of rows) sessions[r.SessionId] ||= { title: r.Title || '', desk: r.Client, deskName: companies.get(r.Client)?.name || r.Client, group: groupName(r.Client, r.GroupId),
    brand: r.Brand || 'claude', family: r.Family || r.SessionId, familyTitle: r.FamilyTitle || '', gone: r.Gone || '' };
  const columns = ['SessionId', ...new Set(rows.flatMap((r) => Object.keys(r)).filter((k) => k !== 'SessionId' && !SESSION_FIELDS.includes(k)))];

  const top = topSessionIds(rows).map((id) => {
    const own = rows.filter((r) => r.SessionId === id), byCause = {}, bySource = {}, byModel = {};
    for (const r of own) { addTo(byCause, r.Cause, r); addTo(bySource, r.Source, r); addTo(byModel, report.models?.[r.Model] || r.Model, r); }
    const days = own.map((r) => r.Date).sort();
    return { id, ...sessions[id], cost: r4(own.reduce((a, r) => a + (r.Cost || 0), 0)), turns: own.reduce((a, r) => a + (r.Turns || 0), 0),
      firstDay: days[0], lastDay: days.at(-1), byCause, bySource, byModel, shift: report.shift?.[id] || null, wakes: server.wakes?.[id] || null };
  });
  // Every wake of those sessions added up by the kind of message, across them: which notices and reports cost the most.
  const kinds = new Map();
  for (const s of top) for (const k of s.wakes?.kinds || []) {
    const x = kinds.get(k.kind) || kinds.set(k.kind, { kind: k.kind, cause: k.cause, turns: 0, cost: 0, sessions: 0 }).get(k.kind);
    x.turns += k.turns; x.cost = r4(x.cost + k.cost); x.sessions++;
  }

  return {
    kind: 'docket-usage-diagnostics', format: FORMAT, made, range, filters,
    readme: README,
    about: server.about || null,
    desks: server.desks || [],
    totals: { ...totals, byCause: Object.fromEntries(Object.entries(totals.byCause || {}).map(([k, v]) => [k || 'none', r4(v)])) },
    overhead: overhead.map(([part, v]) => ({ part, cost: r4(v), share: share(v) })),
    shift,
    steps: Object.fromEntries(Object.keys(STEP_VIEWS).map((v) => [v, stepTable(stepGroups(steps, v).lines)])),
    topSessions: top,
    wakeKinds: [...kinds.values()].sort((a, b) => b.cost - a.cost),
    sessions,
    rows: { columns, data: rows.map((r) => columns.map((c) => r[c] ?? null)) },
    models: report.models || {},
    connections: (report.connections || []).map(({ key, label, kind, brands, desks }) => ({ key, label, kind, brands, desks })),
    companies: (report.companies || []).map((c) => ({ id: c.id, name: c.name, groups: (c.groups || []).map((g) => ({ id: g.id, name: g.name })) })),
  };
}

const README = {
  purpose: "Docket's Usage page for the dates in range, saved to be read elsewhere: every cost is in US dollars, at the rate each account pays.",
  rows: 'One row per session, day, source (main: the session; agent: helper agents; compact: compaction; docket: Docket\'s own calls), model and cause, as columns + data. Session-wide fields (title, desk, group, family) are in sessions.',
  causes: "What started each turn: person (the user's messages), brief (a child's start brief), send (work sent by a session), report / report-quiet (a child's report woke it; -quiet: it ended in report_quiet), notice-coord (Docket's notes about its sessions), resume (a Docket note handing back work the session waited on: a wait_until answer, a resume after a pause or queue stop, a sign-in done, an allowed step, a stalled step stopped; the work itself, not overhead), notice (other Docket notices), task (a background task), pilot (an autopilot run), docket:* (Docket's own calls), none (not recorded).",
  totals: "The Usage page's cards' sums for these rows: cost, main/agent/compact by source, coord (coordination), compactions, expiries (cache expiries), starts and startCost, childStart, short children, rules (Docket's instructions, an estimate inside the costs), hypo and savings (against one model), *Sec (seconds).",
  overhead: 'The Docket overhead card: what Docket itself costs, part by part, with each part\'s share (%) of all spend.',
  steps: "Spend by step: each tool call charged the model call that read its result. tool, command (Bash/PowerShell), mcp (by server), agent (helper agents by kind). notAStep lines are turns' first calls and compactions.",
  topSessions: "The 10 costliest sessions in range: turns and cost by cause, source and model, and wakes: the turns something other than the user started, each with the start of the message that woke it (turns, costliest first), and added up by the kind of message (kinds). The user's own words are left out.",
  wakeKinds: 'The kinds of wake message added up across those sessions: which notices and reports cost the most.',
  about: 'Docket version, commit and platform; desks: each desk\'s name and Shift/gear settings.',
};
