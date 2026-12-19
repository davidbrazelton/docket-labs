// Tests for queue.mjs, the rules of queue mode (#1064). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUEUE_DEFAULTS, queueSettings, queueLimit, holdsSlot, startsTurn, itemRank, itemPlace, lineOf, placeAt, overLimit, pickToPause, stepHolds, queueRoots, queueOrder, queuePositions, queueGate, nextToStart, queueItem, queuedNote } from '../queue.mjs';

const sess = (id, status, more = {}) => ({ id, client: 'acme', status, ...more });
const live = (...list) => new Map(list.map((s) => [s.id, s]));
const item = (id, at, more = {}) => ({ id, client: 'acme', at, person: false, ...more });

test('off by default, 3 on battery and 6 plugged in; limits are whole numbers from 1 to 50', () => {
  assert.deepEqual(queueSettings(undefined), QUEUE_DEFAULTS);
  assert.deepEqual(QUEUE_DEFAULTS, { on: false, battery: 3, plugged: 6, autoBattery: false, batteryUser: false, holdMin: 10 });
  assert.deepEqual(queueSettings({ on: 1, battery: '3', plugged: 0 }), { on: true, battery: 3, plugged: 6, autoBattery: false, batteryUser: false, holdMin: 10 });
  assert.deepEqual(queueSettings({ on: true, battery: 2.4, plugged: 999, autoBattery: 1, batteryUser: true }), { on: true, battery: 2, plugged: 50, autoBattery: true, batteryUser: true, holdMin: 10 });
  assert.deepEqual(queueSettings({ battery: 'x', plugged: -1 }), QUEUE_DEFAULTS);
});

test('the limit follows the battery, is endless while off, and a load cap lowers it', () => {
  const cfg = { on: true, battery: 2, plugged: 6, batteryUser: true };
  assert.equal(queueLimit({ ...cfg, on: false }, { onBattery: true }), Infinity);
  assert.equal(queueLimit(cfg, { onBattery: true }), 2);
  assert.equal(queueLimit(cfg, { onBattery: false }), 6);
  assert.equal(queueLimit(cfg, { onBattery: null }), 6, 'not known yet counts as plugged in');
  assert.equal(queueLimit(cfg, { onBattery: false, cap: 3 }), 3);
  assert.equal(queueLimit(cfg, { onBattery: true, cap: 4 }), 2, 'a cap never raises the limit');
  assert.equal(queueLimit(cfg, { onBattery: false, cap: 0 }), 6, 'a cap of 0 means none');
});

test('battery default is 3, Best power efficiency lowers it to 1, a limit the person set wins', () => {
  const cfg = { on: true };
  assert.equal(queueLimit(cfg, { onBattery: true }), 3, 'default on battery');
  assert.equal(queueLimit(cfg, { onBattery: true, powerMode: 'balanced' }), 3);
  assert.equal(queueLimit(cfg, { onBattery: true, powerMode: 'efficiency' }), 1, 'battery with efficiency');
  assert.equal(queueLimit({ ...cfg, battery: 4, batteryUser: true }, { onBattery: true, powerMode: 'efficiency' }), 4, 'a user-set limit wins');
  assert.equal(queueLimit(cfg, { onBattery: false, powerMode: 'efficiency' }), 6, 'plugged in stays at 6');
});

test('a stored battery limit the person never changed follows the default; one they changed is kept', () => {
  const old = { on: true, battery: 1 }; // saved before batteryUser existed, e.g. only to turn queue mode on
  assert.equal(queueSettings(old).battery, 3);
  assert.equal(queueLimit(old, { onBattery: true }), 3);
  assert.equal(queueLimit(old, { onBattery: true, powerMode: 'efficiency' }), 1);
  const mine = { on: true, battery: 5, batteryUser: true };
  assert.deepEqual(queueSettings(queueSettings(mine)), { on: true, battery: 5, plugged: 6, autoBattery: false, batteryUser: true, holdMin: 10 }, 'survives a save and reload');
  assert.equal(queueLimit(mine, { onBattery: true, powerMode: 'efficiency' }), 5);
});

