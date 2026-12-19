// The slowdown notice (#1392): when turns on this computer run clearly slower than its own usual, say so and name what
// took the extra time: hooks set by the company (managed settings), the person's own hooks, the steps' commands, the
// model, or Docket itself. The rules are here, apart from the server, so they can be tested; server.mjs keeps the turn
// lines (turn-times.mjs) and shows what slowStep decides in the queue banner's place.
import { leftOut } from './turn-times.mjs';

// ---------- whose hooks held a turn up ----------
// Claude Code says when each hook starts and ends (hook_started, hook_response) but not which settings file it came
// from. It starts the hooks that fit an event in one fixed order, async ones included: user settings, project, local,
// flag, the managed policy, then plugins (checked against claude 2.x: one hook_started per hook, in that order). So
// the k-th start of a batch is the k-th fitting hook in that order.
// settings: [{ file, source: 'company' | 'yours' | 'docket', json }] in that order. A managed file that sets
// allowManagedHooksOnly leaves only the company's hooks. limitS: the hook's time limit (#1401).
export const DEFAULT_TIMEOUT_S = 60; // Claude Code's limit for a command hook that sets none
export function hookPlan(settings) {
  const only = settings.some((x) => x.source === 'company' && x.json?.allowManagedHooksOnly === true);
  const plan = new Map(); // event -> [{ source, file, matcher, sync }]
  for (const { file, source, json } of settings) {
    if (only && source !== 'company') continue;
    for (const [event, groups] of Object.entries(json?.hooks || {})) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
          if (!plan.has(event)) plan.set(event, []);
          plan.get(event).push({ source, file, matcher: String(g.matcher || ''), sync: h?.async !== true, limitS: Number(h?.timeout) > 0 ? Number(h.timeout) : DEFAULT_TIMEOUT_S });
        }
      }
    }
  }
  return plan;
}

// Whether a hook group's matcher fits the event's match query (the tool's name for tool events): empty and * fit
// everything, a word list (Bash|Edit) fits its words, anything else is a regular expression for the whole name.
export function matcherFits(matcher, query) {
  if (!matcher || matcher === '*' || !query) return true;
  if (/^[\w|-]+$/.test(matcher)) return matcher.split('|').includes(query);
  try { return new RegExp(`^(?:${matcher})$`).test(query); } catch { return false; }
}

const BATCH_MS = 1000; // starts of the same event and query this close together are one batch

// A session's hook runs, told apart: start(event, name, at) for each hook_started gives
// { event, source, file, match, limitS } for a hook that holds the turn up, or null for an async one. name is Claude's
// hook_name ("PreToolUse:Bash"). A start past the hooks Docket knows of (a plugin it did not read) is 'yours'.
export function hookRuns(plan) {
  let batch = null;
  return (event, name, at = Date.now()) => {
    const query = String(name || '').startsWith(event + ':') ? String(name).slice(event.length + 1) : '';
    const fit = (plan.get(event) || []).filter((h) => matcherFits(h.matcher, query));
    if (!batch || batch.event !== event || batch.query !== query || at - batch.at > BATCH_MS || batch.n >= Math.max(1, fit.length)) batch = { event, query, at, n: 0 };
    const h = fit[batch.n++];
    if (h && !h.sync) return null;
    return { event, source: h ? h.source : 'yours', file: h ? h.file : '', match: h ? h.matcher || '*' : query || '*', limitS: h ? h.limitS : null };
  };
}

// ---------- one turn's hook time, by source ----------
// How much of [start, end) spans cover, overlaps once. spans: [[from, to], ...].
function covered(spans, start, end) {
  const s = spans.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, upTo = -Infinity;
  for (const [a, b] of s) { if (b <= upTo) continue; total += b - Math.max(a, upTo); upTo = b; }
  return total;
}
export const SOURCES = ['company', 'yours', 'docket'];

