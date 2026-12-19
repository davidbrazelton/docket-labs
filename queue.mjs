// Queue mode: the rules, kept apart from the server so they can be tested (#1064).
// At most N sessions work at once, with one limit on battery and another plugged in. sendToSession in server.mjs asks
// queueGate when a message would start a turn; a held message waits in state.queue.items until pumpQueue finds a free
// slot. A running turn is never stopped: only the start of a new one waits.

export const QUEUE_DEFAULTS = { on: false, battery: 3, plugged: 6, autoBattery: false, batteryUser: false, holdMin: 10 }; // battery 3: with Balanced power and no throttling, 2-3 working give p95 122 ms; on Best power efficiency queueLimit uses 1
const MAX_LIMIT = 50;

const limitOf = (v, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_LIMIT) : d; };
// The saved setting, put right: { on, battery, plugged, autoBattery, batteryUser }, each limit a whole number from 1 to 50.
// batteryUser: the person chose the battery limit themselves. Without it a stored battery value is ignored and the
// default applies, so a save made only to turn queue mode on follows the default when it changes, and power efficiency
// mode lowers it to 1; with it the person's limit is kept as it is.
// autoBattery: queue mode is on while on battery whatever `on` says (#1067); `on` stays the person's own setting.
// holdMin: how long a Top priority family keeps its slot after its turn ends (stepHolds), 0 to 120 minutes.
const holdOf = (v) => { const n = Math.round(Number(v)); return v !== '' && v != null && Number.isFinite(n) && n >= 0 ? Math.min(n, 120) : QUEUE_DEFAULTS.holdMin; };
export function queueSettings(v = {}) {
  return { on: !!v?.on, battery: v?.batteryUser ? limitOf(v?.battery, QUEUE_DEFAULTS.battery) : QUEUE_DEFAULTS.battery, plugged: limitOf(v?.plugged, QUEUE_DEFAULTS.plugged), autoBattery: !!v?.autoBattery, batteryUser: !!v?.batteryUser, holdMin: holdOf(v?.holdMin) };
}

// Whether queue mode is on now: the person's setting, or on battery with "turn on automatically on battery".
export const queueOnNow = (cfg, onBattery = null) => { const c = queueSettings(cfg); return c.on || (c.autoBattery && onBattery === true); };

// How many may work at once now: Infinity while queue mode is off. onBattery null (not known yet) counts as plugged in.
// powerMode: the power mode on battery ('efficiency' ...): Best power efficiency (Low Power Mode on a Mac) uses 1 unless the person set the battery limit.
// cap: a lower limit the load monitor sets while the computer is under strain (queueLoad in server.mjs), or none.
export function queueLimit(cfg, { onBattery = null, powerMode = null, cap = null } = {}) {
  const c = queueSettings(cfg);
  if (!queueOnNow(c, onBattery)) return Infinity;
  const n = onBattery ? (powerMode === 'efficiency' && !c.batteryUser ? 1 : c.battery) : c.plugged;
  return cap >= 1 ? Math.min(n, Math.round(cap)) : n;
}

// A session holds a slot only while its turn is really working. Waiting on the person (a permission prompt, a question
// form: status requires_action), on a wait_until call (inWait), or between turns while its children work (idle) holds
// none, so a parent and the child it waits on can never block each other. Background commands left running after the
// turn ended (heldTurn) hold none either: a test server would otherwise keep a slot all day.
export const holdsSlot = (s) => s.status === 'running' && !s.inWait && !s.resting;

// Whether a message to this session would start a new turn. One that is working, or waiting on the person mid-turn,
// takes the message into the turn it already has, so it goes straight through.
export const startsTurn = (s) => !!s.resting || !['running', 'requires_action'].includes(s.status);

// A session and its ancestors, nearest first: [id, parent, grandparent, ...]. parentOf(id) gives the parent's id or null.
export function lineOf(id, parentOf = () => null) {
  const out = [id];
  for (let p = parentOf(id); p && !out.includes(p) && out.length < 20; p = parentOf(p)) out.push(p);
  return out;
}

