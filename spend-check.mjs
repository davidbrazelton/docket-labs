// The weekly spend check (#1078): ways a desk could spend less, each priced in dollars per week, from records Docket
// already keeps. No model call anywhere: it is arithmetic over the usage rows (costs.mjs), the spend by step
// (steps.mjs), the schedules and their runs, and the checks Docket already has, used here as detectors rather than
// done again: the start-cost tally (start-offer.mjs), the top-gear price (shift-savings.mjs), keep-warm's size
// threshold (keep-warm.mjs), the setup check's report (setup-size.mjs) and the daily budget (budget-stop.mjs).
// The findings feed the Ways to save card on the AI Usage page and a weekly report file per desk
// (data/spend-checks/<desk>/<Monday>.md).
import { startTally } from './start-offer.mjs';
import { gearIndex, priceTokens } from './shift-savings.mjs';
import { KEEP_WARM } from './keep-warm.mjs';
import { budgetStopped } from './budget-stop.mjs';

// One place to change them. min: the least saving per week a finding needs to be listed; handoffTokens: the size a
// fresh session starts at after a handoff; bigContext: the context a long session's day must reach to count;
// longDays: the days a session must have run on; scheduleWeekly: what a schedule must cost a week to be listed;
// recurring: sessions with the same kind of title over `weeks` weeks to count as a recurring kind; top: findings kept.
export const SPEND_CHECK = { min: 1, handoffTokens: 20000, bigContext: 150000, longDays: 3, scheduleWeekly: 2, recurring: 3, weeks: 4, top: 10 };

const DAY = 864e5;
const ymd = (d) => new Date(d).toLocaleDateString('en-CA');
const round = (n) => Math.round((n || 0) * 100) / 100;
export const dollars = (n) => (Math.abs(n) >= 10 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${(n || 0).toFixed(2)}`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// The week the check looks at: the last whole Monday to Sunday before `now`, and the Monday after it (the report's
// name). { from, to, day } as YYYY-MM-DD.
export function checkWeek(now = Date.now()) {
  const d = new Date(now); d.setHours(12, 0, 0, 0);
  const monday = new Date(d.getTime() - ((d.getDay() + 6) % 7) * DAY);
  return { from: ymd(monday.getTime() - 7 * DAY), to: ymd(monday.getTime() - DAY), day: ymd(monday) };
}
const daysBefore = (date, n) => ymd(Date.parse(date + 'T12:00:00') - n * DAY);

// A row's context: what each model call in it read, on average.
const contextOf = (r) => (r.Turns ? ((r.InputTokens || 0) + (r.CacheRead || 0) + (r.CacheCreate || 0)) / r.Turns : 0);

// Steps that only read or search, which a lower gear does as well as the top one.
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);
const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'ls', 'find', 'grep', 'rg', 'wc', 'tree', 'git status', 'git log', 'git diff', 'git show', 'git blame',
  'Get-Content', 'Get-ChildItem', 'Select-String', 'gh issue', 'gh pr']);
export const readStep = (s) => READ_TOOLS.has(s.Tool) || ((s.Tool === 'Bash' || s.Tool === 'PowerShell') && READ_COMMANDS.has(s.Detail));

// ---------- the detectors ----------
// Each takes the check's context and returns findings: { kind, title, lines, weekly (dollars a week saved), rule,
// sessions: [ids, dearest first], action: { kind, ... } }. ctx: { rows (the desk's Claude rows, every date), steps
// ([{ SessionId, Date, Tool, Detail, Cost }]), schedules ([{ id, title, cron, enabled, runs: [{ at, sessionId }] }]),
// gearIds (cheapest first), gearNames, rates (model, date) -> pricing rates, split, cacheTtl (300, 3600 or null), setup
// ({ slimMonthly, slim } from the setup check, or null), budget, from, to, titles: id -> title }.

// Reading and searching done on the top gear (#1094's steps): what those steps cost, less what the gear below would
// have charged for the same tokens. The saving is the steps' cost times the share the lower gear saves on that
// session's own tokens (its cache reads cost the same on both, so the share is smaller than the list prices suggest).
export function gearFinding(ctx) {
  const { rows, steps, gearIds, rates, from, to } = ctx;
  if (!gearIds?.length || gearIds.length < 2) return [];
  const top = gearIds.length - 1, lower = gearIds[top - 1];
  const bySession = new Map(); // session -> { top, low, all }: its week's main rows priced at both gears
  for (const r of rows) {
    if (r.Date < from || r.Date > to || r.Source !== 'main' || !r.Model) continue;
    const s = bySession.get(r.SessionId) || { onTop: true, topList: 0, lowList: 0 };
    s.onTop &&= gearIndex(r.Model, gearIds) === top;
    const at = r.Date, t = rates(gearIds[top], at), l = rates(lower, at);
    s.topList += priceTokens(r, t) || 0; s.lowList += priceTokens(r, l) || 0;
    bySession.set(r.SessionId, s);
  }
  let cost = 0, saved = 0, n = 0;
  const per = new Map();
  for (const st of steps || []) {
    if (st.Date < from || st.Date > to || !readStep(st)) continue;
    const s = bySession.get(st.SessionId);
    if (!s?.onTop || !s.topList) continue;
    const share = Math.max(0, 1 - s.lowList / s.topList);
    cost += st.Cost || 0; saved += (st.Cost || 0) * share; n += st.Steps || 1;
    per.set(st.SessionId, (per.get(st.SessionId) || 0) + (st.Cost || 0));
  }
  if (!cost) return [];
  const lowName = ctx.gearNames?.[top - 1] || 'the gear below', topName = ctx.gearNames?.[top] || 'the top gear';
  const sessions = [...per].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return [{
    kind: 'gear', weekly: round(saved), sessions,
    title: `Reading and searching on ${topName} cost ${dollars(cost)}`,
    lines: [`${plural(n, 'step')} (Read, Grep, git log, cat...) ran on ${topName} in ${plural(sessions.length, 'session')}. On ${lowName} they would have cost about ${dollars(saved)} less.`,
      'Shift mode starts a session on a lower gear and moves up only for the work that needs it.'],
    rule: `Steps that only read or search, in sessions that ran only on ${topName}, times the share ${lowName} would save on those sessions' own tokens.`,
    action: { kind: 'session', id: sessions[0] },
  }];
}

