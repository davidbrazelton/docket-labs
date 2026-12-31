// The same-day pace note (#1835): when a desk's spend so far today is already well past a usual whole day's, Docket
// says so once that day, with the session that cost most and what made it dear. Arithmetic over the usage rows only.
// Budgets stop sessions at a limit and the spend check looks back a week; this is the nudge in between.

// days: the days before today looked at; minDays: the days with spend a desk needs among them before a usual day means
// anything; times and more: today must be at least times a usual day and more dollars over it; bigContext: a step's
// read that counts as a long conversation; agentShare: the part of a session's cost in helper agents that names them.
export const PACE = { days: 14, minDays: 5, times: 1.5, more: 5, bigContext: 150000, agentShare: 0.4, checkMinutes: 10 };

const DAY = 864e5;
const ymd = (t) => new Date(t).toLocaleDateString('en-CA');
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// rows: one desk's usage rows (costs.mjs), any dates; day: today, YYYY-MM-DD; titles: id -> title. Returns null, or
// { today, usual, times, days, top: { id, title, cost, share, why: [...] } }.
export function paceNote({ rows, day, titles = {}, o = PACE }) {
  const t0 = Date.parse(day + 'T12:00:00'), from = ymd(t0 - o.days * DAY);
  const byDay = new Map();
  let today = 0;
  const per = new Map(); // session -> today's rows
  for (const r of rows) {
    if (r.Date === day) { today += r.Cost || 0; (per.get(r.SessionId) || per.set(r.SessionId, []).get(r.SessionId)).push(r); }
    else if (r.Date >= from && r.Date < day) byDay.set(r.Date, (byDay.get(r.Date) || 0) + (r.Cost || 0));
  }
  const days = [...byDay.values()].filter((c) => c >= 0.01);
  if (days.length < o.minDays) return null;
  const usual = median(days);
  if (!(today >= usual * o.times && today - usual >= o.more)) return null;
  const [id, own] = [...per].map(([k, rs]) => [k, rs]).sort((a, b) => cost(b[1]) - cost(a[1]))[0];
  const c = cost(own);
  return { today: round(today), usual: round(usual), times: Math.round((today / usual) * 10) / 10, days: days.length,
    top: { id, title: titles[id] || own[0]?.Title || id, cost: round(c), share: Math.round((c / today) * 100), why: whyDear(own, o) } };
}
const cost = (rs) => rs.reduce((a, r) => a + (r.Cost || 0), 0);
const round = (n) => Math.round(n * 100) / 100;

// What made a session's day dear, from its rows: a big conversation re-read every step, cache re-writes after pauses,
// helper agents, everything on one model.
export function whyDear(rows, o = PACE) {
  const main = rows.filter((r) => r.Source === 'main');
  const turns = main.reduce((a, r) => a + (r.Turns || 0), 0);
  const read = main.reduce((a, r) => a + (r.InputTokens || 0) + (r.CacheRead || 0) + (r.CacheCreate || 0), 0);
  const ctx = turns ? read / turns : 0, all = cost(rows), agents = cost(rows.filter((r) => r.Source === 'agent'));
  const expiries = rows.reduce((a, r) => a + (r.CacheExpiry || 0), 0);
  const out = [];
  if (ctx >= o.bigContext) out.push({ kind: 'context', text: `every step re-read about ${Math.round(ctx / 1000)}k tokens` });
  if (expiries) out.push({ kind: 'expiry', text: `${expiries} cache re-write${expiries === 1 ? '' : 's'} after a pause` });
  if (all && agents / all >= o.agentShare) out.push({ kind: 'agents', text: `helper agents were ${Math.round((agents / all) * 100)}% of it` });
  if (turns) out.push({ kind: 'turns', text: `${turns.toLocaleString('en-US')} step${turns === 1 ? '' : 's'}` });
  return out;
}

