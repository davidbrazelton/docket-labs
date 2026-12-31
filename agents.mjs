// Agents (#1399, #1472): a stored setup on a desk (a name, an optional role, its jobs, how much it decides on its own, a
// folder, a brand and gear, a daily limit, its notes) whose runs are ordinary Docket sessions marked with it. This file
// holds the rules, kept apart from the server so they can be tested: what an agent is, what a run may do without the
// person, its daily limit and what a run is told. How much it decides is one of three levels (AUTONOMY), each read
// through the autopilot's rule model (pilot.mjs): a level per kind of item and the same hard stops.
import { KINDS, STOPS, ruleFor, deskCap } from './pilot.mjs';
import { sameStep } from './refusal-fix.mjs';

// The kinds of item a run raises in its own session that its agent's rules can answer: permission prompts, question
// forms, plans, the Send card for another desk, and the merge ask. The rest (New session / Do it here, suggested
// sessions, handoffs, sign-ins) always wait for the person: a run does its task in its own session.
export const RUN_KINDS = ['permission', 'question', 'plan', 'cross', 'merge'];
// The levels an agent's rules take: allow (the run goes ahead without the person) or ask (it waits in Waiting on you,
// where the autopilot, if engaged on the desk, answers or suggests under its own rules). The autopilot's suggest is
// its learning from the person's answers, so for an agent it counts as ask; deny is kept as the autopilot reads it.
const LEVELS = new Set(['allow', 'ask', 'deny']);
// Safe by default: everything asks, and every hard stop asks.
export const DEFAULT_AGENT_RULES = {
  kinds: Object.fromEntries(RUN_KINDS.map((k) => [k, 'ask'])),
  stops: Object.fromEntries(Object.keys(STOPS).map((k) => [k, 'ask'])),
};
// How much a run decides on its own (#1472), in place of a level per kind:
// ask: everything a run would ask waits for the person (Ask permission mode);
// decide: a run goes ahead on its own except at a hard stop, which waits for the person (Ask permission mode);
// normal: like a normal session of the desk, in the desk's own permission mode, with nothing answered by Docket. A plain
// schedule is a job at this level with no role, so schedules moved over run as they always did.
export const AUTONOMY = ['ask', 'decide', 'normal'];
export const AUTONOMY_WORDS = { ask: 'Asks me', decide: 'Decides, except the hard stops', normal: 'Like a normal session' };
// The permission mode its runs and every session under them start in (#1851), chosen on its page: '' leaves it to its
// level (Ask at ask and decide, whose rules answer the prompts Ask raises; the desk's own mode at normal). Auto and
// Bypass hold whatever the desk's default is, so a Bypass agent stays in Bypass on a desk where a hook once blocked it.
// In Bypass and Auto its rules answer fewer prompts: Bypass raises none, Auto's refusals always wait for the person.
export const MODES = ['default', 'auto', 'bypassPermissions'];
export const MODE_WORDS = { '': "Its level's default", default: 'Ask', auto: 'Auto', bypassPermissions: 'Bypass' };
export function cleanMode(m) {
  const s = String(m ?? '').trim();
  if (s && !MODES.includes(s)) throw new Error(`The permission mode is one of ${MODES.join(', ')}, or empty for its level's default.`);
  return s;
}
// The settings a run starts with: its chosen mode, else Ask but at normal, which runs in the desk's own mode ({}).
export const runMode = (a) => (a?.mode ? { permissionMode: a.mode } : autonomyOf(a) === 'normal' ? {} : { permissionMode: 'default' });
// The hard stops the person may let an agent pass at decide (#1597), each ticked on its own on the agent's page, in the
// words the page shows. Money, secrets, signing in and other desks always wait for the person.
export const PASSABLE = { push: 'pushing its own branch and opening pull requests', merge: 'merging pull requests and pushing to the main branch',
  delete: 'deleting files, branches or data', outside: 'sending to outside services (email, chat, GitHub issues and comments, the web)' };