test('only a turn really working holds a slot', () => {
  assert.equal(holdsSlot(sess('a', 'running')), true);
  assert.equal(holdsSlot(sess('a', 'requires_action')), false, 'a permission prompt or a question form waits on the person');
  assert.equal(holdsSlot(sess('a', 'running', { inWait: 1 })), false, 'inside a wait_until call');
  assert.equal(holdsSlot(sess('a', 'idle', { heldTurn: true })), false, 'background commands after the turn ended');
  assert.equal(holdsSlot(sess('a', 'idle')), false, 'between turns, waiting on its children');
  assert.equal(holdsSlot(sess('a', 'starting')), false, 'a process starting with no message yet');
  assert.equal(holdsSlot(sess('a', 'ended')), false);
});

test('a message starts a turn unless the session is already in one', () => {
  assert.equal(startsTurn(sess('a', 'idle')), true);
  assert.equal(startsTurn(sess('a', 'starting')), true);
  assert.equal(startsTurn(sess('a', 'ended')), true);
  assert.equal(startsTurn(sess('a', 'idle', { resting: true })), true);
  assert.equal(startsTurn(sess('a', 'running')), false);
  assert.equal(startsTurn(sess('a', 'requires_action')), false);
});

test('the gate holds only a turn about to start, and only while queue mode is on', () => {
  assert.equal(queueGate({ limit: Infinity, session: sess('a', 'idle') }), 'send');
  assert.equal(queueGate({ limit: 2, session: sess('a', 'running') }), 'send', 'joins the turn it has');
  assert.equal(queueGate({ limit: 2, session: sess('a', 'requires_action') }), 'send');
  assert.equal(queueGate({ limit: 2, session: sess('a', 'idle') }), 'queue');
  assert.equal(queueGate({ limit: Infinity, session: sess('a', 'idle'), waiting: true }), 'queue', 'behind its own messages still waiting');
});

test('priority: Top priority, then typed, open or a report, then always run, then the rest', () => {
  const isOpen = (id) => id === 'open', isAlways = (id) => id === 'vip', topOf = (id) => (id === 'boss' ? 5 : 0);
  const o = { isOpen, isAlways, topOf };
  assert.equal(itemRank(item('boss', 1), o), 0);
  assert.equal(itemRank(item('boss', 1, { person: true }), o), 0);
  assert.equal(itemRank(item('x', 1, { person: true }), o), 1);
  assert.equal(itemRank(item('open', 1), o), 1);
  assert.equal(itemRank(item('vip', 1), o), 2);
  assert.equal(itemRank(item('x', 1, { report: true }), o), 1);
  assert.equal(itemRank(item('x', 1), o), 3);
  const items = [item('old', 1), item('vip', 5), item('newer', 3), item('typed', 9, { person: true }), item('open', 8), item('boss', 10)];
  assert.deepEqual(queueOrder(items, o).map((x) => x.id), ['boss', 'open', 'typed', 'vip', 'old', 'newer']);
  assert.deepEqual([...queuePositions(items, o)], [['boss', 1], ['open', 2], ['typed', 3], ['vip', 4], ['old', 5], ['newer', 6]]);
});

test('a session with several messages waiting is in line once, at its best rank and earliest time', () => {
  const items = [item('a', 1), item('b', 2), item('b', 7, { person: true }), item('a', 9)];
  assert.deepEqual(queueOrder(items).map((x) => [x.id, x.rank, x.at]), [['b', 1, 2], ['a', 3, 1]]);
});

test('the rest go oldest session first, by when it was made, not when its message came', () => {
  const made = { young: 300, old: 100, mid: 200 };
  const items = [item('young', 1), item('old', 5), item('mid', 3)];
  assert.deepEqual(queueOrder(items, { createdOf: (id) => made[id] || 0 }).map((x) => x.id), ['old', 'mid', 'young']);
  assert.deepEqual(queueOrder(items).map((x) => x.id), ['young', 'mid', 'old'], 'not known: by its message');
});

// A family: lead > kid > grandkid; stranger is unrelated.
const tree = { kid: 'lead', grandkid: 'kid', kid2: 'lead', loop1: 'loop2', loop2: 'loop1' };
const parentOf = (id) => tree[id] || null;

test('a session and its ancestors, nearest first; a loop in the links stops', () => {
  assert.deepEqual(lineOf('grandkid', parentOf), ['grandkid', 'kid', 'lead']);
  assert.deepEqual(lineOf('stranger', parentOf), ['stranger']);
  assert.deepEqual(lineOf('loop1', parentOf), ['loop1', 'loop2']);
  assert.deepEqual(lineOf('x'), ['x'], 'no parentOf: itself only');
});

