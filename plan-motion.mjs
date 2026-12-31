// Keeping plans moving (#889): whether an open plan is moving, waiting on the user, stalled or paused, which of its
// claimed tasks were left by a session that stopped, and when Docket nudges its coordinator. Kept apart from the
// server so it can be tested; server.mjs gathers where each session stands and does the waking.
import { readyTasks, sessionReady, planOpen, whyNoneReady, decisionSettled } from './plans.mjs';

// A holder that finished its turn, asks nothing and has done nothing for this long has left its task.
export const ORPHAN_IDLE_MS = 10 * 60000;
// A coordinator's turn has been over this long before Docket checks it: a session it started at the end of the turn
// claims its task within its first steps, so a task still open after this has no session.
export const NUDGE_GRACE_MS = 90000;
// How often the server looks.
export const MOTION_TICK_MS = 30000;
// A coordinator that lets a nudge pass with the plan unchanged is nudged again after the next of these waits (#1431);
// after the last one Docket stops nudging and the plan shows stalled, with the reason.
export const NUDGE_AGAIN_MS = [2, 10, 30].map((m) => m * 60000);
// A question the coordinator asked that has been open this long shows the plan as stalled on it, not just waiting.
export const QUESTION_STALE_MS = 60 * 60000;

// Where a session stands, as the server sees it (look): 'working' (in a turn, or its background jobs run), 'waiting'
// (it asked the user something, or a form or permission ask is open), 'done' (its turn is over, nothing asked), or
// 'stopped' (closed, archived, deleted, or not running in Docket). idleMs: how long since it last did anything.
// why: for 'stopped', in a few words ('it was closed', 'it is not running').
export const standing = (look, id) => (id && look(id)) || { st: 'stopped', idleMs: Infinity, why: 'Docket does not know it' };

const mins = (ms) => Math.max(1, Math.round(ms / 60000));

// Claimed or sent-back tasks whose session is no longer working on them. kind: 'stopped' (closed, archived, not
// running), 'idle' (its turn ended ORPHAN_IDLE_MS or more ago, asking nothing) or 'waiting' (it waits on the user in its
// own chat: reported as that, not as stopped). key: the same task, holder and kind give the same key, so each is told once.
export function orphanTasks(plan, look, { idleMs = ORPHAN_IDLE_MS } = {}) {
  const out = [];
  for (const t of plan.tasks) {
    if (!['claimed', 'sent_back'].includes(t.state) || !t.holder) continue;
    const h = standing(look, t.holder);
    const kind = h.st === 'stopped' ? 'stopped' : h.st === 'waiting' ? 'waiting' : h.st === 'done' && h.idleMs >= idleMs ? 'idle' : '';
    if (kind) out.push({ task: t, kind, key: `${t.id}|${t.holder}|${kind}`, why: h.why || '', idleMs: h.idleMs });
  }
  return out;
}

// Whether the coordinator's last turn left the user something to answer: it is waiting (a form, a permission ask, a
// reply ending on a question), or Docket saw its last turn ask the user (asked: a numbered question, mark_turn
// "question"), and it is not working again since.
const coordAsks = (coord) => !!coord && coord.st !== 'working' && coord.st !== 'stopped' && (coord.st === 'waiting' || !!coord.asked);
// A decision still waiting on the user: one of the plan's numbered decisions, not settled (decisionSettled, #990) and
// not dropped.
export const openDecision = (t) => !!t.q && !decisionSettled(t) && t.state !== 'dropped';