// Where a message waits and why (#1600). Rank 0: a session marked Top priority, or one under it. 0.5: a family Docket
// paused to start a Top priority one (resume, #1628). 1: what the person typed
// (or pressed), a session open on a page or one under it, and a family's work in progress: a child whose parent is not
// done yet, or a child's report waking its parent, so a family's work reaches its end (and frees its slots) ahead of
// work that has not started. 2: a session marked "always run", or one under it. 3: everything else. why names the rule
// ('priority', 'person', 'open', 'family', 'report', 'always', 'fifo'); via is the ancestor it came from, when not the
// session itself. topOf(id): when the session was marked Top priority, or 0. isDone(id): its last turn was marked done.
export function itemPlace(item, { isOpen = () => false, isAlways = () => false, topOf = () => 0, isDone = () => false, parentOf } = {}) {
  const line = lineOf(item.id, parentOf);
  const from = (x, rank, why) => ({ rank, why, ...(x !== item.id ? { via: x } : {}) });
  const prio = line.find((x) => topOf(x) > 0);
  if (prio) return from(prio, 0, 'priority');
  if (item.resume) return { rank: 0.5, why: 'resume' }; // paused to free a slot for Top priority: next after it (#1628)
  if (item.person) return { rank: 1, why: 'person' };
  const open = line.find((x) => isOpen(x));
  if (open) return from(open, 1, 'open');
  if (item.report) return { rank: 1, why: 'report' };
  if (line.length > 1 && !isDone(line[1])) return from(line[1], 1, 'family');
  const always = line.find((x) => isAlways(x));
  if (always) return from(always, 2, 'always');
  return { rank: 3, why: 'fifo' };
}
export const itemRank = (item, opts) => itemPlace(item, opts).rank;

// The queued sessions in the order they will start, each once, at its best rank and earliest message. Children go with
// their parent: the line is made of families (a session and everything under it, by its oldest ancestor, root), each at
// its best member's rank. Families, then the sessions in one, go oldest first by when the session was made (createdOf,
// else when its message came); among Top priority families the one marked last goes first. top: the families the person
// put in place by hand (Move to top, a drag), by root, in their order, ahead of every rule.
export function queueOrder(items, opts = {}) {
  const { parentOf, createdOf = () => 0, topOf = () => 0 } = opts;
  const by = new Map();
  for (const it of items) {
    const p = itemPlace(it, opts), cur = by.get(it.id);
    if (!cur) by.set(it.id, { id: it.id, client: it.client, rank: p.rank, why: p.why, via: p.via, at: it.at });
    else { if (p.rank < cur.rank) Object.assign(cur, { rank: p.rank, why: p.why, via: p.via }); cur.at = Math.min(cur.at, it.at); }
  }
  const made = (x) => createdOf(x.id) || x.at;
  const fams = new Map();
  for (const x of by.values()) {
    const line = lineOf(x.id, parentOf); x.root = line[line.length - 1];
    const prio = x.rank === 0 ? Math.max(...line.map((y) => topOf(y) || 0)) : 0;
    const f = fams.get(x.root);
    if (!f) fams.set(x.root, { root: x.root, rank: x.rank, prio, made: createdOf(x.root) || made(x), at: x.at, list: [x] });
    else { f.list.push(x); f.rank = Math.min(f.rank, x.rank); f.prio = Math.max(f.prio, prio); f.made = Math.min(f.made, createdOf(x.root) || made(x)); f.at = Math.min(f.at, x.at); }
  }
  const top = opts.top || [], pos = (id) => { const i = top.indexOf(id); return i < 0 ? Infinity : i; };
  const order = [...fams.values()].sort((a, b) => (pos(a.root) - pos(b.root) || 0) || a.rank - b.rank || b.prio - a.prio || a.made - b.made || a.at - b.at);
  return order.flatMap((f) => f.list.sort((a, b) => a.rank - b.rank || made(a) - made(b) || a.at - b.at)
    .map((x) => (pos(f.root) < Infinity ? { ...x, top: true } : x)));
}

// The families in line, by root, first to start first: what Move to top and a drag reorder.
export const queueRoots = (order) => [...new Set(order.map((x) => x.root))];

// The person puts one family (by root) at place index (0 = first) in the line of families as shown. Returns the new
// hand-set list: everything from the top down to the one moved stays where the person sees it, so one moved to the top
// keeps those already placed under it, and one dropped lower holds the ones above it too.
export function placeAt(order, top = [], id, index = 0) {
  if (!order.includes(id)) return top.filter((x) => order.includes(x));
  const placed = order.filter((x) => x !== id && top.includes(x)).length; // they lead the line already
  const rest = order.filter((x) => x !== id), i = Math.max(0, Math.min(Math.round(index) || 0, rest.length));
  rest.splice(i, 0, id);
  return rest.slice(0, Math.max(i + 1, Math.min(placed + 1, rest.length)));
}

// Turning queue mode on while more sessions work than it allows: the ones whose turns stop so only limit keep working,
// lowest priority first out (the same order as the line). working: the ids holding a slot.
export function overLimit(working, limit, opts = {}) {
  if (!(limit >= 1) || working.length <= limit) return [];
  const order = queueOrder(working.map((id) => ({ id, at: 0 })), opts).map((x) => x.id);
  return order.slice(limit);
}