// Helper agents on the top gear (#1834): they run on their session's model unless told otherwise, so on a top-gear
// session every audit, test run or search by an agent is priced at the top. Saving: each agent row's cost times the
// share the gear below would save on its own tokens. None once the desk runs its agents on a lower gear.
export function agentFinding(ctx) {
  const { rows, gearIds, rates, from, to } = ctx;
  if (!gearIds?.length || gearIds.length < 2) return [];
  const top = gearIds.length - 1, lower = gearIds[top - 1];
  if (ctx.agentGear && ctx.gearKeys?.indexOf(ctx.agentGear) < top) return [];
  let cost = 0, saved = 0;
  const per = new Map();
  for (const r of rows) {
    if (r.Date < from || r.Date > to || r.Source !== 'agent' || !r.Model || gearIndex(r.Model, gearIds) !== top) continue;
    const t = priceTokens(r, rates(gearIds[top], r.Date)), l = priceTokens(r, rates(lower, r.Date));
    if (!t || l == null) continue;
    cost += r.Cost || 0; saved += (r.Cost || 0) * Math.max(0, 1 - l / t);
    per.set(r.SessionId, (per.get(r.SessionId) || 0) + (r.Cost || 0));
  }
  if (!cost) return [];
  const lowName = ctx.gearNames?.[top - 1] || 'the gear below', topName = ctx.gearNames?.[top] || 'the top gear';
  const sessions = [...per].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return [{
    kind: 'agents', weekly: round(saved), sessions,
    title: `Helper agents on ${topName} cost ${dollars(cost)}`,
    lines: [`Agents in ${plural(sessions.length, 'session')} ran on ${topName}, their session's model. On ${lowName} they would have cost about ${dollars(saved)} less.`,
      'Audits, test runs and searches by agents rarely need the top gear; the desk can run its helper agents on a lower one.'],
    rule: `Helper agents' rows on ${topName}, times the share ${lowName} would save on their own tokens.`,
    action: { kind: 'agent-gear', gear: ctx.gearKeys?.[top - 1] || '', name: lowName, id: sessions[0] },
  }];
}

