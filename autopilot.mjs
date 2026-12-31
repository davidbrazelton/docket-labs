// Autopilot (#1469): the rules Docket follows by itself, per desk, with no model and no cost. It makes no judgement
// calls: each rule acts on a fact Docket already keeps (a suggested-session card, a session that said it is done, a plan
// task whose session stopped), and every act goes in its log. All off until the person turns them on. Kept apart from
// the server so it can be tested.

// The rules, in the order the page and the ✈ menu list them.
export const RULES = [
  { id: 'start', name: 'Start suggested sessions' },
  { id: 'archive', name: 'Archive sessions that are done' },
  { id: 'nudge', name: 'Nudge stalled plan tasks' },
];
const RULE_IDS = RULES.map((r) => r.id);
// What stays with the person, whatever the rules say: no rule does any of these.
export const ALWAYS_YOURS = ['Merging', 'Money', 'Secrets', 'Sign-ins', 'Deleting', 'Sending outside'];
export const HOURS_DEFAULT = 1;
const HOURS_MAX = 168;
// A suggested session is started this long after its card shows, so a person looking at it can still dismiss it.
export const START_GRACE_MS = 30000;

// A desk's settings as saved (any shape) made safe: { on, rules: { start, archive, nudge }, hours }.
export function deskSettings(raw) {
  const rules = Object.fromEntries(RULE_IDS.map((id) => [id, raw?.rules?.[id] === true]));
  const h = Number(raw?.hours);
  return { on: raw?.on === true, rules, hours: Number.isFinite(h) && h > 0 && h <= HOURS_MAX ? h : HOURS_DEFAULT };
}
// Whether a rule acts on a desk now: the main switch and its own.
export const ruleOn = (settings, id) => { const s = deskSettings(settings); return s.on && s.rules[id]; };

// A change from the page or the menu ({ on } or { rule, ruleOn } or { hours }) laid over a desk's settings; throws on
// one that makes no sense.
export function applyChange(settings, change = {}) {
  const s = deskSettings(settings);
  if ('on' in change) s.on = change.on === true;
  if ('rule' in change) {
    if (!RULE_IDS.includes(change.rule)) throw new Error('Unknown rule.');
    s.rules[change.rule] = change.ruleOn === true;
  }
  if ('hours' in change) {
    const h = Number(change.hours);
    if (!Number.isFinite(h) || h <= 0 || h > HOURS_MAX) throw new Error(`The hours are a number from more than 0 to ${HOURS_MAX}.`);
    s.hours = h;
  }
  return s;
}

// ---------- archive sessions that are done ----------
// Which of a desk's sessions to archive now. sessions: [{ id, done, doneAt, archived, pinned, busy, unread }] where done is
// "its last turn said done with nothing open" (the record's lastDone), busy is anything still going on or left
// for the person (running, a card or question open, children working, a plan it coordinates or a task it holds), and
// unread is a scheduled run not opened since it finished: what it made is for the person to read first (#1802).
export function toArchive(sessions, hours, now = Date.now()) {
  const ms = hours * 3600000;
  return sessions.filter((s) => s.done && !s.archived && !s.pinned && !s.busy && !s.unread && Number.isFinite(s.doneAt) && now - s.doneAt >= ms).map((s) => s.id);
}

// ---------- offer to archive (#1808) ----------
// On a desk whose archive rule is off, a line over the list offers to archive the sessions the rule would take after
// OFFER_HOURS, once there are OFFER_MIN of them. Not now (later: the count then) holds it until the count has doubled.
export const OFFER_MIN = 10, OFFER_HOURS = 24;
export const offerCount = (n, later = 0) => (n >= OFFER_MIN && n >= 2 * later ? n : 0);

// ---------- start suggested sessions ----------
// Which open suggested-session cards to start now: those seen for START_GRACE_MS (seen: card id -> first seen) whose
// session is not archived. Cards from another computer are inbox items, not proposals, and never come here.
export function toStart(cards, seen, now = Date.now(), grace = START_GRACE_MS) {
  return cards.filter((c) => c.state === 'open' && Number.isFinite(seen[c.id]) && now - seen[c.id] >= grace).map((c) => c.id);
}

// ---------- nudge stalled plan tasks ----------
// Which tasks to nudge: from plan-motion's orphanTasks, those whose session stopped running (not closed or deleted:
// that is the coordinator's to restart) or went idle without settling its task. told: the keys already nudged, so each
// task, holder and kind is nudged once.
export function toNudge(orphans, told = []) {
  return orphans.filter((o) => (o.kind === 'idle' || (o.kind === 'stopped' && o.why === 'it is not running')) && !told.includes(o.key));
}
// What the nudged session reads.
export function nudgeText(plan, task, kind) {
  return `- Autopilot: task ${task.id} "${task.title}" of plan "${plan.title}" is still held by this session, but this session ${kind === 'idle' ? 'went quiet' : 'stopped'} without settling it. Carry on with it and set it done with a one-line note when finished, set it waiting_on_user if it needs the user, or set it open with a note saying why it cannot be finished.`;
}

// ---------- reasons, from the person's own history ----------
// The start rule's line: how many of the desk's last suggested sessions the person started. cards: their settled
// proposal cards ({ state, by }), oldest first; only the person's own choices count.
export function startReason(cards, last = 21) {
  const mine = cards.filter((c) => (c.state === 'started' || c.state === 'dismissed') && c.by !== 'autopilot').slice(-last);
  if (mine.length < 3) return 'Starts a suggested session as if you pressed Start.';
  return `You started ${mine.filter((c) => c.state === 'started').length} of the last ${mine.length}.`;
}
export const archiveReason = (hours) => `Nothing left for you, after ${hours === 1 ? '1 hour' : `${hours} hours`}. A scheduled run waits until you have opened it.`;
export const NUDGE_REASON = 'Wakes a task\'s session that stopped before its task was done.';

// ---------- the log ----------
// One line per act: { at, desk, rule, session, title, note }. byDay: newest first, [{ day, lines }].
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function byDay(lines, day = localDay) {
  const out = new Map();
  for (const l of [...lines].sort((a, b) => b.at - a.at)) {
    const k = day(l.at);
    if (!out.has(k)) out.set(k, { day: k, lines: [] });
    out.get(k).lines.push(l);
  }
  return [...out.values()];
}
// Today's acts by rule: { start, archive, nudge }.
export function todayCounts(lines, now = Date.now(), day = localDay) {
  const today = day(now), n = Object.fromEntries(RULE_IDS.map((id) => [id, 0]));
  for (const l of lines) if (day(l.at) === today && l.rule in n) n[l.rule]++;
  return n;
}
