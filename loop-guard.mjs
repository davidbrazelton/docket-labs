// The loop breaker (#1798): whatever sends it, Docket stops sending a session the same automatic message over and over,
// or far more automatic messages than any real work needs. On 2026-12-22 one agent's answering said "merge" to two
// build sessions 2,806 times and their reports woke the run 2,178 times, for about $2,000 in a day. What the person
// types is never counted or stopped. Kept apart from the server so it can be tested.

// The same message (text and context) to one session at most SAME_MAX times in WINDOW_MS; any automatic messages at
// most AUTO_MAX times. A busy plan coordinator with nine sessions under it gets a few dozen reports an hour.
export const WINDOW_MS = 60 * 60000;
export const SAME_MAX = 3;
export const AUTO_MAX = 150;

// What makes two messages the same: their words, not when they were sent. Docket's per-turn lines ("your next question
// to the user is Q12") are left out, so they do not make each copy look new.
export const sameKey = ({ text = '', context = '' } = {}) => `${String(text).trim()}\u0000${String(context).replace(/\(From Docket: your next question[^)]*\)/g, '').trim()}`;

// A stop holds until the person writes to the session or resumes it (loopLog is then cleared), or for a day: a loop
// that only paused for an hour would start again on its own.
export const STOP_MS = 24 * 60 * 60000;
// log: the automatic messages sent to one session lately ([{ at, key }]) and the stops made ([{ at, key, stop }]),
// oldest first. Returns what to do with the next one: { ok: true, log } to send it (log with it added), or
// { ok: false, why, stop, first, log } when it is one too many: stop is 'same' (drop this message; others still go) or
// 'flood' (drop every automatic message and pause the session for the person); first: this is the one that tripped it.
export function loopCheck(log = [], msg, now = Date.now()) {
  const key = sameKey(msg);
  const stops = (log || []).filter((x) => x.stop && now - x.at < STOP_MS), sent = (log || []).filter((x) => !x.stop && now - x.at < WINDOW_MS);
  const flood = stops.find((x) => x.stop === 'flood'), dropped = stops.find((x) => x.stop === 'same' && x.key === key);
  if (flood) return { ok: false, stop: 'flood', first: false, log: [...stops, ...sent], why: flood.why };
  if (dropped) return { ok: false, stop: 'same', first: false, log: [...stops, ...sent], why: dropped.why };
  const same = sent.filter((x) => x.key === key).length;
  const trip = (stop, why) => ({ ok: false, stop, first: true, why, log: [...stops, { at: now, key, stop, why }, ...sent] });
  if (same >= SAME_MAX) return trip('same', `the same message was sent ${same} times in the last hour`);
  if (sent.length >= AUTO_MAX) return trip('flood', `${sent.length} automatic messages were sent to it in the last hour`);
  return { ok: true, log: [...stops, ...[...sent, { at: now, key }].slice(-AUTO_MAX)] };
}

// Messages held for a Resume (a session's own pause, Pause all, a budget stop): the same message goes once, at its last
// place. 456 held copies of "merge" would otherwise all be sent on Resume. keyOf: what makes two the same (held items
// for several sessions also carry the session id).
export function uniqueHeld(held = [], keyOf = (h) => sameKey(h)) {
  const last = new Map();
  (held || []).forEach((h, i) => last.set(keyOf(h), i));
  return (held || []).filter((h, i) => last.get(keyOf(h)) === i);
}

// The app's restart waits for a quiet moment, but sessions that never stop working must not hold it for ever: the loop
// above held a fix to itself for 25 hours. After PATIENT_MS a session only "active in the last minute" holds it no
// more; after FORCE_MS nothing does (the restart cuts nothing in the runner, only a tool call to Docket mid-way).
export const PATIENT_MS = 60 * 60000;
export const FORCE_MS = 4 * 60 * 60000;
// why: what holds it now (notQuiet's words, '' when quiet); since: when the wait began. Returns what still holds it.
export function restartPatience(why, since, now = Date.now()) {
  if (!why || !since) return why || '';
  const waited = now - since;
  if (waited >= FORCE_MS) return '';
  if (waited < PATIENT_MS) return why;
  return why.split(', ').filter((p) => !/active in the last minute/.test(p)).join(', ');
}