// runs: [{ start, end, event, source, file, match, limitS }] (end 0 while one runs: it ends at end). Hooks of two
// sources running at once split the time they share evenly, so the three totals add up to the turn's hook time.
// Returns { hookCompanyMs, hookOwnMs, hookDocketMs, hookRuns, hookDeadline, hookLimitS, hooks: [{ event, source, file,
// match, runs, ms, maxMs }] }. hookDeadline: the runs that lasted their hook's time limit, less half a second, so
// Claude Code stopped them (#1401); hookLimitS: the longest of those limits.
const DEADLINE_SLACK_MS = 500;
export function hookTotals(runs, start, end) {
  const spans = runs.map((r) => ({ ...r, a: Math.max(r.start, start), b: Math.min(r.end || end, end) })).filter((r) => r.b > r.a);
  const by = Object.fromEntries(SOURCES.map((k) => [k, 0]));
  const cuts = [...new Set(spans.flatMap((r) => [r.a, r.b]))].sort((x, y) => x - y);
  for (let i = 1; i < cuts.length; i++) { // each stretch between two cuts goes evenly to the sources running in it
    const [a, b] = [cuts[i - 1], cuts[i]];
    const on = [...new Set(spans.filter((r) => r.a <= a && r.b >= b).map((r) => r.source))];
    for (const k of on) by[k] = (by[k] || 0) + (b - a) / on.length;
  }
  const rows = new Map();
  for (const r of spans) {
    const key = `${r.event}\n${r.source}\n${r.file}\n${r.match}`;
    const row = rows.get(key) || rows.set(key, { event: r.event, source: r.source, file: r.file, match: r.match, runs: 0, spans: [], maxMs: 0 }).get(key);
    row.runs++; row.spans.push([r.a, r.b]); row.maxMs = Math.max(row.maxMs, r.b - r.a);
  }
  const hooks = [...rows.values()].map(({ spans: s, ...row }) => ({ ...row, ms: Math.round(covered(s, start, end)), maxMs: Math.round(row.maxMs) }))
    .sort((x, y) => y.ms - x.ms);
  const hit = spans.filter((r) => r.end && r.limitS && r.end - r.start >= r.limitS * 1000 - DEADLINE_SLACK_MS);
  return { hookCompanyMs: Math.round(by.company), hookOwnMs: Math.round(by.yours), hookDocketMs: Math.round(by.docket),
    hookRuns: spans.length, hookDeadline: hit.length, hookLimitS: hit.length ? Math.max(...hit.map((r) => r.limitS)) : null, hooks };
}

// ---------- the detector ----------
export const SLOW = {
  ratio: 1.5, addMs: 15_000, // slow: the recent median at least 1.5× the usual and at least 15 s more
  windowMs: 60 * 60_000, minTurns: 6, // the recent turns: those that ended in the last 60 minutes, at least 6 (#1401)
  baseDays: 7, baseHours: 2, baseTurns: 100, // the usual: the last 7 days at the same hours (±2 h), at least 100 turns; all hours when those are too few
  deadlineRuns: 10, deadlineShare: 0.06, deadlineTimes: 2, // company hooks slower on their own: 10+ runs hit their time limit, 6% of runs and 2× the usual share
  holdMs: 10 * 60_000, normalMs: 10 * 60_000, quietMs: 2 * 3600_000, // shown after 10 slow minutes, ends after 10 normal ones; Not now: 2 h
  lagMs: 1000, lagTimes: 3, pageMs: 6000, // Docket counts as part of it: its server lag p99 (or the page held per minute) that high and 3× usual
};
export const PARTS = ['company', 'yours', 'steps', 'model', 'docket'];
export const PART_NAMES = { company: 'Company hooks', yours: 'Your hooks', steps: 'Steps', model: 'Claude (model)', docket: 'Docket' };

// A turn line counts unless it failed, mostly waited on a person (a permission prompt, a question) or spanned sleep
// (turn-times.mjs leftOut, which also catches older lines that don't say so).
export const counts = (l) => !l.error && l.ms > 0 && !leftOut(l);
// The turn's time by part. Docket's part is the time its own hooks took. A line from before hook sources were kept has
// its hook time in hooks only.
export function partsOf(l) {
  const known = l.hookCompanyMs != null;
  return {
    company: known ? l.hookCompanyMs : null, yours: known ? l.hookOwnMs || 0 : null, docket: known ? l.hookDocketMs || 0 : null,
    hooks: l.hookMs || 0, steps: l.toolMs || 0, model: l.modelMs || 0,
  };
}
export const median = (xs) => {
  const s = xs.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);