// Long sessions whose context kept growing: from a session's third day on, each call re-read a big context that a
// handoff to a fresh session (about handoffTokens) would not have. Saving: the cache reads above that size, at the
// cache-read price.
export function longFinding(ctx, o = SPEND_CHECK) {
  const { rows, rates, from, to } = ctx;
  const days = new Map(); // session -> its days, in order
  for (const r of rows) if (r.Source === 'main' && r.Date <= to) (days.get(r.SessionId) || days.set(r.SessionId, new Set()).get(r.SessionId)).add(r.Date);
  const per = new Map();
  for (const r of rows) {
    if (r.Date < from || r.Date > to || r.Source !== 'main' || !r.Turns) continue;
    const list = [...(days.get(r.SessionId) || [])].sort();
    if (list.length < o.longDays || list.indexOf(r.Date) < o.longDays - 1) continue;
    const ctxTokens = contextOf(r);
    if (ctxTokens < o.bigContext) continue;
    const p = rates(r.Model, r.Date);
    if (!p) continue;
    const s = (r.CacheRead || 0) * (1 - o.handoffTokens / ctxTokens) * p.cacheRead / 1e6;
    const e = per.get(r.SessionId) || { saved: 0, cost: 0, ctx: 0, days: list.length };
    e.saved += s; e.cost += r.Cost || 0; e.ctx = Math.max(e.ctx, ctxTokens);
    per.set(r.SessionId, e);
  }
  if (!per.size) return [];
  const list = [...per].sort((a, b) => b[1].saved - a[1].saved);
  const saved = list.reduce((a, [, e]) => a + e.saved, 0), cost = list.reduce((a, [, e]) => a + e.cost, 0);
  const [firstId, first] = list[0];
  return [{
    kind: 'long', weekly: round(saved), sessions: list.map(([id]) => id),
    title: `${plural(list.length, 'long session')} re-read big contexts: ${dollars(cost)} this week`,
    lines: [`They ran on ${o.longDays} or more days and read over ${Math.round(o.bigContext / 1000)}k tokens a call. The dearest, "${ctx.titles?.[firstId] || firstId}", ran on ${first.days} days at up to ${Math.round(first.ctx / 1000)}k.`,
      'A handoff to a fresh session (a short brief of where things stand) starts the context small again.'],
    rule: `From each session's ${o.longDays === 3 ? 'third' : `day ${o.longDays}`} day on, its cache reads above a ${Math.round(o.handoffTokens / 1000)}k fresh start, at the cache-read price.`,
    action: { kind: 'session', id: firstId },
  }];
}

// Cache expiries: each one re-wrote the whole context at the write price instead of reading it. Only contexts keep-warm
// would think worth keeping (KEEP_WARM.minTokens) count. On the 5-minute cache the action is the 1-hour cache; on 1 hour,
// keep-warm already pings waiting sessions, so the rest are pauses over an hour.
export function cacheFinding(ctx) {
  const { rows, rates, from, to, cacheTtl } = ctx;
  let saved = 0, n = 0;
  const per = new Map();
  for (const r of rows) {
    if (r.Date < from || r.Date > to || !r.CacheExpiry) continue;
    const size = contextOf(r);
    if (size < KEEP_WARM.minTokens) continue;
    const p = rates(r.Model, r.Date);
    if (!p) continue;
    const write = cacheTtl === 3600 ? (p.cacheWrite1h ?? p.cacheWrite5m) : p.cacheWrite5m;
    const s = r.CacheExpiry * size * Math.max(0, write - p.cacheRead) / 1e6;
    saved += s; n += r.CacheExpiry;
    per.set(r.SessionId, (per.get(r.SessionId) || 0) + s);
  }
  if (!n) return [];
  const sessions = [...per].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const five = cacheTtl !== 3600;
  return [{
    kind: 'cache', weekly: round(saved), sessions, docket: !five,
    title: `${n} cache ${n === 1 ? 'expiry' : 'expiries'} cost ${dollars(saved)} more than reading`,
    lines: [five
      ? 'This desk is on the 5-minute prompt cache, so a pause of over 5 minutes re-writes the whole conversation. The 1-hour cache keeps it through most pauses.'
      : 'This desk is on the 1-hour cache, and keep-warm already pings waiting sessions; these came after pauses of over an hour.',
    `Each was a context of ${Math.round(KEEP_WARM.minTokens / 1000)}k tokens or more, re-written at the cache-write price instead of read.`],
    rule: 'Each expiry: the context re-written at the cache-write price, less what reading it would have cost. An upper bound: some pauses outlast any cache.',
    action: five ? { kind: 'cache-1h' } : { kind: 'session', id: sessions[0] },
  }];
}

