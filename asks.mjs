// Open asks (#1515): what a session waits on the person for, kept by Docket (state.openAsks, saved across restarts)
// until the person answers it or it stops being true, so Docket's own notes (a child's report, a wait_until answer, a
// sign-in notice, a Docket-state note) never take it away. Each entry:
//   { id, kind, session, client, waitsFor, at, ends, ref, key?, ...extra }
// kind: what is asked (ASK_KINDS); waitsFor: what it waits on (a merge: { prs: [numbers, in merge order], repo }; a
// question: { text, needs, qs: [its numbered questions] }; an Allow? card: { card: the card itself }); at: when it was
// set; ends: what ends it (ASK_KINDS); ref: the chat item that asked (a merge: its mark_turn call; a question: its reply;
// an Allow? card: the card's id), so the page can tell an answered card from a new one; key: for a kind a session can
// have several of at once (Allow? cards), which one.
// Every function here is pure: it takes the list and hands back a new one, and server.mjs saves and announces it.

// What ends each kind: message (the person writes to the session: typed, a card's button, talk mode), turn (a later
// turn of the session ends on another ask or none), pr-merged and pr-closed (by anyone, on GitHub too), gone (the
// session was archived or deleted), closed (✓ on its line in Waiting on you), answered (the card's own buttons).
// question (#1524): a turn that ended asking the person something in words (mark_turn "question", or a reply that ends
// asking); its numbered questions keep their own store (questions.mjs) and are only named here. allow (#1524): an
// Allow? card (#1326), open until its buttons answer it or the person writes.
export const ASK_KINDS = {
  merge: { ends: ['message', 'turn', 'pr-merged', 'pr-closed', 'gone'] },
  question: { ends: ['message', 'turn', 'closed', 'gone'] },
  allow: { ends: ['message', 'answered', 'gone'] },
};

const keyOf = (a) => `${a.kind}:${a.session}${a.key ? ':' + a.key : ''}`;

// Sets an ask: one open ask per kind and session (and key), so a new one replaces the one before. { list, ask, replaced }
export function setAsk(list = [], { kind, session, client = '', waitsFor = {}, ref = '', at = Date.now(), ...extra }) {
  if (!ASK_KINDS[kind]) throw new Error(`unknown ask kind: ${kind}`);
  if (!session) throw new Error('an ask needs its session');
  const ask = { id: `${kind}:${session}:${extra.key ? extra.key + ':' : ''}${at}`, kind, session, client, waitsFor, at, ends: ASK_KINDS[kind].ends, ref, ...extra };
  const replaced = list.find((a) => keyOf(a) === keyOf(ask)) || null;
  return { list: [...list.filter((a) => keyOf(a) !== keyOf(ask)), ask], ask, replaced };
}

// Ends the open asks that match (session, and kind, key or id when given) for reason, when their kind ends on it (a
// reason not in its ends is ignored: a note is never a reason). { list, ended: [{ ...ask, reason, endedAt }] }
export function endAsks(list = [], { session, kind, key, id } = {}, reason, at = Date.now()) {
  const hit = (a) => (!session || a.session === session) && (!kind || a.kind === kind) && (!key || a.key === key) && (!id || a.id === id) && (a.ends || ASK_KINDS[a.kind]?.ends || []).includes(reason);
  const ended = list.filter(hit).map((a) => ({ ...a, reason, endedAt: at }));
  return { list: ended.length ? list.filter((a) => !hit(a)) : list, ended };
}

// The open asks of one session, and of a desk.
export const asksOf = (list = [], session) => list.filter((a) => a.session === session);
export const asksOfDesk = (list = [], client) => list.filter((a) => a.client === client);

// ---------- merge asks
// What a finished turn does to the session's merge ask: 'set' when it ended on an accepted mark_turn "merge" (prs
// given), 'end' when it marked anything else (or a merge with nothing accepted), 'keep' when it marked nothing (a turn
// woken by a note) or failed. The same merge asked again is a 'set' that keeps its place (sameMergeAsk).
export function mergeAskAfterTurn({ marked = false, label = '', prs = [], error = false } = {}) {
  if (error || !marked) return 'keep';
  return label === 'merge' && prs?.length ? 'set' : 'end';
}
export const sameMergeAsk = (ask, prs = []) => !!ask && ask.kind === 'merge' && JSON.stringify((ask.waitsFor?.prs || []).map(Number)) === JSON.stringify(prs.map(Number));

// The merge asks to end now that GitHub says how their pull requests stand: one is merged or closed (by anyone).
// states: number -> 'open' | 'conflict' | 'merged' | 'closed' | 'unknown' for one session's repo, or a function (ask, n).
// [{ ask, reason }]
export function mergeAsksDone(asks = [], states) {
  const of = typeof states === 'function' ? states : (a, n) => states?.[n];
  const out = [];
  for (const a of asks) {
    if (a.kind !== 'merge') continue;
    const st = (a.waitsFor?.prs || []).map((n) => of(a, Number(n)));
    if (st.includes('merged')) out.push({ ask: a, reason: 'pr-merged' });
    else if (st.includes('closed')) out.push({ ask: a, reason: 'pr-closed' });
  }
  return out;
}

// ---------- questions (#1524)
// What a finished turn does to the session's question ask: 'set' when it marked "question" or its reply ends asking
// (asks), 'end' when it marked anything else, 'keep' when it marked nothing and asked nothing (a turn woken by a note)
// or failed. A turn that asked again replaces it (its new words), keeping its place when it asks the same.
export function questionAskAfterTurn({ marked = false, label = '', asks = false, error = false } = {}) {
  if (error) return 'keep';
  if (label === 'question' || asks) return 'set';
  return marked ? 'end' : 'keep';
}

// ---------- Allow? cards (#1524)
// An Allow? card read back from a transcript (after an app restart, or a session not running): open while its ask is
// open; else the answer kept for it; else (a card from before the store) open only until the person's own message
// follows it. A Docket note or a child's report (a user message with from) never makes it stale. events: the chat read
// back, cards still 'open' where nothing kept an answer; open: ids of the session's open Allow? asks. Sets state in place.
export function readBackCards(events = [], open = new Set(), answers = {}) {
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.k !== 'refused' || !e.card) continue;
    if (open.has(e.id)) { e.state = 'open'; continue; }
    if (answers[e.id]) { e.state = answers[e.id]; continue; }
    if (e.state === 'open' && events.slice(i + 1).some((x) => x.k === 'user' && !x.from)) e.state = 'stale';
  }
  return events;
}