// The figures for a set of turn lines: each part's median per turn (parts), and its median per unit of work (each):
// the model's ms per output token, a step's own time, and each source's hook time per hook call (one per step, plus
// the prompt's and the stop's). Also output tokens per second of model time, retries, and the computer's and Docket's
// own figures (medians of each line's). shares: how hook time splits by source, for lines from before sources were kept
// (another set's shares, such as the recent turns').
export function statsOf(lines, { shares = null } = {}) {
  const ps = lines.map(partsOf), known = lines.filter((l) => l.hookCompanyMs != null);
  const timed = lines.filter((l) => l.outTok > 0 && l.modelMs > 0);
  const modelSecs = sum(timed.map((l) => l.modelMs)) / 1000;
  const calls = (l) => (l.tools || 0) + 2;
  const parts = { steps: median(ps.map((p) => p.steps)), model: median(ps.map((p) => p.model)), hooks: median(ps.map((p) => p.hooks)) };
  const each = {
    model: median(timed.map((l) => l.modelMs / l.outTok)), steps: median(lines.filter((l) => l.tools > 0).map((l) => (l.toolMs || 0) / l.tools)),
    hooks: median(lines.map((l) => (l.hookMs || 0) / calls(l))),
  };
  // Hook time by source: the medians of the lines that say. While most lines are from before sources were kept, their
  // median hook time is shared out as 10 or more of their own lines split it, else as `shares` says, else all in yours.
  const keyOf = { company: 'hookCompanyMs', yours: 'hookOwnMs', docket: 'hookDocketMs' };
  const hookSum = sum(known.map((l) => l.hookMs));
  const own = hookSum ? Object.fromEntries(SOURCES.map((k) => [k, sum(known.map((l) => l[keyOf[k]])) / hookSum])) : null;
  const byKnown = known.length > 0 && known.length * 2 >= lines.length;
  const cut = known.length >= 10 && own ? own : shares || own || { company: 0, yours: 1, docket: 0 };
  for (const [k, f] of Object.entries(keyOf)) {
    parts[k] = byKnown ? median(known.map((l) => l[f] || 0)) : parts.hooks * (cut[k] || 0);
    each[k] = byKnown ? median(known.map((l) => (l[f] || 0) / calls(l))) : each.hooks * (cut[k] || 0);
  }
  return {
    turns: lines.length, ms: median(lines.map((l) => l.ms)), parts, each, split: known.length, shares: own, estimated: !byKnown && lines.length > 0,
    tools: median(lines.map((l) => l.tools || 0)), outTok: median(timed.map((l) => l.outTok)),
    tokPerSec: modelSecs ? sum(timed.map((l) => l.outTok)) / modelSecs : null, retries: sum(lines.map((l) => l.retries)),
    hookRuns: sum(lines.map((l) => l.hookRuns)), hookDeadline: sum(lines.map((l) => l.hookDeadline)), hookLimitS: Math.max(0, ...lines.map((l) => (l.hookDeadline ? l.hookLimitS || 0 : 0))) || null,
    cpu: median(lines.map((l) => l.cpu)), freeMb: median(lines.map((l) => l.freeMb)), working: median(lines.map((l) => l.working)),
    loopP99: median(lines.map((l) => l.loopP99)), pageMs: median(lines.map((l) => l.pageMs)),
    from: lines.length ? Math.min(...lines.map((l) => Date.parse(l.at))) : null, to: lines.length ? Math.max(...lines.map((l) => Date.parse(l.at))) : null,
  };
}

const hourGap = (a, b) => { const d = Math.abs(new Date(a).getHours() - new Date(b).getHours()); return Math.min(d, 24 - d); };
// The recent turns and this computer's usual for now: { recent, base, scope } (lines that count only). scope 'hours':
// the 7 days at the same hours; 'all': every hour of them, when the same hours have under 100 turns and all have 100.
export function windows(lines, now = Date.now()) {
  const ok = lines.filter(counts);
  const recent = ok.filter((l) => { const at = Date.parse(l.at); return at > now - SLOW.windowMs && at <= now; });
  const week = ok.filter((l) => { const at = Date.parse(l.at); return at > now - SLOW.baseDays * 86_400_000 && at <= now - SLOW.windowMs; });
  const hours = week.filter((l) => hourGap(Date.parse(l.at), now) <= SLOW.baseHours);
  const all = hours.length < SLOW.baseTurns && week.length >= SLOW.baseTurns;
  return { recent, base: all ? week : hours, scope: all ? 'all' : 'hours' };
}