// Schedules: what each costs a week, from the usage rows of the sessions its runs started over the last `weeks` weeks.
// Running more than once a week, it is listed with the saving of running half as often.
export function scheduleCosts(ctx, o = SPEND_CHECK) {
  const { rows, schedules, to } = ctx;
  const cost = new Map();
  for (const r of rows) cost.set(r.SessionId, (cost.get(r.SessionId) || 0) + (r.Cost || 0));
  const since = daysBefore(to, o.weeks * 7 - 1);
  return (schedules || []).map((s) => {
    const runs = (s.runs || []).filter((r) => r.sessionId && ymd(r.at) >= since && ymd(r.at) <= to);
    const total = runs.reduce((a, r) => a + (cost.get(r.sessionId) || 0), 0);
    return { id: s.id, title: s.title, cron: s.cron, enabled: s.enabled !== false, runs: runs.length, perRun: runs.length ? round(total / runs.length) : 0,
      weekly: round(total / o.weeks), monthly: round(total / o.weeks * 30 / 7), sessions: runs.map((r) => r.sessionId) };
  }).filter((s) => s.runs).sort((a, b) => b.weekly - a.weekly);
}
export function scheduleFindings(ctx, o = SPEND_CHECK) {
  return scheduleCosts(ctx, o).filter((s) => s.enabled && s.weekly >= o.scheduleWeekly && s.runs > o.weeks).map((s) => ({
    kind: 'schedule', weekly: round(s.weekly / 2), sessions: s.sessions,
    title: `"${s.title}" costs ${dollars(s.weekly)} a week`,
    lines: [`${plural(s.runs, 'run')} in the last ${o.weeks} weeks at about ${dollars(s.perRun)} a run (${dollars(s.monthly)} a month). Running it half as often would save about ${dollars(s.weekly / 2)} a week.`],
    rule: `Its runs' cost over the last ${o.weeks} weeks, per week; the saving is half of that.`,
    action: { kind: 'schedule', id: s.id },
  }));
}

// Child sessions that finished in a turn or two (the start-cost card's tally, start-offer.mjs): what starting them cost.
export function shortFinding(ctx) {
  const t = startTally(ctx.rows, { from: ctx.from, to: ctx.to, gearIds: ctx.gearIds || [] });
  if (!t.short || !t.shortCost) return [];
  return [{
    kind: 'short', weekly: t.shortCost, sessions: [], docket: true, tally: t,
    title: `${plural(t.short, 'short child session')} cost ${dollars(t.shortCost)} to start`,
    lines: [`${t.short} of ${plural(t.children, 'child session')} finished in two turns or fewer${t.shortTop ? `; ${t.shortTop} ran only on the top gear` : ''}. Each paid to read its instructions and brief before any work.`,
      ctx.split ? 'With splitting off, sessions do small pieces in place and start a session only when you ask.' : 'Splitting is off on this desk; these were started by asking.'],
    rule: "The start cost (each session's first reply, reading its instructions and brief) of children that ended in two turns or fewer.",
    action: ctx.split ? { kind: 'split-off' } : null,
  }];
}