// The ticked stops as saved: known passable ones only, each once, in PASSABLE's order.
export const cleanPasses = (raw) => Object.keys(PASSABLE).filter((k) => Array.isArray(raw) && raw.includes(k));
// The rules a level stands for. normal answers nothing (everything asks), as its prompts are the desk's usual ones. At
// decide, passes are the hard stops the person ticked: those are allow, every other stop asks.
export function rulesFor(level, passes = []) {
  if (level !== 'decide') return structuredClone(DEFAULT_AGENT_RULES);
  const stops = structuredClone(DEFAULT_AGENT_RULES.stops);
  for (const k of cleanPasses(passes)) stops[k] = 'allow';
  return { kinds: Object.fromEntries(RUN_KINDS.map((k) => [k, 'allow'])), stops };
}
// The hard stops an agent may pass (#1597): the passable ones its saved rules allow. An agent saved before levels (no
// autonomy, #1420) passes none: its rules were from another model.
export const passesOf = (a) => (a && AUTONOMY.includes(a.autonomy) && a.runsOn !== 'cloud' ? Object.keys(PASSABLE).filter((k) => a.rules?.stops?.[k] === 'allow') : []);
// An agent's level: its own, or for one saved before levels (#1420), read from its rules: any kind it went ahead on is
// decide (its hard stops ask again), else ask.
export function autonomyOf(a) {
  if (AUTONOMY.includes(a?.autonomy)) return a.autonomy;
  return Object.values(cleanAgentRules(a?.rules).kinds).includes('allow') ? 'decide' : 'ask';
}
// An agent's rules as saved (any shape) made safe: unknown kinds, stops and levels are dropped, suggest is ask, and what
// is missing asks.
export function cleanAgentRules(raw) {
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => {
    const v = o && typeof o === 'object' ? o[k] : undefined;
    return [k, LEVELS.has(v) ? v : 'ask'];
  }));
  return { kinds: pick(raw?.kinds, RUN_KINDS), stops: pick(raw?.stops, Object.keys(STOPS)) };
}
// The level an agent's rules give an item its run raised: pilot.mjs's ruleFor on these rules, where a hard stop not
// named allow keeps it with the person. Kinds an agent does not answer, and a step Auto mode turned down (only the
// person approves those, #1326), ask. Returns { level, why }.
// A refused step the person gave a standing approval to (approvals, the step's folder cwd) goes ahead.
export function agentRuleFor(rules, item, { approvals = [], cwd = '' } = {}) {
  if (!RUN_KINDS.includes(item.kind)) return { level: 'ask', why: `an agent's run leaves ${item.kind} to the user` };
  if (item.refusedStep) {
    const ok = item.kind === 'permission' && standingFor(approvals, { tool: item.tool, input: item.input, cwd });
    return ok ? { level: 'allow', why: `a standing approval the user gave on ${new Date(ok.at).toDateString()}` } : { level: 'ask', why: 'Auto mode turned this step down: only the user approves it' };
  }
  const r = cleanAgentRules(rules);
  const got = ruleFor({ kinds: r.kinds, stops: r.stops, desks: {} }, item);
  return { level: got.level === 'suggest' ? 'ask' : got.level, why: got.why };
}
// ---------- standing approvals (#1597) ----------
// Always for this agent on an Allow? card: the person approves a step Auto mode turned down for every later run of that
// agent, for that very step only (sameStep: the same tool, the same input, the same folder). Each is kept on the agent
// with who approved it and when, shown on its page and removable there. Only that card's button adds one: an agent's
// setup as a page, a session or the autopilot sends it never carries them (cleanAgent).
export const APPROVALS_MAX = 50;
const INPUT_MAX = 20000;
// A new standing approval from the step on the card: { tool, input, cwd, step (its line on the card) }, by the person.
export function newApproval({ tool, input, cwd, step = '' }, { now = Date.now(), id = 'sa_' + Math.floor(Math.random() * 36 ** 8).toString(36) } = {}) {
  if (!tool || !cwd) throw new Error('Docket no longer has that step, so it cannot be approved for good.');
  if (JSON.stringify(input ?? {}).length > INPUT_MAX) throw new Error('That step is too long to keep as a standing approval: allow it once instead.');
  return { id, tool: String(tool), input: input ?? {}, cwd: String(cwd), step: clip(step || tool, 200), at: now, by: 'you' };
}
// The agent's approvals with one more (the same step once: the newer one replaces it), at most APPROVALS_MAX.
export function addApproval(list, ap) {
  const rest = (list || []).filter((x) => !sameStep(x, ap));
  if (rest.length >= APPROVALS_MAX) throw new Error(`This agent has ${APPROVALS_MAX} standing approvals already: remove one on its page first.`);
  return [...rest, ap];
}
export const removeApproval = (list, id) => (list || []).filter((x) => x.id !== id);
// The standing approval that covers this step, or null.
export const standingFor = (list, step, platform) => (list || []).find((x) => sameStep(x, step, platform)) || null;
// The line a run's chat shows when one lets a step through.
export const standingLine = (agentName, ap) => `Allowed: standing approval for the agent ${agentName} (approved by you on ${new Date(ap.at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}): ${ap.step}`;