test('families: a child takes the rank of its best ancestor, and says which one', () => {
  const open = { parentOf, isOpen: (id) => id === 'lead' };
  assert.deepEqual(itemPlace(item('grandkid', 1), open), { rank: 1, why: 'open', via: 'lead' });
  assert.deepEqual(itemPlace(item('lead', 1), open), { rank: 1, why: 'open' });
  const always = { parentOf, isAlways: (id) => id === 'lead' };
  assert.deepEqual(itemPlace(item('kid', 1), always), { rank: 1, why: 'family', via: 'lead' }, 'a child of a parent not done is family work');
  assert.deepEqual(itemPlace(item('grandkid', 1), {}), { rank: 3, why: 'fifo' }, 'no parentOf: no family');
  assert.deepEqual(itemPlace(item('grandkid', 1), { parentOf }), { rank: 1, why: 'family', via: 'kid' });
  assert.deepEqual(itemPlace(item('kid', 1, { report: true }), always), { rank: 1, why: 'report' }, 'a report outranks Always run');
  assert.deepEqual(itemPlace(item('stranger', 1), always), { rank: 3, why: 'fifo' });
  assert.deepEqual(itemPlace(item('kid', 1), { ...always, isDone: (id) => id === 'lead' }), { rank: 2, why: 'always', via: 'lead' }, 'its parent done: no longer family work');
  assert.deepEqual(itemPlace(item('grandkid', 1, { person: true }), { parentOf, topOf: (id) => (id === 'lead' ? 1 : 0) }), { rank: 0, why: 'priority', via: 'lead' });
  // The open parent pulls its children ahead of an older unrelated session and of an Always run stranger.
  const items = [item('stranger', 1), item('vip', 2), item('grandkid', 5), item('kid', 6)];
  const opts = { parentOf, isOpen: (id) => id === 'lead', isAlways: (id) => id === 'vip' };
  assert.deepEqual(queueOrder(items, opts).map((x) => x.id), ['grandkid', 'kid', 'vip', 'stranger']);
  assert.deepEqual(nextToStart(items, { limit: 1, sessions: new Map(), ...opts }), ['grandkid']);
});

test('children go with their parent: a family stays together in line, by its oldest member', () => {
  const made = { lead: 100, kid: 400, kid2: 500, stranger: 200, later: 300 };
  const opts = { parentOf, createdOf: (id) => made[id] || 0 };
  // The children were made after the stranger, but their parent before it: the family goes first, together.
  const items = [item('stranger', 1), item('kid2', 2), item('later', 3), item('kid', 4)];
  const order = queueOrder(items, opts);
  assert.deepEqual(order.map((x) => x.id), ['kid', 'kid2', 'stranger', 'later']);
  assert.deepEqual(order.map((x) => x.root), ['lead', 'lead', 'stranger', 'later']);
  assert.deepEqual(queueRoots(order), ['lead', 'stranger', 'later']);
  // Children take priority until their parent is done: ahead of an older session typed to, which is the same rank.
  const older = { ...opts, createdOf: (id) => ({ ...made, lead: 250, later: 120 })[id] };
  const typed = [item('stranger', 1, { person: true }), item('kid2', 2), item('later', 3), item('kid', 4)];
  assert.deepEqual(queueOrder(typed, older).map((x) => [x.id, x.why]), [['stranger', 'person'], ['kid', 'family'], ['kid2', 'family'], ['later', 'fifo']], 'the older session first, then the family, before the rest');
  assert.deepEqual(queueOrder(typed, { ...older, isDone: (id) => id === 'lead' }).map((x) => x.id), ['stranger', 'later', 'kid', 'kid2'], 'the parent done: its children wait their turn as the rest do');
  // One of them typed to, once the parent is done: the whole family moves up with it, the other child right behind.
  const done = { ...opts, isDone: (id) => id === 'lead', createdOf: (id) => ({ ...made, stranger: 50 })[id] };
  const typed2 = [item('stranger', 1), item('kid2', 2, { person: true }), item('later', 3), item('kid', 4)];
  assert.deepEqual(queueOrder(typed2, done).map((x) => x.id), ['kid2', 'kid', 'stranger', 'later']);
});