// What the setup check (setup-size.mjs) found the desk could slim: its monthly figure, per week.
export function setupFinding(ctx) {
  const s = ctx.setup;
  if (!s?.slimMonthly) return [];
  return [{
    kind: 'setup', weekly: round(s.slimMonthly * 7 / 30), sessions: [],
    title: `Every session starts by reading ${Math.round((s.slim || 0) / 1000)}k tokens it rarely uses`,
    lines: ['Skills, commands and MCP tools that sessions on this desk load and seldom or never use. The setup check lists them and can start a session to slim them.'],
    rule: "The setup check's own figure: what the unused part of each session's start costs a month, per week.",
    action: { kind: 'desk' },
  }];
}

// ---------- where it went ----------
// The week's spend, and the kinds of session that keep coming back. A title's kind: lower case, without numbers,
// dates, ticket and pull request numbers and quotes, so "Plan review #41" and "Plan review #57" are one kind.
export const titleKind = (t) => String(t || '').toLowerCase().replace(/#\d+|\b\d[\d.:/-]*\b|["'“”‘’()[\]]/g, ' ').replace(/[^a-z]+/g, ' ').trim().split(' ').slice(0, 5).join(' ');
export function whereItWent(ctx, o = SPEND_CHECK) {
  const { rows, from, to, titles = {} } = ctx;
  const week = rows.filter((r) => r.Date >= from && r.Date <= to);
  const sum = (list) => round(list.reduce((a, r) => a + (r.Cost || 0), 0));
  const by = (key) => {
    const m = new Map();
    for (const r of week) { const k = key(r) || '(none)'; m.set(k, (m.get(k) || 0) + (r.Cost || 0)); }
    return [...m].map(([name, cost]) => ({ name, cost: round(cost) })).sort((a, b) => b.cost - a.cost);
  };
  const days = new Map();
  for (const r of week) days.set(r.Date, (days.get(r.Date) || 0) + (r.Cost || 0));
  // Recurring kinds over the last `weeks` weeks: at least `recurring` sessions, with this week's share.
  const since = daysBefore(to, o.weeks * 7 - 1), kinds = new Map();
  for (const r of rows) {
    if (r.Date < since || r.Date > to) continue;
    const k = titleKind(titles[r.SessionId] || r.Title);
    if (!k) continue;
    const e = kinds.get(k) || { name: k, sessions: new Set(), cost: 0, week: 0, example: titles[r.SessionId] || r.Title };
    e.sessions.add(r.SessionId); e.cost += r.Cost || 0; if (r.Date >= from) e.week += r.Cost || 0;
    kinds.set(k, e);
  }
  const recurring = [...kinds.values()].filter((e) => e.sessions.size >= o.recurring)
    .map((e) => ({ name: e.example, sessions: e.sessions.size, cost: round(e.cost), week: round(e.week), weekly: round(e.cost / o.weeks) }))
    .sort((a, b) => b.cost - a.cost).slice(0, 8);
  const sessions = new Map();
  for (const r of week) sessions.set(r.SessionId, (sessions.get(r.SessionId) || 0) + (r.Cost || 0));
  const top = [...sessions].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, cost]) => ({ id, title: titles[id] || week.find((r) => r.SessionId === id)?.Title || id, cost: round(cost) }));
  return {
    total: sum(week), sessions: sessions.size, byModel: by((r) => r.Model), byGroup: by((r) => r.Group), byCause: by((r) => r.Cause),
    budgetDays: ctx.budget > 0 ? [...days.values()].filter((spent) => budgetStopped({ budget: ctx.budget, spent })).length : null,
    top, recurring,
  };
}

// ---------- the check ----------
// Every finding of one desk, ranked by the saving a week, those under `min` left out.
export function spendCheck(ctx, o = SPEND_CHECK) {
  const all = [...gearFinding(ctx), ...agentFinding(ctx), ...longFinding(ctx, o), ...cacheFinding(ctx), ...scheduleFindings(ctx, o), ...shortFinding(ctx), ...setupFinding(ctx)];
  const findings = all.filter((f) => f.weekly >= o.min).sort((a, b) => b.weekly - a.weekly).slice(0, o.top);
  return { from: ctx.from, to: ctx.to, findings, weekly: round(findings.reduce((a, f) => a + f.weekly, 0)), where: whereItWent(ctx, o), schedules: scheduleCosts(ctx, o) };
}

