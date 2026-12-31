// Which sessions carry Docket's plan rules and plan tools (#605). Plans are on for a desk by default, but only a
// session that uses a plan carries the full rules (prompts/optional/plans.md) and the full tool descriptions: one
// that coordinates a plan, holds a task in one, or was started by a session that coordinates one (a worker told to
// "claim task T2"). Every other session on the desk gets two lines of rules and the same plan tools with one-line
// descriptions; the first plan tool it calls hands it the full rules in its reply, since a session's instructions
// and tool list are fixed when it starts.

// A desk's plan system: 'docket' (Docket's own), 'folder' (another system's, read-only) or 'none'. A desk that never
// chose one ('' or missing) is on Docket's own.
export const plansOnFor = (planSystem) => !planSystem || planSystem === 'docket';

// 'none' (no plans on this desk), 'full' (the session uses a plan) or 'short' (plans are on, this session has none yet).
// own: it coordinates a plan; holds: it holds a task not yet done; parentOwns: the session that started it coordinates one;
// converting: it converts the desk's plans (inConversion), so its first plan_create already needs the argument notes.
export function planUse({ on, own = false, holds = false, parentOwns = false, converting = false }) {
  if (!on) return 'none';
  return own || holds || parentOwns || converting ? 'full' : 'short';
}

// The two lines a session without a plan gets instead of plans.md.
export const PLAN_HINT = `## Plans

This desk can keep bigger work in Docket's plans: checklists of tasks handed to sessions of their own. Make one with mcp__portal__plan_create when the user asks for a plan, when Docket tells you to use one, or before you start two or more sessions for pieces of one piece of work; its reply carries the rules for working a plan. A brief that names a plan task: claim it with mcp__portal__plan_claim_task first.`;

// The card that offers a plan (#605): shown once, in a session that has just started a child session while another
// of its children is still open, and coordinates no plan. openChildren: its child sessions open now (not closed,
// archived or ended), the new one included (#1350): children started one after another, each closed before the next,
// never add up to an offer. offered: the card was already shown there (answered or not), so it never comes back.
// noPlan: the session said its child sessions need no plan (start_session no_plan, #1086). unwatched: the session is
// an agent's, the autopilot's or a schedule's run, or under one (unwatchedRun): no one watches it, so the card would
// only leave the run waiting on the user in Schedules & Agents.
export function planOfferDue({ on, own = false, openChildren = 0, offered = false, noPlan = false, unwatched = false }) {
  return !!on && !own && !offered && !noPlan && !unwatched && openChildren >= 2;
}

// Whether a session is an agent's, the autopilot's or a schedule's run, or a session under one (a child, a
// grandchild): no person watches it as it works, so it gets no plan card and no plan nudge. sessions: state.sessions.
export function unwatchedRun(id, sessions) {
  for (let at = id, seen = new Set(); at && !seen.has(at); seen.add(at), at = sessions?.[at]?.parentId) {
    const r = sessions?.[at];
    if (r?.agentId || r?.pilotRun || r?.scheduleId) return true;
  }
  return false;
}

// Plan cards left open on such runs by earlier versions close as 'expired', so the runs stop waiting on the user.
// Returns the evs that changed.
export function expireUnwatchedPlanOffers(sessions = {}) {
  const evs = [];
  for (const id of Object.keys(sessions)) {
    if (!sessions[id]?.cards?.length || !unwatchedRun(id, sessions)) continue;
    for (const c of sessions[id].cards) if (c.ev?.k === 'plan-offer' && c.ev.state === 'open') { c.ev.state = 'expired'; evs.push(c.ev); }
  }
  return evs;
}

// What start_session's reply adds (#651) when a session with no plan of its own has just started a first child
// session, one with no other child of it open (#1350): the plan rule reaches it before the next child starts, not
// only after its first plan tool call. openChildren, noPlan and unwatched: as for planOfferDue.
export function planStartNote({ on, own = false, openChildren = 0, noPlan = false, unwatched = false }) {
  if (!on || own || noPlan || unwatched || openChildren !== 1) return '';
  return 'This session coordinates no plan. If this is one of several pieces of one piece of work, make a plan with mcp__portal__plan_create before starting the next session, with this piece as a task, and tell this session its task id so it can claim it. A single piece needs no plan.';
}