test('Top priority: its family first, the one marked last ahead of earlier ones, children made later too', () => {
  const marked = { lead: 10, b: 20 };
  const opts = { parentOf, topOf: (id) => marked[id] || 0, createdOf: () => 0 };
  const items = [item('stranger', 1, { person: true }), item('b', 2), item('grandkid', 3), item('kid2', 4)];
  assert.deepEqual(queueOrder(items, opts).map((x) => [x.id, x.why]), [['b', 'priority'], ['grandkid', 'priority'], ['kid2', 'priority'], ['stranger', 'person']]);
  // the limit still holds: one slot, one of them starts
  assert.deepEqual(nextToStart(items, { limit: 1, sessions: new Map(), ...opts }), ['b']);
});

test("a child's report wakes its parent ahead of unrelated sessions waiting longer", () => {
  const items = [item('stranger', 1), item('other', 2), item('lead', 9, { report: true, system: true })];
  assert.deepEqual(queueOrder(items, { parentOf }).map((x) => [x.id, x.why]), [['lead', 'report'], ['stranger', 'fifo'], ['other', 'fifo']]);
  assert.deepEqual(nextToStart(items, { limit: 1, sessions: new Map(), parentOf }), ['lead']);
});

test('placed by hand: ahead of every rule, in the order the person set, a family as one', () => {
  const items = [item('a', 1, { person: true }), item('b', 2), item('c', 3), item('d', 4)];
  assert.deepEqual(queueOrder(items, { top: ['d'] }).map((x) => [x.id, !!x.top]), [['d', true], ['a', false], ['b', false], ['c', false]]);
  assert.deepEqual(queueOrder(items, { top: ['c', 'gone', 'b'] }).map((x) => x.id), ['c', 'b', 'a', 'd'], 'one no longer waiting is skipped');
  assert.deepEqual(nextToStart(items, { limit: 1, sessions: new Map(), top: ['d'] }), ['d']);
  const fam = [item('stranger', 1, { person: true }), item('kid', 2), item('kid2', 3)];
  assert.deepEqual(queueOrder(fam, { parentOf, top: ['lead'] }).map((x) => [x.id, !!x.top]), [['kid', true], ['kid2', true], ['stranger', false]], 'placed by its root');
});

test('Move to top and drag: what is above the moved one keeps its place', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(placeAt(order, [], 'd', 0), ['d'], 'move to top');
  assert.deepEqual(placeAt(['d', 'a', 'b', 'c', 'e'], ['d'], 'c', 0), ['c', 'd'], 'a second move to top keeps the first under it');
  assert.deepEqual(placeAt(order, [], 'a', 2), ['b', 'c', 'a'], 'dragged down: the rows above it are held too');
  assert.deepEqual(placeAt(['c', 'd', 'a', 'b'], ['c', 'd'], 'b', 1), ['c', 'b', 'd'], 'dropped among the placed ones');
  assert.deepEqual(placeAt(order, ['a'], 'zz', 0), ['a'], 'not waiting: nothing changes');
  assert.deepEqual(placeAt(order, ['a'], 'b', 99), ['a', 'c', 'd', 'e', 'b'], 'past the end: to the bottom');
  const items = order.map((id, i) => item(id, i));
  const top = placeAt(order, [], 'e', 1);
  assert.deepEqual(queueOrder(items, { top }).map((x) => x.id), ['a', 'e', 'b', 'c', 'd']);
});

test('queue mode turned on over the limit: the lowest in line stop, so limit keep working', () => {
  const made = { lead: 100, kid: 400, stranger: 200, later: 300 };
  const opts = { parentOf, createdOf: (id) => made[id] || 0, isAlways: (id) => id === 'later' };
  assert.deepEqual(overLimit(['stranger', 'kid', 'later'], 2, opts), ['stranger'], 'Always run and the oldest family keep going');
  assert.deepEqual(overLimit(['stranger', 'kid'], 2, opts), [], 'within the limit: nothing stops');
  assert.deepEqual(overLimit(['a', 'b'], Infinity, opts), [], 'queue mode off');
  assert.deepEqual(overLimit(['stranger', 'kid', 'later'], 1, { ...opts, topOf: (id) => (id === 'lead' ? 1 : 0) }), ['later', 'stranger'], 'Top priority keeps its child working');
});

test('starts as many as there are free slots, in priority order', () => {
  const sessions = live(sess('w1', 'running'), sess('q1', 'idle'), sess('q2', 'idle'), sess('q3', 'idle'));
  const items = [item('q1', 1), item('q2', 2), item('q3', 3)];
  assert.deepEqual(nextToStart(items, { limit: 2, sessions }), ['q1']);
  assert.deepEqual(nextToStart(items, { limit: 1, sessions }), []);
  assert.deepEqual(nextToStart(items, { limit: 6, sessions }), ['q1', 'q2', 'q3'], 'plugged back in: the higher limit starts more');
  assert.deepEqual(nextToStart(items, { limit: Infinity, sessions }), ['q1', 'q2', 'q3'], 'turned off: everything goes');
});