// Top priority takes a slot (#1628): with every slot full, the family (by root) whose Pause frees one, the last in line
// of those working. working: the ids holding a slot. protect: roots never picked (the Top priority families). canPause
// (root): false for one that cannot be paused here (waiting on the person, on a remote desk). placed(root): the person
// put it in place by hand (Move to top, a drag, Start now): picked only when nothing else can go. Returns a root or null.
export function pickToPause(working, { protect = [], canPause = () => true, placed = () => false, ...opts } = {}) {
  const roots = queueRoots(queueOrder(working.map((id) => ({ id, at: 0 })), opts)).reverse().filter((r) => !protect.includes(r) && canPause(r));
  return roots.find((r) => !placed(r)) || roots[0] || null;
}

// Top priority keeps its slot through a conversation (#1628): when a Top priority family stops working (its turn ended,
// or it waits on the person), its slot stays held for ms, so the person's reply, or a child's report, starts at once.
// holds: Top priority id -> when its hold runs out. tops: the Top priority sessions now. working: the ones whose family
// holds a slot now; was: the ones whose family held one at the last step, so a hold starts when that work ends. A
// family with a message waiting (claimed) takes its slot back: its hold ends. Returns the holds still running and the
// ones that ran out (expired), first to last.
export function stepHolds({ holds = {}, tops = [], working = new Set(), was = new Set(), claimed = new Set(), now = Date.now(), ms = 0 } = {}) {
  const next = {}, expired = [];
  for (const t of tops) {
    if (working.has(t) || claimed.has(t)) continue;
    const until = holds[t] || (was.has(t) ? now + ms : 0); // a hold of 0 runs out at once
    if (!until) continue;
    if (until <= now) expired.push(t); else next[t] = until;
  }
  return { holds: next, expired };
}

// Each queued session's place in line, from 1: the row's "queued #k".
export const queuePositions = (items, opts = {}) => new Map(queueOrder(items, opts).map((x, i) => [x.id, i + 1]));

// Should this message wait? Only when queue mode is on and it would start a turn. A session that already has messages
// waiting queues the new one behind them, so its messages keep their order; pumpQueue then decides at once whether a
// slot is free, in priority order, so a message that can start now does.
export function queueGate({ limit, session, waiting = false }) {
  if (limit === Infinity) return waiting ? 'queue' : 'send'; // turned off with some still queued: they go first, in order
  if (!startsTurn(session)) return 'send';
  return 'queue';
}

// Which queued sessions to start now. sessions: id -> live session (or missing when it is not live: it is started
// again to take its message, so it needs a slot). A queued session that started a turn by itself meanwhile (a
// background command ended) gets its messages at once without taking a slot, since it is working anyway.
export function nextToStart(items, { limit, sessions = new Map(), paused = false, ...opts } = {}) {
  if (paused || !items.length) return [];
  let free = limit - [...sessions.values()].filter(holdsSlot).length;
  const out = [];
  for (const x of queueOrder(items, opts)) {
    const s = sessions.get(x.id);
    if (s && !startsTurn(s)) { out.push(x.id); continue; }
    if (free <= 0) continue;
    out.push(x.id); free--;
  }
  return out;
}

// One message to queue: what sendToSession was given, with who it is for and when it came.
export function queueItem(s, msg, at = Date.now()) {
  const { text = '', attachments = [], context = '', system = false, from = '', byPerson = false, report = false, news = '', reported = [] } = msg;
  return { id: s.id, client: s.client, at, person: (!system && !from) || !!byPerson, text, attachments, context, system, from, byPerson, report, news, reported };
}

// The note in the chat when a message waits, and the line the row's tag explains.
export const queuedNote = ({ working, limit, onBattery }) =>
  `Queued: ${working} session${working === 1 ? '' : 's'} working, the most queue mode allows ${onBattery ? 'on battery' : 'plugged in'} (${limit}). It starts when one finishes. Queue in the top bar shows the line, and Queue mode's switch and limits`;

// The event-log detail when queue mode releases a session's held messages (#1714): how long the first one waited, as
// key=value pairs a script can split, then in words. items: its messages; why: its place's rule (itemPlace); limit:
// queue mode's limit in force (Infinity: it was turned off); working: the sessions holding a slot as it starts.
// "waited=190s messages=2 why=fifo limit=4 working=3 · 2 messages waited 3 min 10 s"
export function releaseDetail(items, { now = Date.now(), why = '', limit = Infinity, working = 0, how = '' } = {}) {
  const first = Math.min(...items.map((x) => Number(x.at) || now)), sec = Math.max(0, Math.round((now - first) / 1000));
  const words = sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}`;
  return [`waited=${sec}s`, `messages=${items.length}`, `why=${why || '?'}`, `limit=${limit === Infinity ? 'none' : limit}`, `working=${working}`].join(' ') +
    ` · ${items.length} message${items.length === 1 ? '' : 's'} waited ${words}${how ? `, ${how}` : ''}`;
}