// The week's report, as markdown. desk: its name; review: the paid review's own cost last month, when it is on.
const ACTION_WORDS = { 'split-off': 'Turn splitting off (the Ways to save card on AI Usage)', 'cache-1h': 'Switch to the 1-hour cache (the Ways to save card on AI Usage)',
  'agent-gear': 'Run helper agents on a lower gear (the Ways to save card on AI Usage, or Desks > the desk > Helper agents)',
  schedule: 'Open the schedule and run it less often', session: 'Open the session', desk: "Open the desk's setup check card" };
export function reportText(desk, check, { titles = {}, made = new Date() } = {}) {
  const w = check.where, out = [];
  out.push(`# Weekly spend check: ${desk}, ${check.from} to ${check.to}`, '');
  out.push(`Spend: **${dollars(w.total)}** across ${plural(w.sessions, 'session')}.${w.budgetDays !== null ? ` The daily budget was reached on ${plural(w.budgetDays, 'day')}.` : ''}`);
  out.push(check.findings.length ? `Ways to save: about **${dollars(check.weekly)} a week** if every one below were acted on.` : 'Nothing found worth over a dollar a week.', '');
  out.push('Made by Docket from its own usage records, with no AI call: it cost nothing to run.', '');
  check.findings.forEach((f, i) => {
    out.push(`## ${i + 1}. ${f.title}: save about ${dollars(f.weekly)} a week`, '');
    for (const l of f.lines) out.push(l, '');
    if (f.sessions.length) out.push(`Sessions: ${f.sessions.slice(0, 5).map((id) => `"${titles[id] || id}" (${id})`).join(', ')}${f.sessions.length > 5 ? `, and ${f.sessions.length - 5} more` : ''}`, '');
    if (f.action) out.push(`What to do: ${ACTION_WORDS[f.action.kind] || f.action.kind}.`, '');
    out.push(`*How it is priced:* ${f.rule}`, '');
  });
  out.push('## Where it went', '');
  const table = (head, list) => { if (!list.length) return; out.push(`| ${head} | Spend |`, '|---|---:|', ...list.slice(0, 8).map((x) => `| ${String(x.name).replace(/\|/g, '/')} | ${dollars(x.cost)} |`), ''); };
  table('Model', w.byModel); table('Group', w.byGroup); table('Cause', w.byCause);
  if (w.top.length) out.push('**Dearest sessions**', '', ...w.top.map((s) => `- ${dollars(s.cost)}: ${s.title} (${s.id})`), '');
  if (w.recurring.length) out.push('**Kinds of session that keep coming back** (last 4 weeks)', '', ...w.recurring.map((k) => `- "${k.name}": ${plural(k.sessions, 'session')}, ${dollars(k.cost)} (${dollars(k.week)} this week)`), '');
  if (check.schedules.length) out.push('**Schedules** (last 4 weeks)', '', '| Schedule | Runs | A run | A month |', '|---|---:|---:|---:|',
    ...check.schedules.map((s) => `| ${s.title.replace(/\|/g, '/')}${s.enabled ? '' : ' (paused)'} | ${s.runs} | ${dollars(s.perRun)} | ${dollars(s.monthly)} |`), '');
  out.push(`*Written ${made.toLocaleString()}.*`, '');
  return out.join('\n');
}