// What the session is told when the user picks "Use a plan for this work" (the session menu or the card).
export const USE_PLAN_TEXT = 'The user asks to keep the work in this session in a Docket plan. Make one now with mcp__portal__plan_create: a title, a goal, and one task per piece of the work (each with a kind, one of build, test, decision or research, and a brief a fresh session can act on and what done looks like). If child sessions are already doing pieces of it, add their pieces as tasks, each with session set to the id of the child doing it, so Docket gives that task to that child (and tells it) instead of starting a second session for it; list any open child doing no task of the plan in other_children. The reply of plan_create says how to work the plan.';

// A session that coordinates a plan, however it came to (plan_create, the session menu, a takeover, a handoff), has
// no use for the card that offers one (#839): its open plan-offer cards ({ ev } as saved on the session's record)
// close as 'planned'. Returns the cards' evs that changed.
export function closePlanOffers(cards = [], own = false) {
  if (!own) return [];
  const evs = cards.map((c) => c.ev).filter((ev) => ev?.k === 'plan-offer' && ev.state === 'open');
  for (const ev of evs) ev.state = 'planned';
  return evs;
}

// The card offers a plan for children open together; once none of them is open (all closed, archived or ended, or the
// session marks its turn done with none open), its open cards close as 'expired' (#1350). Returns the evs that changed.
export function expirePlanOffers(cards = [], openChildren = 0) {
  if (openChildren > 0) return [];
  const evs = cards.map((c) => c.ev).filter((ev) => ev?.k === 'plan-offer' && ev.state === 'open');
  for (const ev of evs) ev.state = 'expired';
  return evs;
}

// A desk's conversion onto Docket's plans (#700, #858) is done by the session Docket started for it and the sessions
// that session starts, one per plan file, so no one session has to hold every file. Each of them has the plan tools
// in full before the desk switches. planSwitch: the desk's pending switch ({ to, session }); parentOf(id): the
// session that started id, or null.
export function inConversion(id, planSwitch, parentOf) {
  if (!id || !planSwitch?.session || !plansOnFor(planSwitch.to)) return false;
  for (let cur = id, seen = new Set(); cur && !seen.has(cur); seen.add(cur), cur = parentOf(cur)) if (cur === planSwitch.session) return true;
  return false;
}

// Docket starts a session for every task with a brief as soon as a plan has it, so a task an open child of the
// coordinator is already doing would get a second session (#1825). Returns the children ({ id, title }) that hold no
// task and that the call neither gives a task (a task's session) nor lists as doing none (others); the call is
// refused while any are left.
export function unplacedChildren({ children = [], specs = [], others = [] }) {
  const placed = new Set([...specs.map((s) => s?.session), ...others].filter(Boolean).map(String));
  return children.filter((c) => !placed.has(c.id));
}
export function unplacedRefusal(left) {
  if (!left.length) return '';
  return `Nothing was made. This session has open child sessions that hold no plan task: ${left.map((c) => `"${c.title || c.id}" (id ${c.id})`).join(', ')}. Docket starts a session for every task with a brief at once, so a task one of them is already doing would get a second session. For each: give the task it is doing session set to its id (Docket gives that task to it and tells it), or, if it does no task of this plan, list its id in other_children. Then call again.`;
}

// Why plan_create refuses a session one more plan, or ''. A session coordinates one plan, except a conversion session
// (inConversion), which makes one plan per plan file it converts. owns: the plans it coordinates.
export function secondPlanRefusal({ owns = [], converting = false }) {
  if (!owns.length || converting) return '';
  return `This session already coordinates plan ${owns[0].id} ("${owns[0].title}"). Add tasks to it with plan_add_tasks.`;
}

// The plan a coordinator's tool means when it names none (#858): its one plan, or, for a conversion session that
// coordinates several, none until it says which. Returns { id } or { error }.
export function ownPlanOf(owns = [], given = '') {
  if (given) return { id: given };
  if (owns.length > 1) return { error: `This session coordinates ${owns.length} plans (${owns.map((p) => p.id).join(', ')}). Say which with plan_id.` };
  return owns.length ? { id: owns[0].id } : { error: 'This session coordinates no plan. Make one with plan_create.' };
}