// Hook runs stopped by their time limit (#1401): a direct sign the company's hook program is backed up, whatever the
// turn times say. now and usual: statsOf's. { now, runs, share, usualShare, limitS, slow }.
export function deadlineOf(now, usual) {
  const share = now.hookRuns ? now.hookDeadline / now.hookRuns : null, usualShare = usual.hookRuns ? usual.hookDeadline / usual.hookRuns : null;
  const slow = now.hookDeadline >= SLOW.deadlineRuns && share >= SLOW.deadlineShare && usualShare != null && share >= SLOW.deadlineTimes * usualShare;
  return { now: now.hookDeadline, runs: now.hookRuns, share, usualShare, limitS: now.hookLimitS, slow };
}

// Docket's own lag counts as part of a slowdown when its server's lag (or the page's) is high and well over usual.
export function docketLag(now, usual) {
  const app = now.loopP99 != null && now.loopP99 >= SLOW.lagMs && now.loopP99 >= SLOW.lagTimes * (usual.loopP99 || 0);
  const page = now.pageMs != null && now.pageMs >= SLOW.pageMs && now.pageMs >= SLOW.lagTimes * (usual.pageMs || 0);
  return app || page;
}

// What took the extra time. A turn that does more work takes longer without anything being slow, so each part's added
// time is its growth per unit of work times the work the recent turns did: the model's ms per output token, a step's
// own time, the hooks' time per call. The part that added most is named, or the top two when none accounts for half
// of it. Docket is named too whenever its own lag counts.
export function causeOf(now, usual) {
  const work = { model: now.outTok || 0, steps: now.tools || 0, company: (now.tools || 0) + 2, yours: (now.tools || 0) + 2, docket: (now.tools || 0) + 2 };
  const add = Object.fromEntries(PARTS.map((k) => [k, Math.max(0, ((now.each[k] || 0) - (usual.each[k] || 0)) * work[k])]));
  const total = sum(Object.values(add));
  const ranked = PARTS.filter((k) => add[k] > 0).sort((a, b) => add[b] - add[a]);
  let names = !ranked.length ? [] : add[ranked[0]] >= total / 2 ? [ranked[0]] : ranked.slice(0, 2);
  const lag = docketLag(now, usual);
  if (lag && !names.includes('docket')) names = [...names, 'docket'];
  return { names, add, total, share: Object.fromEntries(PARTS.map((k) => [k, total ? add[k] / total : 0])), lag };
}

// Whether turns are slow now: { now, usual, cause, deadline, scope, longer } or null (not slow, or too few turns to
// say). longer: the recent median turn is at least 1.5× the usual and 15 s more, and so is the time the same work took
// (the usual median plus the added time causeOf finds), so turns that only did more work than usual don't count. Slow
// too, on their own, are company hooks that hit their time limit far more often than usual (deadlineOf): they are then
// the cause named.
export function slowNow(lines, now = Date.now()) {
  const { recent, base, scope } = windows(lines, now);
  if (recent.length < SLOW.minTurns || base.length < SLOW.baseTurns) return null;
  const a = statsOf(recent), b = statsOf(base, { shares: a.shares }), cause = causeOf(a, b), deadline = deadlineOf(a, b);
  const n = a.ms, u = b.ms;
  const longer = n >= u * SLOW.ratio && n - u >= SLOW.addMs && cause.total >= u * (SLOW.ratio - 1) && cause.total >= SLOW.addMs;
  if (!longer && !deadline.slow) return null;
  if (!longer) cause.names = ['company', ...(cause.lag ? ['docket'] : [])];
  return { now: a, usual: b, cause, deadline, scope, longer };
}