// ---------- the weekly spend review: the opt-in paid layer ----------
// A desk can turn on "Weekly spend review (uses AI)" next to its daily budget. That makes an ordinary schedule
// (REVIEW.cron, Monday morning) whose run reads this check's report, opens at most maxSessions flagged sessions, adds
// its judgments to the report and says what the review itself cost last month. It starts on a lower gear (REVIEW.gear),
// and the app stops it at the per-run cap (capStep).
export const REVIEW = { cron: '0 8 * * 1', cap: 2, maxSessions: 5, gear: 'sonnet', runs: 4, title: 'Weekly spend review' };
// One schedule per desk; schedule ids are lower-case letters, numbers and dashes.
export const reviewScheduleId = (deskId) => `spend-review-${String(deskId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
export const isReviewSchedule = (id) => /^spend-review-/.test(String(id || ''));

// What a run costs, shown before it is turned on: the average of its last `runs` runs once there are some, else a
// typical run at the start gear's prices (about 12 calls at 45k context, 120k written to the cache, 2k out a call).
// Per month: 52 runs a year over 12 months.
export const TYPICAL_RUN = { cacheRead: 540000, cacheWrite: 120000, input: 6000, output: 24000 };
export function reviewEstimate({ runs = [], rates = null, o = REVIEW } = {}) {
  const last = runs.filter((c) => c > 0).slice(0, o.runs);
  const t = TYPICAL_RUN;
  const perRun = last.length ? last.reduce((a, c) => a + c, 0) / last.length
    : rates ? (t.cacheRead * rates.cacheRead + t.cacheWrite * rates.cacheWrite5m + t.input * rates.input + t.output * rates.output) / 1e6 : 1;
  return { perRun: round(perRun), monthly: round(perRun * 52 / 12), basis: last.length ? 'runs' : 'prices', runs: last.length };
}
export const estimateWords = (e) => `About ${dollars(e.perRun)} a run, about ${dollars(e.monthly)} a month${e.basis === 'runs' ? `, from its last ${plural(e.runs, 'run')}` : " on this desk's prices"}.`;

// The per-run cap. cost: the run's spend so far; capped: Docket already told it to write up. 'wrap' (stop the turn
// and ask for the write-up), 'stop' (past the cap by half again: stop it for good), or null.
export function capStep({ cost, cap = REVIEW.cap, capped = false }) {
  if (!(cap > 0)) return null;
  if (!capped) return cost >= cap ? 'wrap' : null;
  return cost >= cap * 1.5 ? 'stop' : null;
}
export const capMessage = (cap, cost, explain = false) => explain
  ? `(From Docket: explaining this spend has cost ${dollars(cost)}, over its ${dollars(cap)} limit. Stop reading more. In one short turn, give the causes you have found so far, each with what it cost and the change to make, and end the turn.)`
  : `(From Docket: this weekly spend review has cost ${dollars(cost)}, over its ${dollars(cap)} limit per run. Stop reading more. In one short turn, add what you have found to the report file, present it, and end the turn.)`;

// ---------- Explain my spend (#1833): the review on demand, for the dates on the Usage page ----------
// The Usage page saves its diagnostics file (usage-diagnostics.mjs) for the desk and dates shown, and Docket starts one
// session on the review's lower gear, capped like a review run, that reads it and says why the spend was what it was.
export const EXPLAIN = { title: 'Explain my spend', maxSessions: 3 };
export const EXPLAIN_PROMPT = `Explain why this desk spent what it did in the dates below, and what to change. Docket has saved its Usage page's figures for those dates in the diagnostics file named below; its readme section says what every field means. Keep your own spend low: read only, no helper agents, no web searches, no starting sessions, no changes to settings, schedules or code.

