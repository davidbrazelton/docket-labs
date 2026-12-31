// The Summary view (#1402): one card per session with something new since the person last dealt with it, in the order
// the cards first appeared, oldest at the top (#1441). A finished turn leaves its one-liner here: the Outcome and Needs the session gave mark_turn as it ended the
// turn, or its last sentence when it gave none (older sessions, other brands). No model call of Docket's own.
// A card leaves only when the person deals with it (sends to the session, opens it, ✓ on the card, closes it), never
// because time passed; the next finished turn brings it back.

export const SUM_LEN = 200;

// Cut at a space, never inside a word (#1689): Read aloud says a done line's outcome from this, and a word cut in half
// was said in half ("PR #33…" as "thirty-three"). A single word longer than half of n is cut where it falls.
export const clip = (t, n = SUM_LEN) => {
  if (t.length <= n) return t;
  let s = t.slice(0, n - 1);
  const i = /\s/.test(t[n - 1]) ? s.length : s.search(/\s\S*$/);
  if (i >= n / 2) s = s.slice(0, i);
  return s.trimEnd().replace(/[\s,;:–—-]+$/, '') + '…';
};
// Markdown out of a line: code, emphasis, links, headings and list marks, so the card reads as a plain sentence.
const plain = (t) => String(t || '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/`([^`]*)`/g, '$1')
  .replace(/(\*\*|__|\*|_)(\S(?:.*?\S)?)\1/g, '$2')
  .replace(/^\s*(?:#+\s+|[-*+•]\s+|\d+[.)]\s+|>\s*)/gm, '');

// One line from a session: whitespace folded, markdown out, clipped.
export const oneLine = (t) => clip(plain(t).replace(/\s+/g, ' ').trim());

// The last sentence of a reply: its last line with words in it, and in that line the last sentence (a line that is a
// short heading or label, ending in a colon, is skipped for the one before it).
export function lastSentence(text) {
  const lines = plain(text).split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /\w/.test(l) && !/^[|\-:\s]+$/.test(l));
  let line = lines.pop() || '';
  while (/:$/.test(line) && lines.length) line = lines.pop();
  const parts = line.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [line];
  let s = parts.pop().trim();
  // "PR #12." or "Done." alone says little: take the sentence before it too.
  while (s.length < 25 && parts.length) s = parts.pop().trim() + ' ' + s;
  return clip(s);
}

// A Needs that says nothing is needed is no need.
const NOTHING = /^(?:nothing|none|no(?:thing)? (?:needed|left)|n\/a|-)\b/i;
export const realNeed = (t) => (t && !NOTHING.test(t.trim()) ? t : '');

// The record a finished turn leaves: { at, out, needs, label, pr, own } (own: the session wrote the outcome itself).
export function turnSum({ text = '', outcome = '', needs = '', label = '', pr = null, error = '', at = Date.now() }) {
  const own = oneLine(outcome);
  const out = own || (error ? 'Stopped by an error: ' + oneLine(String(error).split('\n')[0]) : lastSentence(text));
  return { at, out, needs: realNeed(oneLine(needs)), label: label || '', pr: pr || null, own: !!own };
}

// When the person last dealt with a session: opened it (seenAt), sent to it or ✓ on its card (sumSeenAt). Mark unread
// undoes that for the Summary (sumBack, #1441): until the person deals with it again, it counts as dealt with just
// before its card first appeared, so the card comes back in its old place.
export function dealtAt(rec = {}) {
  const d = Math.max(rec.seenAt || 0, rec.sumSeenAt || 0), b = rec.sumBack;
  return b && d <= b.at ? Math.min(d, b.to) : d;
}
// asked: the session has an open ask (#1524, asks.mjs), a merge, a question or an Allow? card: opening the session does
// not deal with it, so its card stays until ✓, an answer or a merge (which ends the ask).
export const sumShowing = (r, asked = false) => !!r?.turnSum?.at && r.turnSum.at > dealtAt(asked ? { ...r, seenAt: 0 } : r);
const showing = (r) => sumShowing(r);

// A finished turn's summary lands on the session's record. A card not showing joins the queue now (sumSince); one
// already showing takes the new text and keeps its place (#1441).
export function landSum(rec, sum) {
  if (!showing(rec)) rec.sumSince = sum.at;
  rec.turnSum = sum;
}

// Mark unread: the session's last card, if it was dealt with, comes back where it was. Says whether it did.
export function sumUnread(rec, now = Date.now()) {
  if (!rec?.turnSum?.at || showing(rec)) return false;
  rec.sumBack = { at: now, to: Math.min(rec.sumSince || rec.turnSum.at, rec.turnSum.at) - 1 };
  return true;
}

// Where a card sits: when it first appeared (a record from before #1441 has no sumSince: its turn's time).
const placeOf = (r) => (r.sumSince > dealtAt(r) && r.sumSince <= r.turnSum.at ? r.sumSince : r.turnSum.at);

// The cards for one desk, oldest first, a queue: a session with a turn summary newer than when it was last dealt with,
// not closed. A later turn changes a card's text, never its place. recs: [[id, record]] from Docket's saved state;
// archived(id) says whether it was closed; asked(id) whether it has an open ask (sumShowing). since: its place, which
// with id names the card on the page.
export function summaryCards(recs, archived = () => false, asked = () => false) {
  return recs.filter(([id, r]) => sumShowing(r, asked(id)) && !archived(id))
    .map(([id, r]) => ({ id, ...r.turnSum, since: placeOf(r), back: r.sumBack?.at || 0 }))
    .sort((a, b) => a.since - b.since);
}

// ✓ Take recommended (#1471): a form's answers with one click, each question's option marked "(Recommended)", keyed by
// question text as the form sends them. null when any question has none: the button shows only when every one has.
export const isRec = (label) => /\(recommended\)\s*$/i.test(String(label || ''));
export function recAnswers(questions = []) {
  if (!Array.isArray(questions) || !questions.length) return null;
  const out = {};
  for (const q of questions) {
    const o = (q?.options || []).find((x) => isRec(x?.label));
    if (!o) return null;
    out[q.question] = o.label;
  }
  return out;
}
