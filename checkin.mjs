// A check-in offer (#1840): a session's reply says something will happen later ("in the next 12 hours the folder is
// removed"), and the session raises a card with propose_checkin (its own time and words) offering a one-time reminder for
// then. Docket makes none from the reply's words itself (#1896): a time word says nothing about whether there is
// something to check, and most of those cards were turned down.

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  'a few': 3, few: 3, 'a couple of': 2, 'a couple': 2, 'couple of': 2, several: 4 };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const MIN_AHEAD = 15 * 60000; // sooner than this is not worth a reminder
export const MAX_AHEAD = 366 * 86400000;

const at = (d, h, m = 0) => { const x = new Date(d); x.setHours(h, m, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
// The next date (after today) that falls on weekday w.
const nextDay = (now, w) => addDays(now, ((w - now.getDay() + 7) % 7) || 7);
const round5 = (ms) => new Date(Math.ceil(ms / 300000) * 300000);

const SPAN = String.raw`(\d+(?:\.\d+)?\s*|(?:a few|a couple(?: of)?|couple of|few|several|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)(minutes?|mins?|hours?|hrs?|h|days?|weeks?|wks?|months?)`;
// Each rule: a pattern and the time it means, from now and the match.
const RULES = [
  [new RegExp(String.raw`\b(?:in|within|over|during)\s+(?:the\s+)?(?:next\s+)?(?:about\s+|around\s+|roughly\s+|~\s*)?${SPAN}\b(?!\s+ago)`, 'gi'), (now, m) => span(now, m[1], m[2])],
  [new RegExp(String.raw`\b${SPAN}\s+from\s+now\b`, 'gi'), (now, m) => span(now, m[1], m[2])],
  [/\btomorrow(?:'s)?(?:\s+(morning|afternoon|evening|night))?\b/gi, (now, m) => at(addDays(now, 1), { afternoon: 13, evening: 17, night: 17 }[m[1]?.toLowerCase()] || 9)],
  [/\b(?:overnight|tonight)\b/gi, (now) => at(addDays(now, 1), 9)],
  [/\blater\s+today\b/gi, (now) => new Date(now.getTime() + 3 * 3600000)],
  [/\bthis\s+(afternoon|evening)\b/gi, (now, m) => { const t = at(now, m[1].toLowerCase() === 'afternoon' ? 14 : 18); return t > now ? t : null; }],
  [/\b(?:by|at|before)\s+(?:the\s+)?end\s+of\s+(?:the\s+)?(day|today|week|month)\b/gi, (now, m) => {
    const w = m[1].toLowerCase();
    if (w === 'week') return at(addDays(now, ((5 - now.getDay() + 7) % 7)), 16);
    if (w === 'month') return at(new Date(now.getFullYear(), now.getMonth() + 1, 0), 16);
    const t = at(now, 17); return t > now ? t : at(addDays(now, 1), 9);
  }],
  [/\bnext\s+week\b/gi, (now) => at(nextDay(now, 1), 9)],
  [/\bnext\s+month\b/gi, (now) => at(new Date(now.getFullYear(), now.getMonth() + 1, 1), 9)],
  [new RegExp(String.raw`\b(on|by|until|till|this|next|coming)\s+(${DAYS.join('|')})\b`, 'gi'), (now, m) => {
    const t = nextDay(now, DAYS.indexOf(m[2].toLowerCase()));
    return at(m[1].toLowerCase() === 'next' && t - now < 2 * 86400000 ? addDays(t, 7) : t, /^(by|until|till)$/i.test(m[1]) ? 16 : 9);
  }],
];
function span(now, n, unit) {
  n = n.trim();
  const k = Number.isFinite(+n) ? +n : NUM[n.toLowerCase().replace(/\s+/g, ' ')];
  if (!k) return null;
  const u = unit.toLowerCase();
  if (/^m(in|inute)/.test(u)) return round5(now.getTime() + k * 60000);
  if (/^h/.test(u)) return round5(now.getTime() + k * 3600000);
  if (/^d/.test(u)) return at(addDays(now, Math.round(k)), 9);
  if (/^w/.test(u)) return at(addDays(now, Math.round(k * 7)), 9);
  const x = new Date(now); x.setMonth(x.getMonth() + Math.round(k)); return at(x, 9);
}

// Every time a phrase names, soonest first (Dates).
export function phraseTimes(text, now = new Date()) {
  const t = String(text || ''), out = [];
  for (const [re, when] of RULES) for (const m of t.matchAll(re)) { const d = when(now, m); if (d && !isNaN(d)) out.push(d); }
  return out.sort((a, b) => a - b);
}

// When a session's propose_checkin `when` means: an ISO or local date-time, or a phrase like "in 3 days" or "next
// Monday". -> { at: Date } or { error }.
export function parseWhen(when, now = new Date()) {
  const s = String(when || '').trim();
  if (!s) return { error: 'Say when to check: an ISO date-time (2027-01-04T09:00) or a phrase like "in 3 days" or "next Monday".' };
  let d = /^\d{4}-\d\d-\d\d/.test(s) ? new Date(/^\d{4}-\d\d-\d\d$/.test(s) ? s + 'T09:00' : s) : null;
  if (!d || isNaN(d)) d = phraseTimes(/^(in|within|on|by|next|this|tomorrow|tonight|overnight|later|at|before)\b/i.test(s) || /from now$/i.test(s) ? s : 'in ' + s, now)[0] || null;
  if (!d || isNaN(d)) return { error: `"${s}" is not a time Docket can read. Give an ISO date-time (2027-01-04T09:00) or a phrase like "in 3 days", "tomorrow morning" or "next Monday".` };
  if (d - now < MIN_AHEAD) return { error: `${d.toLocaleString()} is less than 15 minutes away (or past): too soon for a check-in. Use wait_until for a wait this short.` };
  if (d - now > MAX_AHEAD) return { error: 'That is more than a year away; pick a nearer time.' };
  return { at: d };
}

// The events of the turn that just finished: everything after the previous turn's end.
export const turnEvents = (events) => { let i = events.length; while (i > 0 && events[i - 1].k !== 'result') i--; return events.slice(i); };

// Why a session may not offer a check-in (#1896), or '' when it may. child: another session started it and gets its
// report. run: a schedule's, agent's or autopilot run, or an edit copy: the next run or its report tells. plan: it
// coordinates an open plan or holds a task in one, which Docket follows. turnedDown: the person said No thanks to one in
// this line of work (checkinTurnedDown).
export function checkinRefusal({ child = false, run = false, plan = false, turnedDown = false } = {}) {
  const why = child ? 'the session that started this one gets your report and follows it up'
    : run ? 'this is a run of a schedule or an agent, whose next run or report tells the user'
      : plan ? 'this session works in a plan, which Docket already follows'
        : turnedDown ? 'the user already said No thanks to a check-in for this work' : '';
  return why && `No card: ${why}. Finish your reply without one; do not offer it in words or make a schedule instead.`;
}
// Whether a check-in was turned down in session id, or in one whose work it took over (a handoff or a fresh start, by
// handoffFrom). sessions: id -> its saved record, with its cards.
export function checkinTurnedDown(sessions, id) {
  for (const seen = new Set(); id && !seen.has(id); id = sessions[id]?.handoffFrom) {
    seen.add(id);
    if ((sessions[id]?.cards || []).some((x) => x.ev?.k === 'checkin' && x.ev.state === 'dismissed')) return true;
  }
  return false;
}

// The message the reminder parks, ready to send: it points the new session back at the one it came from.
export function checkinDraft({ what, title, sessionId }) {
  return `Check-in from the session "${title || 'Untitled'}" (id ${sessionId}): ${String(what || '').trim()}\n\n`
    + 'Read that session first (mcp__portal__read_group_session with its id), then check whether this happened as expected and tell me what you find.';
}