test('nothing starts while paused (Pause all), and a resting queued session is started again when its turn comes', () => {
  const sessions = live(sess('q1', 'idle', { resting: true }));
  assert.deepEqual(nextToStart([item('q1', 1)], { limit: 2, sessions, paused: true }), []);
  assert.deepEqual(nextToStart([item('q1', 1)], { limit: 2, sessions }), ['q1']);
  assert.deepEqual(nextToStart([item('gone', 1)], { limit: 1, sessions: new Map() }), ['gone'], 'not live: brought back to take its message');
});

test('a queued session that started a turn by itself takes its messages at once, without a slot', () => {
  const sessions = live(sess('w1', 'running'), sess('q1', 'running'), sess('q2', 'idle'));
  assert.deepEqual(nextToStart([item('q1', 1), item('q2', 2)], { limit: 2, sessions }), ['q1'], 'q1 already counts as working, so q2 waits');
});

test('no deadlock: a parent and the child it waits on never block each other', () => {
  // Limit 1. The parent is working and starts a child: the child's brief waits.
  const parent = sess('parent', 'running'), child = sess('child', 'starting');
  const sessions = live(parent, child), items = [item('child', 1)];
  assert.equal(queueGate({ limit: 1, session: child }), 'queue');
  assert.deepEqual(nextToStart(items, { limit: 1, sessions }), []);
  // The parent waits on its child with wait_until: it frees its slot, so the child starts.
  parent.inWait = 1;
  assert.deepEqual(nextToStart(items, { limit: 1, sessions }), ['child']);
  // Or the parent ends its turn to wait for the child's report.
  parent.inWait = 0; parent.status = 'idle';
  assert.deepEqual(nextToStart(items, { limit: 1, sessions }), ['child']);
  // Or the parent stops on a permission prompt or a question form for the person.
  parent.status = 'requires_action';
  assert.deepEqual(nextToStart(items, { limit: 1, sessions }), ['child']);
  // The child works, then reports back: its turn has ended, so the parent's report starts.
  parent.status = 'idle'; child.status = 'running';
  assert.deepEqual(nextToStart([item('parent', 2, { report: true })], { limit: 1, sessions }), []);
  child.status = 'idle';
  assert.deepEqual(nextToStart([item('parent', 2, { report: true })], { limit: 1, sessions }), ['parent']);
  // A child waiting on the person mid-turn holds nothing either, so its parent can take a report from a sibling.
  child.status = 'requires_action';
  assert.deepEqual(nextToStart([item('parent', 3)], { limit: 1, sessions }), ['parent']);
});

test('an item keeps what sendToSession was given; typed and pressed count as the person', () => {
  const s = { id: 'a', client: 'acme' };
  assert.equal(queueItem(s, { text: 'hi' }, 5).person, true);
  assert.equal(queueItem(s, { text: '', system: true, byPerson: true }).person, true);
  assert.equal(queueItem(s, { text: 'report', system: true, report: true }).person, false);
  assert.equal(queueItem(s, { text: 'brief', from: 'brief' }).person, false);
  assert.equal(queueItem(s, { text: 'note', from: 'session' }).person, false);
  const it = queueItem(s, { text: 't', context: 'c', news: 'n', reported: ['k'] }, 7);
  assert.deepEqual({ id: it.id, at: it.at, context: it.context, news: it.news, reported: it.reported }, { id: 'a', at: 7, context: 'c', news: 'n', reported: ['k'] });
});

test('the chat note says why it waits and where to change it', () => {
  assert.match(queuedNote({ working: 2, limit: 2, onBattery: true }), /2 sessions working.*on battery \(2\)/);
  assert.match(queuedNote({ working: 1, limit: 1, onBattery: false }), /1 session working.*plugged in \(1\).*Queue mode/);
});

