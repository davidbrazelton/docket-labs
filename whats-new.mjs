// Suggestions (#1168, #1429): one small card in the lower-right corner for the things that need an answer: the
// preference offers and what the usage checks found on each desk. Each row has Review (its own choices) and Not now.
// The new features an update brings are tips now (tips.mjs). The rules for which rows show and when the card comes up
// by itself are here, kept apart from the page so they can be tested.

export const SNOOZE_DAYS = 7;

// The rows open now: items ({ key }) less those put off with Not now until a later time (snoozed: { key: until ms }).
export function openItems(items = [], snoozed = {}, now = Date.now()) {
  return items.filter((i) => !(snoozed[i.key] > now));
}

// Not now on a row: it stays away for days, then comes back if it is still open. Times gone by are dropped.
export function snooze(snoozed = {}, key, now = Date.now(), days = SNOOZE_DAYS) {
  const out = Object.fromEntries(Object.entries(snoozed).filter(([, until]) => until > now));
  out[key] = now + days * 864e5;
  return out;
}

// The card comes up by itself when an open row has not been shown yet, so it comes once per update or new
// suggestion, never once per row. Closing it keeps every open row as shown (nudgedAfter), the newest last, at most
// 200; a row answered leaves the list (the page drops it), so one that comes back later shows again. A row that is
// only out of view (one for another desk) stays shown.
export function nudgeDue(open = [], nudged = []) {
  const had = new Set(nudged);
  return open.some((k) => !had.has(k));
}
export function nudgedAfter(open = [], nudged = [], limit = 200) {
  return [...new Set([...nudged.filter((k) => !open.includes(k)), ...open])].slice(-limit);
}