// The answer a level gives: allow takes the kind's first answer (Allow, Send, merge), a question form "decide" (the run
// picks for itself, as nobody is watching it), deny the kind's decline; ask gives none (null).
export function agentAnswer(item, level) {
  const k = KINDS[item.kind];
  if (!k || level === 'ask') return null;
  if (level === 'deny') return k.decline;
  return item.kind === 'question' ? 'decide' : k.answers[0];
}

// ---------- the agent itself ----------
const clip = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// A new agent's id.
export const agentId = (rand = Math.random) => 'ag_' + Math.floor(rand() * 36 ** 8).toString(36).padStart(8, '0');
// Its mark on its runs' rows (#1587): one emoji, or '' for the default the page picks.
export function cleanIcon(t) {
  const s = String(t ?? '').trim();
  if (!s) return '';
  const n = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;
  if (n !== 1 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s)) throw new Error('The icon is one emoji, or empty for the default.');
  return s;
}
// An agent as saved, from what the page sent, checked. was: the agent it changes (left out for a new one); desk: { id,
// brands: [brands set up there], gears: brand -> [gear keys] }. Throws with a message for the person.
// A cloud agent (runsOn 'cloud', #1399 step 3) has no folder, brand or gear: where it runs is set when it is added.
// The role is optional (#1472). cap: dollars, or null for no daily limit (a schedule made an agent keeps none); left
// out, the default limit. enabled: its switch, which pauses all its jobs. handed: whether it takes handed tasks.
// person: the person saved it on the agent's page. Only then may it tick a hard stop to pass (passes, #1597); a session's
// create_agent or update_agent (or anything else) that ticks one is refused, and one that sends standing approvals is
// refused always: those are added only on an Allow? card. Unticking is anyone's. icon: its runs' mark (cleanIcon). groupId:
// the group its runs start in (#1589), set only by moving one of its runs.
export function cleanAgent(raw = {}, { was = null, desk, id = agentId(), person = false } = {}) {
  if (raw.approvals !== undefined) throw new Error("Standing approvals are added only by the user, with Always for this agent on an Allow? card, and removed on the agent's page.");
  const had = passesOf(was);
  let passes = raw.passes !== undefined ? cleanPasses(raw.passes) : had;
  if (!person && passes.some((k) => !had.includes(k))) throw new Error(`Only the user lets an agent pass a hard stop, by ticking it on the agent's page: ${passes.filter((k) => !had.includes(k)).map((k) => PASSABLE[k]).join('; ')}.`);
  const pick = (k) => (raw[k] !== undefined ? raw[k] : was?.[k]);
  const name = clip(pick('name'), 60);
  if (!name) throw new Error('Give it a name.');
  const role = String(pick('role') ?? '').trim();
  if (role.length > 8000) throw new Error('Keep the role under 8000 characters.');
  const cloud = (was ? was.runsOn : raw.runsOn) === 'cloud';
  const c = pick('cap'), none = c === null || c === '' || c === 'none';
  const cap = c === undefined ? undefined : none ? null : Math.round(Number(c) * 100) / 100;
  if (cap !== undefined && cap !== null && (!Number.isFinite(cap) || cap < 0 || cap > 1000)) throw new Error('The daily limit is a dollar amount from 0 to 1000.');
  if (cloud && cap === null) throw new Error('A cloud agent needs a daily limit: its runs bill at API prices.');
  const want = raw.autonomy !== undefined ? raw.autonomy : raw.rules !== undefined ? undefined : was?.autonomy;
  // A new agent nobody gave a level or rules to decides, except the hard stops (#1779): its runs mostly go unwatched.
  let autonomy = AUTONOMY.includes(want) ? want : !was && raw.rules === undefined ? 'decide' : autonomyOf({ rules: raw.rules !== undefined ? raw.rules : was?.rules });
  if (cloud && autonomy === 'normal') autonomy = 'decide'; // a cloud run has no desk permission mode to fall back on
  if (cloud) passes = []; // its stops are its toolset's (the cloud agents' own file), not ticked
  const flag = (k) => (pick(k) === undefined ? true : !!pick(k));
  // The ticks are kept at every level (they apply at decide only), and so are its standing approvals.
  const kept = { kinds: rulesFor(autonomy).kinds, stops: rulesFor('decide', passes).stops };
  const icon = cleanIcon(pick('icon'));
  const mode = cloud ? '' : cleanMode(pick('mode')); // a cloud run has no permission mode of this computer's
  const common = { name, role, autonomy, rules: kept, approvals: cloud ? [] : was?.approvals || [], enabled: flag('enabled'), handed: flag('handed'),
    ...(cap !== undefined ? { cap } : {}), ...(icon ? { icon } : {}), ...(mode ? { mode } : {}), ...(was?.groupId ? { groupId: was.groupId } : {}), createdAt: was?.createdAt || Date.now() };
  if (cloud) return { id: was?.id || id, desk: was?.desk || desk?.id, runsOn: 'cloud', ...common };
  const brand = String(pick('brand') || '');
  if (brand && !desk?.brands?.includes(brand)) throw new Error(`This desk does not use ${brand}. Pick one of its brands, or leave it on the desk's default.`);
  const gear = String(pick('gear') || '');
  if (gear && !(desk?.gears?.[brand || desk?.brands?.[0]] || []).includes(gear)) throw new Error(`${gear} is not a gear of that brand.`);
  return { id: was?.id || id, desk: was?.desk || desk?.id, folder: String(pick('folder') ?? '').trim(), brand, gear, ...common };
}
// The agent named in a tool call: by id, or by name (any case). agents: the desk's.
export const findAgent = (agents, want) => {
  const w = String(want || '').trim().toLowerCase();
  return (agents || []).find((a) => a.id === want) || (agents || []).find((a) => a.name.toLowerCase() === w) || null;
};