1. Read the diagnostics file with one short script (it can be large; never read it whole into this chat). From totals, overhead, topSessions, wakeKinds and steps, find where the money went: by source (sessions, helper agents, compaction), by what started each turn (the person's own messages, or Docket driving sessions: briefs, reports, notices), by model, cache expiries, and the costliest sessions with their turns, cost per turn and typical context (AvgTokensPerTurn in the rows).
2. Check the shape of at most ${EXPLAIN.maxSessions} of the costliest sessions, dearest first, and only where the numbers leave the cause unclear: with read_group_session (whole_desk true) for what each was doing, and, for how big its context grew, a short script over its conversation log (the .jsonl named by its id under this desk's Claude home, projects folder): per assistant message (each message.id once), input + cache_creation + cache_read tokens, the peak, the model id, and the long gaps before cache re-writes.
3. Look for these habits: returning to an old session whose cache had long expired; one session carried through many jobs until every reply re-reads 150K tokens or more, never compacted; helper agents on the top model doing reading or running tests; everything on the top model (Shift mode off); many small child sessions each paying its start; a schedule that runs often and finds little; big pasted text, screenshots or tool output.

Then answer in a short reply: the top 3 to 5 causes in plain words, each with about what it cost in these dates and one specific change (a habit, or a Docket setting with where it is), dearest first. Say plainly what share of the spend was the person's own work and what was Docket running the sessions.`;
export function explainContext({ desk, from, to, file, home = '', total = 0, cap = REVIEW.cap }) {
  return [`(From Docket: the facts for explaining ${desk}'s spend.`,
    `- Dates: ${from === to ? from : `${from} to ${to}`}; ${dollars(total)} spent.`,
    `- The diagnostics file: ${file}`,
    home ? `- This desk's Claude home, whose projects folder holds the sessions' logs: ${home}` : '',
    `- Docket stops this session at ${dollars(cap)} of its own spend.)`].filter(Boolean).join('\n');
}

// The instructions saved in the schedule. Written in the spirit of a weekly AI cost check that worked well on one desk;
// general for any desk. The facts of each run (its report file, the flagged sessions, its own cost) come with the run
// (reviewContext), so the instructions stay the same week to week and can be edited in Schedules.
export const REVIEW_PROMPT = `You are this desk's weekly spend review. Docket has already worked out last week's numbers with no AI call: they are in the weekly spend check report named below. Your job is the judgment the numbers cannot make, at low cost.

Rules for this run:
- Do not re-add up usage rows or open CSV files: the report's figures are the facts. Read the report first.
- Read at most ${REVIEW.maxSessions} of the flagged sessions named below, with read_group_session (whole_desk true), and only those whose finding needs a judgment. Read the dearest first. Stop early when the picture is clear.
- Keep your own spend low: no helper agents, no web searches, no starting sessions, no changes to settings, schedules or code.

For each finding you check, judge:
- Top gear on reading and searching: was the session's work mechanical (Sonnet or Haiku would have done it), or did it need the top gear's judgment?
- Long sessions: was there a natural handoff point, and about when?
- Schedules: does the run find anything most weeks, and is there a cheaper trigger or a lower frequency that would do?
- Short child sessions: was the split right, or would the work have fitted in the parent?
- Anything else in the report that looks like a loop, a retry or a session left working with no progress.

Then write it up:
1. Add a section "## Review" to the end of the report file, with one line per finding you checked: the finding, your verdict ("checked: mechanical work, Sonnet would have done it"; "checked: the top gear was needed"), and the one change that would save the most, with its dollars a week from the report.
2. If a finding points at something Docket itself could do for less, say so in one line marked "Docket:".
3. The first line of the section states what this review cost last month (given below), so its value can be weighed.
4. Present the report file, and end with a short reply: the top three changes and their dollars a week.`;

// The facts of one run, sent after the instructions.
export function reviewContext({ desk, report, check, lastMonth = 0, runsLastMonth = 0, cap = REVIEW.cap, titles = {}, o = REVIEW }) {
  const flagged = [];
  for (const f of check?.findings || []) for (const id of f.sessions || []) if (!flagged.includes(id)) flagged.push(id);
  return [`(From Docket: the facts for this run of the weekly spend review on ${desk}.`,
    report ? `- The report: ${report}` : '- There is no report for last week: the desk had no spend. Say so in one line and end the turn.',
    check ? `- Last week, ${check.from} to ${check.to}: ${dollars(check.where.total)} spent; ${plural(check.findings.length, 'finding')}, about ${dollars(check.weekly)} a week in all.` : '',
    flagged.length ? `- Flagged sessions, dearest finding first (read at most ${o.maxSessions}): ${flagged.slice(0, 12).map((id) => `${id} ("${titles[id] || id}")`).join('; ')}` : '- No sessions were flagged.',
    `- This review cost ${dollars(lastMonth)} over the last 30 days (${plural(runsLastMonth, 'run')}). Its limit is ${dollars(cap)} a run: Docket stops it there.)`].filter(Boolean).join('\n');
}