// One step of the detector, each perf sample (30 s). st: what it kept, { since, on, normalSince, report }. Slow for
// holdMs in a row turns it on; it stays on, with its last report, until normalMs of normal. quietUntil: Not now's end.
// Returns the next st; show is whether the banner shows now.
export function slowStep(st = {}, { lines, now = Date.now(), quietUntil = 0 }) {
  const r = slowNow(lines, now);
  let next;
  if (r) {
    const since = st.since ?? now, on = !!st.on || now - since >= SLOW.holdMs;
    next = { since, on, normalSince: null, report: on ? r : null };
  } else if (!st.on) next = { since: null, on: false, normalSince: null, report: null };
  else {
    const normalSince = st.normalSince ?? now;
    next = now - normalSince >= SLOW.normalMs ? { since: null, on: false, normalSince: null, report: null } : { ...st, since: null, normalSince };
  }
  return { ...next, show: next.on && now >= quietUntil };
}

// ---------- the words ----------
// "0.3 s", "8.4 s", "42 s", "1 min 12 s", "1 h 4 min".
export function secs(ms) {
  if (ms == null) return '–';
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  const r = Math.round(s);
  if (r < 60) return `${r} s`;
  if (r < 3600) return `${Math.floor(r / 60)} min${r % 60 ? ` ${r % 60} s` : ''}`;
  return `${Math.floor(r / 3600)} h${Math.floor((r % 3600) / 60) ? ` ${Math.floor((r % 3600) / 60)} min` : ''}`;
}
const times = (a, b) => `${a / b >= 10 ? Math.round(a / b) : (a / b).toFixed(1)}×`;
const share = (x) => (x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);

// One part's sentence for the banner.
function partText(k, now, usual, { lead }) {
  const n = secs(now.parts[k]), u = secs(usual.parts[k]);
  if (k === 'company') return `${lead} <b>hooks set by your company</b>: they held turns up ${n} each, usual ${u}`;
  if (k === 'yours' && !now.split) return `${lead} <b>hooks</b> (whose, Docket can tell only for turns from now on): ${n} a turn, usual ${u}`;
  if (k === 'yours') return `${lead} <b>your own hooks</b> (your settings and plugins): ${n} a turn, usual ${u}`;
  if (k === 'steps') return `${lead} <b>the steps' own commands</b>: ${secs(now.each.steps)} a step, usual ${secs(usual.each.steps)}`;
  if (k === 'model') {
    const tok = now.tokPerSec != null && usual.tokPerSec != null ? `: ${Math.round(now.tokPerSec)} tokens/s, usual ${Math.round(usual.tokPerSec)}` : `: ${n} a turn, usual ${u}`;
    return `${lead} <b>Claude's servers answering slowly</b>${tok}${now.retries ? `, and ${now.retries} request${now.retries === 1 ? '' : 's'} retried` : ''}`;
  }
  return `${lead} <b>Docket itself</b>: its hooks ${n} a turn, usual ${u}`;
}

// "54 hook runs hit the 10 s limit".
export const deadlineText = (d) => (d?.now ? `${d.now} hook run${d.now === 1 ? '' : 's'} hit the ${d.limitS || DEFAULT_TIMEOUT_S} s limit` : '');
const usualWhen = (scope) => (scope === 'all' ? 'usual' : 'usual at this hour');
// "With 13 sessions working; usual at this hour is 2." (#1401: hooks took 6% of turn time with 1 working, 69% with 8+).
export function workingText(now, usual, scope) {
  if (now.working == null) return '';
  const n = Math.round(now.working);
  return `With ${n} session${n === 1 ? '' : 's'} working; ${usualWhen(scope)} is ${Math.round(usual.working ?? 0)}.`;
}