// ---------- its budget: the autopilot's daily cap (pilot.mjs), per agent ----------
// Its daily limit in dollars: its own (0 is no runs at all; null is none, Infinity), else the autopilot's default.
export const agentCap = (agent) => (agent?.cap === null ? Infinity : deskCap({ a: agent?.cap }, 'a'));
// What its runs cost today (#1798), from the cost rows ({ Date, Cost }) of its runs and every session under them:
// only the rows dated today, so a run started yesterday that is still spending counts, and its yesterday does not.
export const agentSpentRows = (rows, today) => Math.round((rows || []).filter((r) => r?.Date === today).reduce((n, r) => n + (r.Cost || 0), 0) * 1e4) / 1e4;
// The runs to pause now (#1798): an agent at its daily limit stops what is running, not only what would start. live:
// the ids of its sessions still open, each with whether it is paused already; sessions: Docket's records by id. Returns
// the top ones (a run, or the highest open session of its family) not yet paused, so a pause takes their families.
export function runsToStop(live = [], sessions = {}) {
  const open = new Map(live.map((x) => [x.id, x]));
  const top = (id) => {
    let at = id;
    for (const seen = new Set([id]); ;) {
      const up = sessions[at]?.parentId;
      if (!up || seen.has(up) || !open.has(up) || open.get(up).paused) return at;
      seen.add(at = up);
    }
  };
  return [...new Set(live.filter((x) => !x.paused).map((x) => top(x.id)))];
}
// Why no run starts now ('' while under the limit).
export function agentCapWhy({ spent = 0, cap, name = 'This agent' } = {}) {
  if (spent < cap) return '';
  return cap === 0 ? `${name}'s daily limit is $0, so no runs start. Raise it in its setup on the Schedules & Agents tab.`
    : `${name}'s runs cost $${spent.toFixed(2)} today, which reaches its daily limit of $${cap.toFixed(2)}, so no run starts until tomorrow. Raise the limit in its setup on the Schedules & Agents tab.`;
}