test('Top priority takes a slot: the family last in line of those working is paused (#1628)', () => {
  const made = { a: 100, b: 200, c: 300, kid: 400 }, par = { kid: 'a' };
  const opts = { parentOf: (id) => par[id] || null, createdOf: (id) => made[id] || 0 };
  assert.equal(pickToPause(['a', 'b', 'c'], opts), 'c', 'the newest family is last in line');
  assert.equal(pickToPause(['kid', 'b'], opts), 'b', 'a child goes as its family, by its root');
  assert.equal(pickToPause(['kid', 'b', 'c'], { ...opts, protect: ['a', 'c'] }), 'b', 'never a Top priority family');
  assert.equal(pickToPause(['a', 'b', 'c'], { ...opts, canPause: (r) => r !== 'c' }), 'b', 'never one waiting on the person');
  assert.equal(pickToPause(['a', 'b', 'c'], { ...opts, placed: (r) => r === 'c' }), 'b', 'one placed by hand goes last');
  assert.equal(pickToPause(['c'], { ...opts, placed: () => true }), 'c', 'placed by hand, when nothing else can go');
  assert.equal(pickToPause(['a'], { ...opts, protect: ['a'] }), null, 'nothing can go');
  assert.equal(pickToPause(['a', 'c'], { ...opts, isAlways: (id) => id === 'c' }), 'a', 'Always run stays ahead, as in the line');
});

test('a family paused for Top priority comes back right after Top priority (#1628)', () => {
  const opts = { topOf: (id) => (id === 't' ? 5 : 0) };
  assert.deepEqual(itemPlace({ id: 'p', resume: true }, opts), { rank: 0.5, why: 'resume' });
  assert.deepEqual(queueOrder([item('x', 1, { person: true }), { ...item('p', 3), resume: true }, item('t', 4)], opts).map((x) => x.id), ['t', 'p', 'x'], 'ahead of what the person typed');
});

test('Top priority keeps its slot for a while after its turn ends, so a reply starts at once (#1628)', () => {
  const ms = 600_000;
  assert.deepEqual(queueSettings({ holdMin: 0 }).holdMin, 0, 'no hold');
  assert.deepEqual(queueSettings({ holdMin: 500 }).holdMin, 120);
  assert.deepEqual(queueSettings({ holdMin: 'x' }).holdMin, 10);
  let r = stepHolds({ tops: ['t'], working: new Set(['t']), now: 0, ms });
  assert.deepEqual(r, { holds: {}, expired: [] }, 'working: it holds its slot itself');
  r = stepHolds({ tops: ['t'], was: new Set(['t']), now: 1000, ms });
  assert.deepEqual(r.holds, { t: 601_000 }, 'its turn ended: the hold starts');
  assert.deepEqual(stepHolds({ holds: r.holds, tops: ['t'], now: 300_000, ms }).holds, { t: 601_000 }, 'the hold lasts');
  assert.deepEqual(stepHolds({ holds: r.holds, tops: ['t'], claimed: new Set(['t']), now: 300_000, ms }).holds, {}, 'a reply takes the slot back');
  assert.deepEqual(stepHolds({ holds: r.holds, tops: ['t'], working: new Set(['t']), now: 300_000, ms }).holds, {}, 'working again');
  assert.deepEqual(stepHolds({ holds: r.holds, tops: ['t'], now: 601_000, ms }), { holds: {}, expired: ['t'] }, 'ran out');
  assert.deepEqual(stepHolds({ holds: r.holds, tops: [], now: 2000, ms }).holds, {}, 'no longer Top priority');
  assert.deepEqual(stepHolds({ tops: ['t'], now: 1000, ms }).holds, {}, 'never worked since: nothing to hold');
  assert.deepEqual(stepHolds({ tops: ['t'], was: new Set(['t']), now: 1000, ms: 0 }), { holds: {}, expired: ['t'] }, 'hold set to 0 minutes: runs out at once');
});

// #1714: a release says how long its messages waited.
import { releaseDetail } from '../queue.mjs';
test('a release logs how long the first message waited, with the rule, limit and sessions working', () => {
  const now = 1_800_000_000_000;
  assert.equal(releaseDetail([item('a', now - 190_000), item('a', now - 5_000)], { now, why: 'fifo', limit: 4, working: 3 }),
    'waited=190s messages=2 why=fifo limit=4 working=3 · 2 messages waited 3 min 10 s');
  assert.equal(releaseDetail([item('a', now - 42_000)], { now, why: 'person', limit: Infinity, working: 0, how: 'past the limit' }),
    'waited=42s messages=1 why=person limit=none working=0 · 1 message waited 42 s, past the limit');
  assert.match(releaseDetail([item('a', now - 120_000)], { now }), /waited=120s .* waited 2 min$/);
});