// What the user does next in a plan (#993), in order, for the "Next for you" block and the motion line, so the two
// always agree. items: { kind, id, q, title, session } where kind is 'coord' (its coordinator asked something in its
// chat), 'decision' (an open numbered decision, answered in the coordinator's chat), 'step' (the user's own step, due
// now) or 'answer' (a task whose session waits on the user's answer); session: the chat to answer in, '' for none.
// outside: open tasks waiting on someone outside Docket, as { id, waitsOn }.
export function planNext({ plan, look, coord = null }) {
  const items = [], open = plan.tasks.filter((t) => t.state !== 'done' && t.state !== 'dropped');
  const co = plan.coordinator || '';
  if (coordAsks(coord)) items.push({ kind: 'coord', id: '', q: 0, title: '', session: co });
  const decs = plan.tasks.filter(openDecision).sort((a, b) => a.q - b.q);
  for (const t of decs) items.push({ kind: 'decision', id: t.id, q: t.q, title: t.title, session: co });
  for (const t of readyTasks(plan).filter((t) => t.forUser && !t.q)) items.push({ kind: 'step', id: t.id, q: 0, title: t.title, session: t.holder || co });
  for (const t of open) {
    if (t.q && openDecision(t)) continue;
    if (t.state === 'waiting_on_user' || (t.holder && standing(look, t.holder).st === 'waiting')) items.push({ kind: 'answer', id: t.id, q: 0, title: t.title, session: t.holder || co });
  }
  const outside = open.filter((t) => t.state === 'waiting_outside').map((t) => ({ id: t.id, waitsOn: t.waitsOn || '' }));
  return { items, outside };
}
// The motion line's words for what is due, from planNext's items.
function dueWords(items) {
  const of = (k) => items.filter((i) => i.kind === k), ids = (l) => l.map((i) => i.id).join(', '), many = (l) => l.length > 1;
  const decs = of('decision'), steps = of('step'), asking = of('answer');
  return [
    of('coord').length && 'its coordinator asked you something',
    decs.length && `decision${many(decs) ? 's' : ''} ${decs.map((i) => `Q${i.q}`).join(', ')} ${many(decs) ? 'wait' : 'waits'} on you`,
    steps.length && `your step${many(steps) ? 's' : ''} ${ids(steps)} ${many(steps) ? 'are' : 'is'} due`,
    asking.length && `${ids(asking)} ${many(asking) ? 'wait' : 'waits'} on your answer`,
  ].filter(Boolean);
}

// A time of day for a stall's "since": the clock alone today, with the date before that. A fixed time, not minutes ago,
// so the line stays the same while nothing changes.
export function sinceWords(t, now = Date.now()) {
  const d = new Date(t), hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
}

// Whether a plan has stalled in a way nudging does not fix (#1431), for the motion line and the plan's row: kind
// 'nudges' (Docket nudged its coordinator to the limit, NUDGE_AGAIN_MS, and the plan did not change) or 'question'
// (a question the coordinator asked has been open QUESTION_STALE_MS or longer), with since (ms) and why (a line).
// null when neither. memo: what the nudges saw (nudgeFor's last); coord.openQ: its open questions, [{ q, at }].
export function planStall({ plan, look, coord = null, memo = null, now = Date.now(), staleMs = QUESTION_STALE_MS, when = sinceWords }) {
  if (!planOpen(plan)) return null;
  const oldQ = coord && coord.st !== 'working' && (coord.openQ || []).filter((x) => x.at && now - x.at >= staleMs).sort((a, b) => a.at - b.at)[0];
  if (oldQ) return { kind: 'question', since: oldQ.at, why: `waiting on Q${oldQ.q} since ${when(oldQ.at, now)}: answer it in its coordinator's chat, or tell the coordinator it no longer matters` };
  if (!memo?.gaveUp || memo.sig !== planSig(plan)) return null;
  const free = sessionReady(plan), left = orphanTasks(plan, look, { idleMs: 0 }).filter((o) => o.kind !== 'waiting');
  const review = inReview(plan);
  const what = [free.length && `${free.map((t) => t.id).join(', ')} free to start`, review.length && `${review.map((t) => t.id).join(', ')} waiting for review`, ...left.map((o) => `${o.task.id}'s session ${o.kind === 'stopped' ? 'stopped' : 'went idle'}`)].filter(Boolean);
  if (!what.length) return null;
  return { kind: 'nudges', since: memo.since, why: `${what.join('; ')} since ${when(memo.since, now)}, and its coordinator did not act on ${memo.n} nudge${memo.n === 1 ? '' : 's'}: look in its chat` };
}