// The banner: { kind: 'warn' | 'bad', html }. Its only markup is <b>; every figure is Docket's own. longer false: only
// the hook runs that hit their time limit made it slow (slowNow).
export function bannerText({ now, usual, cause, deadline, scope, longer = true }) {
  const parts = [longer ? `Turns are taking <b>${times(now.ms, usual.ms)} as long as usual</b> on this computer (median ${secs(now.ms)}, usual ${secs(usual.ms)}).`
    : `<b>Hooks set by your company are backed up</b> on this computer: ${deadlineText(deadline)} in the last hour (${share(deadline.share)} of runs, usual ${share(deadline.usualShare || 0)}). Median turn ${secs(now.ms)}, usual ${secs(usual.ms)}.`];
  const named = !longer ? [] : cause.names.filter((k) => k !== 'docket' || !cause.lag);
  if (named.length === 1) parts.push(partText(named[0], now, usual, { lead: named[0] === 'model' || named[0] === 'steps' ? 'The extra time is' : 'Most of the extra time is' }) + '.');
  else if (named.length === 2) parts.push(`The extra time is mostly in two places: ${partText(named[0], now, usual, { lead: '' }).trim()}; and ${partText(named[1], now, usual, { lead: '' }).trim()}.`);
  if (cause.names.includes('model') && named.length === 1) parts.push('Nothing on this computer is behind it.');
  if (cause.names.includes('steps') && now.cpu >= 85) parts.push(`CPU ${now.cpu}%: something else on this computer is busy.`);
  if (longer && deadline?.slow) parts.push(`${deadlineText(deadline)} in the last hour.`);
  if (cause.lag) parts.push(`<b>Docket itself</b> is part of it: its server lagged ${Math.round(now.loopP99)} ms at times (usual ${Math.round(usual.loopP99 || 0)} ms)${now.pageMs >= SLOW.pageMs ? `, and the page was held ${secs(now.pageMs)} a minute` : ''}.`);
  else parts.push(`Docket's own share: ${share(now.ms ? (now.parts.docket || 0) / now.ms : 0)}${now.loopP99 >= 200 ? ` (its server lagged ${Math.round(now.loopP99)} ms at times, usual ${Math.round(usual.loopP99 || 0)} ms)` : ''}.`);
  const working = workingText(now, usual, scope);
  if (working) parts.push(working);
  return { kind: cause.lag ? 'bad' : 'warn', html: parts.join(' ') };
}

// The hooks of a set of lines, slowest first: [{ event, source, file, match, runs, ms, maxMs, eachMs }].
export function hookRows(lines) {
  const m = new Map();
  for (const l of lines) {
    for (const h of l.hooks || []) {
      const key = `${h.event}\n${h.source}\n${h.file}\n${h.match}`;
      const r = m.get(key) || m.set(key, { event: h.event, source: h.source, file: h.file, match: h.match, runs: 0, ms: 0, maxMs: 0 }).get(key);
      r.runs += h.runs || 0; r.ms += h.ms || 0; r.maxMs = Math.max(r.maxMs, h.maxMs || 0);
    }
  }
  return [...m.values()].map((r) => ({ ...r, eachMs: r.runs ? r.ms / r.runs : 0 })).sort((a, b) => b.ms - a.ms);
}

// A settings file's short name: managed-settings.d/audit.json, ~/.claude/settings.json, Docket's plugin.
export function fileLabel(file, home = '') {
  if (!file) return 'a plugin';
  const f = String(file).replace(/\\/g, '/');
  const m = f.match(/(managed-settings(?:\.d\/[^/]+)?\.json|managed-settings\.d\/[^/]+)$/i);
  if (m) return m[1];
  if (/\/plugin\/hooks\/hooks\.json$/i.test(f)) return "Docket's plugin";
  const h = String(home).replace(/\\/g, '/').replace(/\/$/, '');
  if (h && f.toLowerCase().startsWith(h.toLowerCase() + '/')) return '~/.claude/' + f.slice(h.length + 1);
  return f.split('/').slice(-2).join('/');
}

// The whole comparison for the panel (☰ › Performance › Where the time went, or the banner), slow or not:
// { now, usual, cause, deadline, scope, hooks, enough } where enough says whether the banner could show.
export function report(lines, now = Date.now()) {
  const { recent, base, scope } = windows(lines, now);
  const a = statsOf(recent), b = statsOf(base, { shares: a.shares });
  return { now: a, usual: b, cause: recent.length && base.length ? causeOf(a, b) : null, deadline: deadlineOf(a, b), scope, hooks: hookRows(recent),
    enough: recent.length >= SLOW.minTurns && base.length >= SLOW.baseTurns };
}

