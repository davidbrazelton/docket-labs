// Read aloud takes turns across computers (#1681): two computers connected through Remote Desks never talk over each
// other. Each Docket keeps one of these; a page asks its own app for the turn before each line (talk.mjs), and the app
// asks the computers it is connected to (server.mjs), which keep the turn for the computers connected to them. Pure:
// no clock, no network; now is passed in.
//
// A turn is held for TURN_MS and renewed while the line is said, so a computer that crashed or closed holds the others
// up for a few seconds at most. A computer that asked while another spoke gets the next turn (WANT_MS), so a busy one
// does not keep it. about: what a line is about ("<session>:<line>"), the same on every computer that shows that
// session: one said elsewhere within SAID_MS is not said again, and the computer used last (activeAt) says a line two
// of them want, the other waiting up to GRACE_MS for it.
export const TURN_MS = 12000;
export const WANT_MS = 4000;
export const SAID_MS = 90000;
export const GRACE_MS = 2500;
// Used this much later than this computer counts as the one in use (a click a moment apart does not decide it).
const USED_BY_MS = 5000;
// A computer not heard from in this long no longer counts as in use.
const ACTIVE_FOR_MS = 15 * 60e3;

export const newTurns = () => ({ holder: null, until: 0, last: null, wants: new Map(), said: [], active: new Map(), tries: new Map() });

function tidy(t, now) {
  if (t.holder && t.until <= now) t.holder = null;
  for (const [k, w] of t.wants) if (now - w.at > WANT_MS) t.wants.delete(k);
  t.said = t.said.filter((s) => now - s.at < SAID_MS);
  for (const [k, at] of t.tries) if (now - at > SAID_MS) t.tries.delete(k);
  for (const [k, a] of t.active) if (now - a.heard > ACTIVE_FOR_MS) t.active.delete(k);
}
// What a computer told about itself: its name and when someone last used its page.
export function heard(t, by, { name, activeAt } = {}, now) {
  const was = t.active.get(by);
  t.active.set(by, { name: name || was?.name || 'another computer', activeAt: Math.max(Number(activeAt) || 0, was?.activeAt || 0), heard: now });
}
const nameOf = (t, by) => t.active.get(by)?.name || 'another computer';

// Asks for the turn for computer by. renew: the line it is saying goes on (no new line, so no waiting for others'
// turn). Returns { go: true }, { wait: ms, who } (another computer is speaking or goes first) or { drop: true, who }
// (that line was said there, or is about to be).
export function claim(t, { by, name, about = '', renew = false, activeAt = 0 }, now) {
  tidy(t, now);
  heard(t, by, { name, activeAt }, now);
  if (about && !renew) {
    const said = t.said.find((s) => s.about === about && s.by !== by);
    if (said) return { drop: true, who: said.name };
    for (const [k, w] of t.wants) if (k !== by && w.about === about && (t.active.get(k)?.activeAt || 0) > t.active.get(by).activeAt) return { drop: true, who: nameOf(t, k) };
  }
  const want = () => { if (!renew) t.wants.set(by, { at: now, about }); };
  if (t.holder && t.holder !== by) { want(); return { wait: Math.max(300, Math.min(1000, t.until - now)), who: nameOf(t, t.holder) }; }
  if (!renew && t.last === by) { // its line ended and another computer asked meanwhile: that one goes next
    const other = [...t.wants.keys()].find((k) => k !== by);
    if (other) { release(t, by); want(); return { wait: 600, who: nameOf(t, other) }; }
  }
  if (about && !renew) { // a line another computer, used later than this one, may have too: it gets a moment to say it
    const mine = t.active.get(by).activeAt, key = `${by} ${about}`;
    if (!t.tries.has(key)) t.tries.set(key, now);
    const newer = [...t.active].find(([k, a]) => k !== by && a.activeAt > mine + USED_BY_MS);
    if (newer && now - t.tries.get(key) < GRACE_MS) { want(); return { wait: GRACE_MS - (now - t.tries.get(key)), who: newer[1].name, grace: true }; }
  }
  t.holder = by; t.until = now + TURN_MS; t.last = by;
  t.wants.delete(by);
  if (about && !renew) { t.said.push({ about, by, name: nameOf(t, by), at: now }); t.tries.delete(`${by} ${about}`); }
  return { go: true };
}
// A turn given here that another computer refused: as if never given, so the line counts as not said.
export function undo(t, by, about = '') {
  if (t.holder === by) { t.holder = null; t.until = 0; }
  if (about) t.said = t.said.filter((s) => !(s.by === by && s.about === about));
}
// The line ended and nothing follows on that computer, or its page closed.
export function release(t, by) {
  if (t.holder === by) { t.holder = null; t.until = 0; }
}