// The plan's state for the user: 'paused', 'waiting' (on you), 'moving' or 'stalled', with a line saying why.
// null for a plan with nothing left to do. coord: the coordinator's standing ({ st }), or null when it has none.
// paused: 'plan' (Pause plan), 'docket' (Pause all) or ''. memo: what the nudges saw, for planStall.
export function planMotion({ plan, look, coord = null, paused = '', memo = null, now = Date.now() }) {
  if (!planOpen(plan)) return null;
  if (paused === 'plan') return { state: 'paused', why: 'Paused with Pause plan: Docket does not nudge its coordinator or wake it for freed tasks until you press Resume plan.' };
  if (paused === 'docket') return { state: 'paused', why: 'Docket is paused (Pause all).' };
  const stall = planStall({ plan, look, coord, memo, now });
  if (stall) {
    // what else waits on the user, without the question the stall already names
    const also = dueWords(planNext({ plan, look, coord }).items.filter((i) => stall.kind !== 'question' || i.kind !== 'coord'));
    return { state: 'stalled', why: cap(`${stall.why}${also.length ? `. Also ${also.join('; ')}` : ''}.`), stall };
  }
  const open = plan.tasks.filter((t) => t.state !== 'done' && t.state !== 'dropped');
  const free = readyTasks(plan).filter((t) => !t.forUser);
  const holders = [...new Set(open.filter((t) => t.holder).map((t) => t.holder))];
  const working = holders.filter((id) => standing(look, id).st === 'working');
  const running = working.length ? `${working.length === 1 ? '1 session' : `${working.length} sessions`} working` : '';
  const coordWorks = coord?.st === 'working';
  // waiting on you: what planNext lists (the coordinator asked, open decisions, your steps, a task asking you)
  const due = dueWords(planNext({ plan, look, coord }).items);
  if (due.length) return { state: 'waiting', why: cap(`${due.join('; ')}${running ? `. Also ${running}` : ''}.`) };
  if (working.length || coordWorks) return { state: 'moving', why: cap(`${[running, coordWorks && 'its coordinator is working'].filter(Boolean).join('; ')}.`) };
  // stalled: nothing running and nothing waits on the user, yet work is open
  const left = orphanTasks(plan, look, { idleMs: 0 }).filter((o) => o.kind !== 'waiting');
  const reasons = [
    free.length && `${free.map((t) => t.id).join(', ')} ${free.length > 1 ? 'are' : 'is'} free to start but no session works on ${free.length > 1 ? 'them' : 'it'}`,
    // no minutes here: the line stays the same while nothing changes, so pages redraw only when it does
    ...left.map((o) => `${o.task.id}'s session ${o.kind === 'stopped' ? 'stopped' : 'finished its turn'} without marking it done`),
    inReview(plan).length && `${inReview(plan).map((t) => t.id).join(', ')} ${inReview(plan).length > 1 ? 'are' : 'is'} finished and ${inReview(plan).length > 1 ? 'wait' : 'waits'} for the coordinator's review`,
  ].filter(Boolean);
  const outside = open.filter((t) => t.state === 'waiting_outside');
  if (!reasons.length && outside.length === open.length) reasons.push(`everything left waits outside Docket: ${outside.map((t) => `${t.id}${t.waitsOn ? ` on ${t.waitsOn}` : ''}`).join('; ')}`);
  if (coord?.st === 'stopped') reasons.push(`its coordinator ${coord.why || 'is not running'}`);
  return { state: 'stalled', why: cap(reasons.length ? `${reasons.join('; ')}.` : whyNoneReady(plan)) };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Tasks finished by their session and waiting for the coordinator's review (#1430).
const inReview = (plan) => plan.tasks.filter((t) => t.state === 'in_review');

// What a plan looks like for the "state changed" rule: each task's state, holder and what it waits on.
export const planSig = (plan) => plan.tasks.map((t) => `${t.id}:${t.state}:${t.holder || ''}:${t.after.join('+')}:${t.forUser ? 'u' : ''}`).join('|');

// Whether Docket nudges the coordinator now. Only while neither Docket nor the plan is paused, and only once the
// coordinator's turn has been over NUDGE_GRACE_MS, asking the user nothing: not in that turn, and no decision it asked
// earlier still open (#1138), so it is never told "nothing asked of the user" over one. It nudges for tasks free to start with
// no session and for tasks whose session stopped (each told once). When the plan is still the same after a nudge,
// it nudges again after each of againMs in turn (#1431), then gives up (gaveUp), which planStall shows.
// last: what the last nudge saw, { sig, told, n, at, since, gaveUp }; give back `last` to keep. n: nudges sent for this
// state, at: the last one, since: the first. Returns { send, free, review, orphans, again, last }; again: the nudge's number when
// it is a repeat, else 0.
export function nudgeFor({ plan, look, coord, paused = '', last = null, now = Date.now(), graceMs = NUDGE_GRACE_MS, idleMs = ORPHAN_IDLE_MS, againMs = NUDGE_AGAIN_MS }) {
  const old = !!last?.sig && last.n == null; // kept before #1431: one nudge sent, its clock starts now
  const was = { sig: last?.sig || '', told: last?.told || [], n: old ? 1 : last?.n || 0, at: old ? now : last?.at || 0, since: old ? now : last?.since || 0, gaveUp: !!last?.gaveUp };
  const none = (keep = was) => ({ send: false, free: [], review: [], orphans: [], again: 0, last: keep });
  if (paused || !planOpen(plan) || !coord) return none();
  if (coord.st !== 'done' || coord.idleMs < graceMs || coord.asked || plan.tasks.some(openDecision)) return none();
  const free = sessionReady(plan), review = inReview(plan), sig = planSig(plan);
  const orphans = orphanTasks(plan, look, { idleMs });
  // a task told about and settled since is forgotten, so it is told again if it is left again later
  const told = was.told.filter((k) => orphans.some((o) => o.key === k));
  const fresh = orphans.filter((o) => !told.includes(o.key));
  const left = orphans.filter((o) => o.kind !== 'waiting' && told.includes(o.key));
  const newState = sig !== was.sig || !was.n;
  // free tasks with no session, and finished tasks waiting for the coordinator's review (#1430), are both its to act on
  const due = free.length > 0 || review.length > 0;
  if ((due && newState) || fresh.length) return { send: true, free, review, orphans: fresh, again: 0, last: { sig, told: [...told, ...fresh.map((o) => o.key)], n: 1, at: now, since: now, gaveUp: false } };
  // nothing for the coordinator to act on: the count starts over
  if (!due && !left.length) return none({ sig, told, n: 0, at: 0, since: 0, gaveUp: false });
  // only tasks already told about, in a changed plan: their telling counts as this state's first nudge
  if (newState) return none({ sig, told, n: 1, at: now, since: now, gaveUp: false });
  const keep = { ...was, told };
  if (was.gaveUp || now - was.at < againMs[was.n - 1]) return none(keep);
  if (was.n >= againMs.length) return none({ ...keep, gaveUp: true });
  return { send: true, free, review, orphans: left, again: was.n + 1, last: { ...keep, n: was.n + 1, at: now } };
}

// Said in every plan wake-up: run as much at once as the plan allows rather than wait on a long-running session.
export const PARALLEL_PUSH = 'While sessions run, keep the plan moving: look for anything else that can run beside them now, such as an "after" that is not truly needed (loosen it with after on plan_update_task), a task that can be split, or a check you can do yourself, and start it. Do not sit waiting on a long-running session.';
// What the coordinator says when the user asks it to hold off: pausing is the user's, never the coordinator's own call.
export const HOLD_OFF = 'If the user told you to hold off, do not just stop: tell them to press Pause plan (in this session\'s menu, or the plan\'s section of the Plan panel) or Pause all.';

// ---------- the push (#1894): what the user's own "keep moving" does, by itself ----------
// The nudge above names the one task whose session went quiet, so a coordinator moves that one and stops. When a plan
// goes quiet with work left that could move, the push puts every open task in front of it, with what holds each one.
export const PUSH_QUIET_MS = 5 * 60000; // nothing of the plan at work, for this long
export const PUSH_BESIDE_MS = 15 * 60000; // some of it at work, but its coordinator still for this long over the rest
export const PUSH_AGAIN_MS = [15, 45].map((m) => m * 60000); // the plan unchanged since a push: again after each, then no more
export const PUSH_GAP_MS = 10 * 60000; // never sooner after the last push or nudge, also when the plan changed
export const PUSH_DAY_MAX = 12; // pushes of one plan in 24 hours
export const PUSH_FRESH_MS = 24 * 3600000; // a plan with no task changed for this long was set aside: not woken

const DAY_MS = 24 * 3600000;
const over = (t) => t.state === 'done' || t.state === 'dropped';
// When a task of the plan last changed state (ms, 0 when unknown). The plan's file keeps UTC minutes.
const lastChange = (plan) => Math.max(0, ...plan.tasks.map((t) => Date.parse(`${String(t.claimedAt || '').replace(' ', 'T')}:00Z`) || 0));
// The plan's own open tasks a "waiting outside" task names as what it waits on: that wait is the plan's to end.
const inner = (plan, t) => (String(t.waitsOn || '').match(/\b[A-Z]+\d+\b/g) || []).map((id) => plan.tasks.find((x) => x.id === id && x !== t)).filter(Boolean);

// Open tasks the coordinator could move now: free to start, waiting for its review, left by an idle or stopped session,
// or parked as "waiting outside" on a task of this plan or a pull request. Not the user's own steps, a real wait on the
// user or on someone outside, or a task behind another one ("after"): those are listed in the push but do not cause it.
export function movable(plan, look) {
  const at = (id) => id && standing(look, id).st, ready = sessionReady(plan);
  return plan.tasks.filter((t) => {
    if (over(t) || t.forUser || openDecision(t)) return false;
    if (t.state === 'in_review') return true;
    if (t.state === 'open') return ready.includes(t);
    if (t.holder && ['working', 'waiting'].includes(at(t.holder))) return false;
    if (t.state === 'claimed' || t.state === 'sent_back') return true;
    if (t.state !== 'waiting_outside') return false;
    const on = inner(plan, t);
    return on.length ? !on.some((x) => at(x.holder) === 'working') : /#\d+/.test(t.waitsOn || '');
  });
}

// Whether Docket pushes the coordinator now. An open question to the user does not stop it (only the work behind that
// question waits); an open form does (coord.form), since the coordinator cannot read anything until it is answered.
// last: what the last push left, { sig, n, at, day } (day: the times of the last 24 hours' pushes); give back `last`.
// nudged: when the last nudge went (nudgeFor's last.at), so the two never come on top of each other.
export function pushFor({ plan, look, coord, paused = '', last = null, nudged = 0, now = Date.now() }) {
  const sig = planSig(plan), same = last?.sig === sig;
  const was = { sig, n: same ? last.n || 0 : 0, at: last?.at || 0, day: (last?.day || []).filter((t) => now - t < DAY_MS) };
  const none = { send: false, last: last || null };
  if (paused || !planOpen(plan) || !coord || coord.form || !['done', 'waiting'].includes(coord.st)) return none;
  if (now - lastChange(plan) > PUSH_FRESH_MS || was.day.length >= PUSH_DAY_MAX) return none;
  const holders = [...new Set(plan.tasks.map((t) => t.holder).filter((id) => id && id !== plan.coordinator))].map((id) => standing(look, id));
  const busy = holders.some((h) => h.st === 'working');
  if (coord.idleMs < (busy ? PUSH_BESIDE_MS : PUSH_QUIET_MS)) return none;
  if (!busy && holders.some((h) => h.idleMs < PUSH_QUIET_MS)) return none; // one just finished: its report may still act
  if (now - Math.max(was.at, nudged || 0) < PUSH_GAP_MS) return none;
  if (was.n > PUSH_AGAIN_MS.length || (was.n && now - was.at < PUSH_AGAIN_MS[was.n - 1])) return none;
  if (!movable(plan, look).length) return none;
  return { send: true, last: pushed(plan, was, now) };
}
// The push's memo once one went out, also when it rode along with a nudge.
export function pushed(plan, last, now = Date.now()) {
  const sig = planSig(plan), day = (last?.day || []).filter((t) => now - t < DAY_MS);
  return { sig, n: (last?.sig === sig ? last.n || 0 : 0) + 1, at: now, day: [...day, now] };
}
// Whether anything of the plan is at work: a nudge sent while nothing is carries the push with it.
export const planQuiet = (plan, look) => !plan.tasks.some((t) => t.holder && t.holder !== plan.coordinator && standing(look, t.holder).st === 'working');

// Every open task, a line each, with what holds it.
function holdLine(plan, look, t) {
  const h = t.holder ? standing(look, t.holder) : null;
  const who = h ? `its session ${holderName(t)} ${h.st === 'working' ? 'is working' : h.st === 'waiting' ? 'waits on the user' : h.st === 'stopped' ? `is stopped (${h.why || 'not running'})` : `has been idle ${mins(h.idleMs)} min`}` : 'no session has it';
  const left = t.after.map((id) => plan.tasks.find((x) => x.id === id)).filter((x) => x && !over(x));
  const on = t.state === 'waiting_outside' ? inner(plan, t).filter((x) => !over(x)) : [];
  let what;
  if (openDecision(t)) what = `the user's decision Q${t.q}, not answered yet`;
  else if (t.forUser) what = left.length ? `the user's step, after ${left.map((x) => x.id).join(', ')}` : 'the user\'s step, due now';
  else if (t.state === 'open') what = left.length ? `not started: after ${left.map((x) => `${x.id} (${x.state.replace(/_/g, ' ')})`).join(', ')}. Is each "after" truly needed to start?` : `free to start${t.brief ? '' : ', but has no brief'}`;
  else if (t.state === 'in_review') what = 'finished, waits for your review';
  else if (t.state === 'waiting_outside') what = `set as waiting outside Docket${t.waitsOn ? ` on: ${t.waitsOn}` : ''}; ${who}${on.length ? `. That is ${on.map((x) => x.id).join(', ')} of this plan, not outside: move it` : ''}`;
  else if (t.state === 'waiting_on_user') what = `set as waiting on the user; ${who}. Can part of it go on without the answer?`;
  else what = `${t.state === 'sent_back' ? 'sent back' : 'claimed'}; ${who}`;
  return `  ${t.id} ${t.title}: ${what}${what.endsWith('?') ? '' : '.'}`;
}
export function pushText(plan, look) {
  const open = plan.tasks.filter((t) => !over(t));
  return [`- Plan "${plan.title}" (${plan.id}), which you coordinate, has gone quiet with ${open.length} task${open.length === 1 ? '' : 's'} open. What holds each one:`,
    ...open.map((t) => holdLine(plan, look, t))].join('\n');
}
// Said after the report block, not in it: the block's own words tell a session to start nothing unasked and pass on news.
export const PUSH_ORDER = `This is Docket's keep-moving push, sent because the user wants open plans to keep moving without asking each time. Treat it as if they had asked you to keep the whole plan going, not as news to acknowledge. In this turn:
1. Go through every open task above, and every session of this plan that finished but left a pull request open or a check undone. Do not stop at the first one you can move.
2. For each one whose session is idle, send it its next concrete step with send_to_session. Waiting for another task's pull request to merge is seldom a reason to sit still: it can take in that branch now, prepare and run its checks beside it, and leave only the merge itself for later.
3. Start everything free to start, give a brief to what has none, drop each "after" that is not truly needed, and set right any task marked as waiting outside that waits on this plan.
4. Settle what is finished: check it and mark it done, close sessions with nothing left, and drop or merge tasks that no longer matter only where the user has already said so.
5. Leave only what truly needs the user, in one short list. Questions already open stay open: go on with everything that does not depend on them, and do not ask them again.
This gives no new permission: merges, live data, messages to people and anything else the user keeps for themselves still need their yes. ${HOLD_OFF}
Then say in your reply what you set moving, and for each task still sitting, exactly what it waits on.`;

const holderName = (t) => t.holderTitle ? `"${t.holderTitle}" (${t.holder})` : t.holder;
// The nudge's lines, for the session-report block it goes in.
export function nudgeText(plan, { free = [], review = [], orphans = [], again = 0 }) {
  const L = [`- Plan "${plan.title}" (${plan.id}), which you coordinate, is stalled: your last turn ended with no session working on what is below, and nothing asked of the user.`];
  if (again) L.push(`  This is nudge ${again} of ${NUDGE_AGAIN_MS.length}: the plan has not changed since the first. Act on it now; if it cannot move, say why in your reply. After the last nudge the plan shows as stalled to the user.`);
  if (free.length) L.push(`  Free to start now, with no session started for ${free.length > 1 ? 'them' : 'it'}: ${free.map((t) => `${t.id} ${t.title}`).join('; ')}. Docket starts a task that has a brief by itself: give ${free.length > 1 ? 'each one without a brief' : 'it'} a brief with brief on mcp__portal__plan_update_task, as the plan's rules say.`);
  if (review.length) L.push(`  Finished and waiting for your review: ${review.map((t) => `${t.id} ${t.title}`).join('; ')}. Check ${review.length > 1 ? 'each' : 'it'} and set ${review.length > 1 ? 'each' : 'it'} done, or sent_back with a note saying what is missing.`);
  for (const o of orphans) {
    const t = o.task;
    if (o.kind === 'waiting') L.push(`  ${t.id} ${t.title}: its session ${holderName(t)} is waiting on the user in its own chat. Nothing to do unless you can answer it yourself; it is told here once.`);
    else L.push(`  ${t.id} ${t.title}: its session ${holderName(t)} ${o.kind === 'stopped' ? `stopped without marking it done (${o.why || 'it is not running'})` : `finished its turn ${mins(o.idleMs)} min ago without marking it done`}. Check it (get_session_report), then mark it done, send it back, or set it open and start a session for it again.`);
  }
  L.push(`  ${PARALLEL_PUSH} ${HOLD_OFF}`);
  return L.join('\n');
}

// The line a "now free to start" wake-up gives, with the same push to run work side by side.
// Docket starts the tasks that have a brief itself (#1430), so a free task here has none yet, or is the user's step.
export function freedLine(r, userTag) {
  const list = (l) => l.map((t) => `${t.id} ${t.title}`).join('; ');
  const mine = r.tasks.filter((t) => t.title.endsWith(userTag)), bare = r.tasks.filter((t) => !t.title.endsWith(userTag)), one = bare.length === 1;
  const parts = [
    bare.length && `${list(bare)} ${one ? 'is' : 'are'} now free to start but ${one ? 'has' : 'have'} no brief, so Docket could not start ${one ? 'it' : 'them'}: give ${one ? 'it a brief' : 'each a brief'} with brief on mcp__portal__plan_update_task, and Docket starts ${one ? 'its session' : 'their sessions'}`,
    mine.length && `${list(mine)} ${mine.length === 1 ? 'is' : 'are'} now due; gather the user's steps that are due into one message, saying in a line each what to decide or do`,
  ].filter(Boolean);
  return `- Plan "${r.title}" (${r.planId}), which you coordinate: ${parts.join('; ')}. ${PARALLEL_PUSH} ${HOLD_OFF}`;
}