const pad = (s, n) => String(s).padEnd(n);
const clock = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// "Copy for IT": plain text to paste in a ticket. r: report(); computer: its name; version: Docket's.
export function itText(r, { computer = 'this computer', version = '', home = '' } = {}) {
  const { now, usual, cause, deadline, scope } = r;
  if (!now.turns) return 'No turns in the last hour to compare.\n';
  const head = `Claude Code slowdown on ${computer}, ${clock(now.from)}–${clock(now.to).slice(11)} (${now.turns} turn${now.turns === 1 ? '' : 's'})`;
  const rows = [
    ['Company hooks (managed settings)', 'company'], ['User hooks', 'yours'], ['Commands run', 'steps'], ['Claude model', 'model'], ['Docket', 'docket'],
  ].map(([label, k]) => {
    const d = (now.parts[k] || 0) - (usual.parts[k] || 0);
    const tok = k === 'model' && now.tokPerSec != null && usual.tokPerSec != null ? `   (${Math.round(now.tokPerSec)} vs ${Math.round(usual.tokPerSec)} tokens/s)` : '';
    return `  ${pad(label, 34)}${pad(secs(now.parts[k]), 12)}/  ${pad(secs(usual.parts[k]), 12)}${Math.abs(d) >= 1000 ? `${d > 0 ? '+' : '−'}${secs(Math.abs(d))}` : ''}${tok}`.trimEnd();
  });
  const hooks = r.hooks.slice(0, 6);
  const sources = [...new Set(hooks.map((h) => h.source))];
  const hookHead = sources.length === 1 && sources[0] === 'company' ? `Slowest hooks (all from managed settings):` : 'Slowest hooks:';
  const hookLines = hooks.map((h) => `  ${pad(`${h.event} (${h.match})`, 30)}${h.source === 'company' ? '' : `[${h.source === 'docket' ? 'Docket' : 'user'}] `}${fileLabel(h.file, home)}: ${h.runs} run${h.runs === 1 ? '' : 's'}, ${secs(h.eachMs)} each, slowest ${secs(h.maxMs)}, total ${secs(h.ms)}`);
  const top = cause?.names?.[0];
  const verdict = !cause?.total ? (deadline?.slow ? 'Hooks set by policy hit their time limit far more often than usual.' : 'Turns are not slower than usual on this computer.')
    : top === 'company' ? `Hooks set by policy accounted for ${share(cause.share.company)} of the added time.`
      : `${PART_NAMES[top]} accounted for ${share(cause.share[top])} of the added time.`;
  return [
    head, '',
    `Median turn: ${secs(now.ms)} (this computer's usual: ${secs(usual.ms)}, ${SLOW.baseDays} days at ${scope === 'all' ? 'all hours, as these hours had too few turns' : 'the same hours'}, ${usual.turns} turns)`,
    ...(now.working != null ? [`Sessions working: ${Math.round(now.working)} (${usualWhen(scope)} ${Math.round(usual.working ?? 0)})`] : []), '',
    'Where the time per turn went (now / usual):', ...rows, '',
    ...(deadline?.now ? [`${deadlineText(deadline)[0].toUpperCase()}${deadlineText(deadline).slice(1)} in the last hour (${share(deadline.share)} of ${deadline.runs} runs; usual ${deadline.usualShare == null ? 'not known' : share(deadline.usualShare)}).`, ''] : []),
    `Computer: CPU ${now.cpu ?? '–'}% (usual ${usual.cpu ?? '–'}%), ${now.freeMb != null ? (now.freeMb / 1024).toFixed(1) : '–'} GB free`,
    `Docket's own lag (p99): ${now.loopP99 == null ? '–' : Math.round(now.loopP99)} ms (usual ${usual.loopP99 == null ? '–' : Math.round(usual.loopP99)} ms)`, '',
    ...(hookLines.length ? [hookHead, ...hookLines, ''] : []),
    verdict,
    `Measured by Docket${version ? ' ' + version : ''} from Claude Code's hook start/end events; async hooks don't hold a turn up and aren't counted.`, '',
  ].join('\n');
}