// ---------- how it is doing ----------
// From its runs as the page knows them ([{ status, waiting }]): working while one runs, waiting on you while one waits
// on the person, else idle.
export function agentState(runs = []) {
  if (runs.some((r) => r.waiting || r.status === 'requires_action')) return 'waiting';
  if (runs.some((r) => ['starting', 'running'].includes(r.status))) return 'working';
  return 'idle';
}

// ---------- what a run is told ----------
const KIND_WORDS = { permission: 'permission prompts', question: 'question forms (you pick for yourself)', plan: 'plans', cross: 'sending to another desk', merge: 'merging its pull request' };
// One line: what the rules let a run do without the person.
export function rulesLine(rules) {
  const r = cleanAgentRules(rules);
  const go = RUN_KINDS.filter((k) => r.kinds[k] === 'allow').map((k) => KIND_WORDS[k]);
  const stops = Object.keys(STOPS).filter((k) => r.stops[k] === 'allow').map((k) => STOPS[k]);
  if (!go.length) return 'Everything you would ask the user waits for them in their Waiting on you list.';
  return `Docket goes ahead without the user on ${go.join(', ')}${stops.length ? `, including ${stops.join('; ')}` : ', except where a step touches merging, money, secrets, signing in, deleting, outside services or other desks'}. Everything else waits for the user.`;
}
// What a run may do on its own, by its agent's level.
export function autonomyLine(agent) {
  const level = autonomyOf(agent);
  if (level === 'normal') return 'This run works like any session of the desk: what you would ask the user reaches them as usual.';
  return rulesLine(rulesFor(level));
}
// The notes a run reads first and updates last (#1472), at most this long, so they stay a short working file.
export const NOTES_MAX = 20000;
export function cleanNotes(t) {
  const s = String(t ?? '').replace(/\r\n/g, '\n').trim();
  if (s.length > NOTES_MAX) throw new Error(`Keep the notes under ${NOTES_MAX} characters: drop what is done or no longer true.`);
  return s;
}
// Added to the run's instructions (sessionRules): its role is the session's standing instructions, and its notes what
// it knows from earlier runs. notes: the agent's notes now ('' for none yet); cloud: a cloud run, which cannot save them.
// overrides: a copilot's Recent overrides block (copilot.mjs overridesBlock, #1609), read beside its notes.
export function runRules(agent, deskName, { notes = '', cloud = false, overrides = '' } = {}) {
  const role = agent.role ? ` Its role, which the user wrote, is your standing instructions:

<role>
${agent.role}
</role>
` : '\n';
  const kept = cloud ? '' : `

## Its notes

Each run of this agent reads these notes first and updates them last. They are a short working file of what it knows, what is in progress and what was decided, which the user can read and edit too:

<notes>
${notes || '(No notes yet.)'}
</notes>

Before your final reply, if this run learned, decided or left anything a later run should know, save the whole updated notes with mcp__portal__agent_notes: keep what still holds, add what is new, and drop what is done or no longer true. Keep them short; headings such as Knows, In progress and Decided work well.`;
  return `# This session is a run of an agent

This session is a run of the agent "${agent.name}" on the desk ${deskName}: a setup the user keeps in Docket's Schedules & Agents tab. Each run is a fresh session, handed one task.${role}
Do the task you are handed in this session; start no other sessions unless the role or the task says to. Nobody may be watching this run as it works. ${autonomyLine(agent)}${cloud ? '' : ` ${HOLD_LINE}`} What the agent's page lets Docket do for you is a permission, not an instruction: where your role or task is stricter (for example "never merge"), follow it. Docket says merge for you only after you ask to merge your own pull request (mark_turn label "merge"). When you finish, end your reply with what you did and where the result is.${kept}${overrides}`;
}
// How a run holds a send its role or rules leave to the user (#1854): one card with the exact text and its buttons.
export const HOLD_LINE = "When your role or rules hold a message, email or post for the user's OK, call mcp__portal__hold_for_you with its exact text instead of asking about it: the user sees it with Send it, Edit and Not now, and their answer comes back as a message.";
// What the person chose on a held send's card (#1854), from their answer to its number: the buttons' own words, or
// their own words (answered).
export function heldChoice(answer) {
  const a = String(answer || '').trim();
  if (/^send it as written\b/i.test(a)) return 'sent';
  if (/^send this edited text\b/i.test(a)) return 'edited';
  if (/^not now\b/i.test(a)) return 'held';
  return 'answered';
}
// The run's title: the agent's name and the start of its task.
export const runTitle = (agent, task) => clip(`${agent.name}: ${String(task || '').split('\n').find((l) => l.trim()) || 'task'}`, 60);
// The note under the task in the run's chat: who handed it over, or that one of its jobs started it (by: { scheduled:
// true, job: the job's title }).
export function handedContext(agent, deskName, by) {
  if (by?.scheduled) return `(From Docket: this session is a scheduled run of the agent "${agent.name}" on ${deskName}${by.job ? `, for its job "${by.job}"` : ''}. The message above is the task that job, which the user set up, gives each run.)`;
  const who = by?.title ? `the session "${by.title}" (id ${by.id}), which gets your finished turns as reports` : 'the user, from the agent\'s page';
  return `(From Docket: this session is a run of the agent "${agent.name}" on ${deskName}. The message above is the task handed to it by ${who}.)`;
}
// The pull request Docket may say merge for under an agent's rules (#1791), or 0: only one the session itself asked to
// merge (an open merge ask from mark_turn "merge" naming it), and only once. A pull request merely linked to a finished
// session is no ask: a run that commented on someone else's was told to merge it, declined, and was told again, in a loop.
// item: waitingOnPerson's merge item (id merge:<session>:<number>); asks: the session's open asks; said: the numbers
// Docket already said merge for in that session.
export function mergeToSay(item, asks, said = []) {
  const n = Number(String(item?.id || '').split(':').pop());
  if (!n || (said || []).includes(n)) return 0;
  return (asks || []).some((a) => a.kind === 'merge' && (a.waitsFor?.prs || []).map(Number).includes(n)) ? n : 0;
}
// The id of the agent a session works for (#1769): its own when it is a run, else the nearest session above it that is
// one (its parent, or that parent's parent ...). A session a run starts copies the run's Ask mode, so its asks are
// answered under the same agent's rules. sessions: Docket's saved session records by id.
export function agentAbove(id, sessions) {
  for (let at = id, seen = new Set(); at && !seen.has(at); seen.add(at), at = sessions?.[at]?.parentId) {
    if (sessions?.[at]?.agentId) return sessions[at].agentId;
  }
  return null;
}
// Whether a session is an agent's or the autopilot's run, or under one (#1859): such a run may not widen its own desk.
// A run at "Decides" turned the Slack connector on for the whole desk with the connectors tool (its rules allowed the
// prompt) and searched the user's Slack; the tool now refuses turning a connector or tool on for it, whatever its rules.
export function runAbove(id, sessions) {
  for (let at = id, seen = new Set(); at && !seen.has(at); seen.add(at), at = sessions?.[at]?.parentId) {
    if (sessions?.[at]?.agentId) return 'agent';
    if (sessions?.[at]?.pilotRun) return 'autopilot';
  }
  return null;
}
// What the connectors tool says to such a run asking to turn one on.
export const RUN_NO_WIDEN = (by, name) => `Not changed: ${by === 'autopilot' ? 'an autopilot run' : "an agent's run"} (or a session under one) cannot turn on ${name || 'a connector'} for this desk, whatever its rules allow. Only the user turns connectors on: tell them in your reply that the work needs ${name || 'it'}, and that they can turn it on in the desk's profile (claude.ai connectors). Carry on without it. Turning one off and listing still work.`;
