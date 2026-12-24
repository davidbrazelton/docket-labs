// The copilot (#1609): an agent whose ⚡ job "Something waits on me" hands it what waits on the person in their own
// sessions (a question form, a permission prompt, an Allow? card, a merge ask), and whose runs may answer it with
// answer_waiting. The agent decides which items to take; Docket's part is delivery, context and safety. A pick is not
// given at once: the item's card shows it with a Stop for a window, and Stop or the person's own answer wins and is
// kept as an override the agent's next run reads. This file holds the rules, kept apart from the server so they can be
// tested: which items an agent is handed, which picks it may make, the window, what a run is told and the overrides.
import { STOPS, permissionStops } from './pilot.mjs';

// The kinds a copilot is handed, in the words a run reads.
export const COPILOT_KINDS = {
  question: 'a question form',
  permission: 'a permission prompt (Allow / Deny)',
  allow: 'an Allow? card: a step Auto mode turned down',
  merge: 'a merge ask: the session waits for the user to say merge',
};
// The Stop window, in seconds: how long a pick shows on the card before Docket gives it.
export const WINDOW_DEFAULT = 20, WINDOW_MIN = 5, WINDOW_MAX = 600;
export function cleanWindow(v) {
  if (v === undefined || v === null || v === '') return WINDOW_DEFAULT;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < WINDOW_MIN || n > WINDOW_MAX) throw new Error(`The Stop window is ${WINDOW_MIN} to ${WINDOW_MAX} seconds.`);
  return n;
}
const clip = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// ---------- which items an agent is handed ----------
// Whether a session is the agent's own (a run of it, or a session under one), or a copilot run of any agent (or under
// one): those never hand it anything, so a copilot cannot start itself again or answer another copilot's run.
// sessions: state.sessions (id -> { agentId, copilot, parentId }).
export function ownOrCopilot(id, sessions, agentId) {
  const seen = new Set();
  for (let cur = id; cur && !seen.has(cur); cur = sessions?.[cur]?.parentId) {
    seen.add(cur);
    const r = sessions?.[cur];
    if (!r) break;
    if (r.copilot || (agentId && r.agentId === agentId)) return true;
  }
  return false;
}
// Whether a ⚡ "Something waits on me" job hands this item to its agent. t: the job ({ desk: '' this agent's desk, '*'
// every desk, group: a group id of the agent's desk or '', folder: a folder the session works in, or under, or '' });
// item: from waitingOnPerson; where: { agent, sessions, groupOf(desk, id) -> group id or null, cwdOf(id) -> folder }.
export function waitMatches(t, item, { agent, sessions = {}, groupOf = () => null, cwdOf = () => '' } = {}) {
  if (t?.kind !== 'waits' || t.enabled === false || !COPILOT_KINDS[item?.kind] || !item.session) return false;
  if (ownOrCopilot(item.session, sessions, agent?.id)) return false;
  if (t.desk !== '*' && item.desk !== agent?.desk) return false;
  if (t.group && (item.desk !== agent?.desk || groupOf(item.desk, item.session) !== t.group)) return false;
  if (t.folder && !under(cwdOf(item.session), t.folder)) return false;
  return true;
}
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export const under = (p, folder) => { const a = norm(p), b = norm(folder); return !!a && !!b && (a === b || a.startsWith(b + '/')); };
// The items to hand now: the ones not seen at the last look. The first look (seen null) only learns, so what waited
// before Docket started (or before the job was switched on) hands nothing. ids: the matching items' ids now.
export function newWaits(ids, seen) {
  const next = new Set(ids);
  return { fresh: seen ? ids.filter((id) => !seen.has(id)) : [], next };
}

// ---------- what a pick touches ----------
// A question's words that reach a hard stop when the pick says yes to it. Over-careful on purpose: a pick that only
// might reach one is left to the person.
const QUESTION_STOPS = [
  ['merge', /\bmerg(e|es|ed|ing)\b/i],
  ['push', /\bpush(es|ed|ing)?\b|\bopen(ing)?\s+(a\s+|the\s+)?(pull request|PR)\b/i],
  ['delete', /\b(delete|deleting|deletion|remove|removing|erase|wipe|drop|purge|destroy|discard|recycle)\b/i],
  ['outside', /\b(send|sending|e-?mail|publish|publishing|post (it |this )?(to|on)|reply to|comment on|tweet|share with|slack)\b/i],
  ['money', /\b(pay|payment|buy|purchase|spend|charge|invoice|refund|subscribe|subscription)\b/i],
  ['secrets', /\b(password|token|api key|secret|credential)s?\b/i],
  ['signin', /\bsign(ing)?[ -]in\b|\blog(ging)?[ -]?in\b/i],
];
// A pick that holds back (No, Not now, Wait, Keep it...) takes no step, so it reaches no hard stop.
const HOLDS_BACK = /^\s*(no|not|don'?t|do not|never|wait|later|skip|keep|leave|cancel|hold|stop|none)\b/i;
export function textStops(text) { return QUESTION_STOPS.filter(([, re]) => re.test(String(text || ''))).map(([k]) => k); }
// The hard stops a pick would reach. item: as handed (question: its questions with options [{ label, description }];
// permission and allow: the step's tool and input; merge). pick: checkPick's result.
export function pickStops(item, pick) {
  if (item.kind === 'merge') return ['merge'];
  if (item.kind === 'permission' || item.kind === 'allow') {
    if (pick.choice === 'deny') return [];
    if (!item.tool) return ['unknown']; // Docket no longer has the step: never let it through unseen
    return permissionStops(item.tool, item.input || {});
  }
  if (item.kind === 'question') {
    const hit = new Set();
    for (const q of item.questions || []) {
      const said = pick.answers?.[q.question];
      for (const label of said === undefined ? [] : q.multiSelect ? said.split(/\s*,\s*/) : [said]) {
        if (HOLDS_BACK.test(label)) continue;
        const opt = (q.options || []).find((o) => o.label === label);
        for (const k of textStops(`${q.question} ${label} ${opt?.description || ''}`)) hit.add(k);
      }
    }
    return [...hit];
  }
  return ['unknown'];
}
// What each option of a question form would touch, for the run's context: "Merge now (merge)".
const optionStops = (q, o) => (HOLDS_BACK.test(o.label) ? [] : textStops(`${q.question} ${o.label} ${o.description || ''}`));

// ---------- what a run may answer ----------
// The pick a run sends, checked against the item: { choice: 'leave' } (left to the person), allow / deny on a permission
// prompt or Allow? card, merge on a merge ask, and on a question form an option of each question (answers: question
// text -> label; several labels joined with ", " where it takes several; choice alone answers a one-question form).
// Labels match the form's own, in any case. Throws with a message for the run.
export function checkPick(item, { choice, answers } = {}) {
  const c = String(choice ?? '').trim().toLowerCase();
  if (c === 'leave') return { choice: 'leave' };
  if (item.kind === 'permission' || item.kind === 'allow') {
    if (c !== 'allow' && c !== 'deny') throw new Error('For a permission prompt or an Allow? card, choice is allow or deny (or leave).');
    return { choice: c };
  }
  if (item.kind === 'merge') {
    if (c !== 'merge') throw new Error('For a merge ask, choice is merge (or leave).');
    return { choice: 'merge' };
  }
  if (item.kind !== 'question') throw new Error(`Docket does not take answers for ${item.kind}.`);
  const qs = item.questions || [];
  const given = answers && typeof answers === 'object' ? answers : qs.length === 1 && choice !== undefined ? { [qs[0].question]: String(choice) } : null;
  if (!given) throw new Error('Give answers: each question\'s text and the option you pick (or choice alone for a one-question form).');
  const out = {};
  for (const q of qs) {
    const key = Object.keys(given).find((k) => k.trim() === q.question.trim());
    if (key === undefined) throw new Error(`No answer for "${clip(q.question, 120)}": answer every question, or leave the item to the user.`);
    const want = String(given[key]).split(q.multiSelect ? /\s*,\s*/ : /^$/).map((x) => x.trim()).filter(Boolean);
    if (!want.length || (!q.multiSelect && want.length > 1)) throw new Error(`Pick ${q.multiSelect ? 'one or more options' : 'one option'} for "${clip(q.question, 120)}".`);
    const labels = want.map((w) => {
      const o = (q.options || []).find((x) => x.label.trim().toLowerCase() === w.toLowerCase());
      if (!o) throw new Error(`"${clip(w, 80)}" is not an option of "${clip(q.question, 120)}". Its options: ${(q.options || []).map((x) => `"${x.label}"`).join(', ')}.`);
      return o.label;
    });
    out[q.question] = labels.join(', ');
  }
  return { choice: 'answer', answers: out };
}
// Why Docket refuses a run's pick, or '' when it may stand. run: the calling session's id; agent: its agent (null when
// it is no agent's run); copilot: whether that agent has a ⚡ "Something waits on me" job switched on; handed: what this
// item was handed to ({ run }), if anything; stops: pickStops; passes: the hard stops the agent's page lets it pass.
export function refuseAnswer({ run, agent, copilot, handed, stops = [], passes = [] }) {
  if (!agent) return 'Only a run of an agent with a ⚡ "Something waits on me" job answers what waits on the user.';
  if (!copilot) return `${agent.name} has no ⚡ "Something waits on me" job switched on, so its runs answer nothing that waits on the user.`;
  if (!handed || handed.run !== run) return 'Docket did not hand this item to this run. A run answers only the items it was handed.';
  const held = stops.filter((k) => !passes.includes(k));
  if (held.length) return `That pick reaches a hard stop the user did not let ${agent.name} pass: ${held.map((k) => STOPS[k] || 'a step Docket cannot see').join('; ')}. It stays with the user; answer it with choice "leave".`;
  return '';
}
// The pick in words, for the card and the logs: "Merge now", "Allow", "Q1: Yes; Q2: Later".
export function pickWords(item, pick) {
  if (pick.choice === 'answer') { const e = Object.entries(pick.answers || {}); return e.length === 1 ? e[0][1] : e.map(([q, a]) => `${clip(q, 40)}: ${a}`).join('; '); }
  return { allow: item.kind === 'allow' ? 'Allow once' : 'Allow', deny: item.kind === 'allow' ? "Don't allow" : 'Deny', merge: 'merge', leave: 'leave it to you' }[pick.choice] || pick.choice;
}
// Whether the person's own answer is the copilot's pick (then it is no override). theirs: { choice, answers } as
// checkPick would read it, or null when Docket cannot tell what they answered.
export function samePick(pick, theirs) {
  if (!theirs) return false;
  if (pick.choice !== 'answer' || theirs.choice !== 'answer') return pick.choice === theirs.choice;
  const a = pick.answers || {}, b = theirs.answers || {};
  const set = (v) => String(v || '').split(/\s*,\s*/).map((x) => x.toLowerCase()).sort().join('|');
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => set(a[k]) === set(b[k]));
}

// ---------- what a run is told ----------
// The item as a run reads it: what waits, where, what the session said just before, its last turns, what each answer
// touches, and how to answer. ctx: { title, folder, group, deskName, said (the reply before the form), turns (its last
// few turns' endings, oldest first), window (seconds), passes (the hard stops the agent may pass) }.
export function itemBrief(item, ctx = {}) {
  const lines = [`## Waiting on the user: ${COPILOT_KINDS[item.kind] || item.kind}`, '',
    `Item: ${item.id}`,
    `Session: "${clip(ctx.title || item.title, 120)}" (id ${item.session}) on the desk ${ctx.deskName || item.deskName || item.desk}${ctx.group ? `, group "${ctx.group}"` : ''}${ctx.folder ? `, in ${ctx.folder}` : ''}`];
  if (ctx.turns?.length) lines.push('', 'Its last turns, oldest first:', ...ctx.turns.map((t) => `- ${clip(t, 300)}`));
  if (ctx.said) lines.push('', 'What it said just before this:', '<said>', clip(ctx.said, 2000), '</said>');
  lines.push('');
  if (item.kind === 'question') {
    for (const q of item.questions || []) {
      lines.push(`Question${q.multiSelect ? ' (pick one or more)' : ''}: ${q.question}`);
      for (const o of q.options || []) { const st = optionStops(q, o); lines.push(`- ${o.label}${o.description ? `: ${clip(o.description, 200)}` : ''}${st.length ? ` [hard stop: ${st.join(', ')}]` : ''}`); }
    }
  } else if (item.kind === 'merge') lines.push(`${item.what}${item.url ? ` (${item.url})` : ''}. Saying merge reaches the hard stop merge.`);
  else {
    const st = item.tool ? permissionStops(item.tool, item.input || {}) : ['unknown'];
    lines.push(`Step: ${clip(item.step || item.what, 600)}`);
    if (item.why) lines.push(`Why Auto mode stopped it: ${clip(item.why, 400)}`);
    lines.push(st.length ? `Allowing it reaches the hard stop${st.length > 1 ? 's' : ''}: ${st.join(', ')}.` : 'Allowing it reaches no hard stop.');
  }
  const passes = ctx.passes?.length ? ctx.passes.join(', ') : 'none';
  lines.push('', `Answer with mcp__portal__answer_waiting (item "${item.id}"), or leave it to the user with choice "leave". A pick that reaches a hard stop your agent may not pass (it may pass: ${passes}) is refused. Your pick is not given at once: the user sees it on the card for ${ctx.window || WINDOW_DEFAULT} seconds and can stop it or answer first.`);
  return lines.join('\n');
}
// The note under the first item in a new run's chat.
export function waitsContext(agentName, deskName, t) {
  const job = t.title ? `its job "${t.title}"` : 'its ⚡ job "Something waits on me"';
  return `(From Docket: this session is a run of the agent "${agentName}" on ${deskName}, started by ${job}: something waits on the user, shown under the task. Later items that wait come to this run as messages while it is open.)`;
}

// ---------- overrides ----------
// The last overrides kept per agent: where the person stopped its pick or answered differently.
export const OVERRIDES_MAX = 10;
// One override: { at, item (in words), session title, pick, by: stop | person, theirs (their answer in words, or '') }.
export function addOverride(list, o) { return [...(list || []), o].slice(-OVERRIDES_MAX); }
// The block its runs read beside its notes, or '' with none.
export function overridesBlock(list) {
  if (!list?.length) return '';
  const rows = list.map((o) => `- ${new Date(o.at).toISOString().slice(0, 16).replace('T', ' ')}: ${clip(o.item, 160)} in "${clip(o.title, 60)}". You picked ${clip(o.pick, 120)}; ${o.by === 'stop' ? 'the user pressed Stop' : 'the user answered first'}${o.theirs ? ` with ${clip(o.theirs, 120)}` : ''}.`);
  return `\n\n## Recent overrides\n\nWhere the user stopped this agent's pick or answered otherwise, newest last. Learn from them: when a kind of item keeps being overridden, leave it to the user, and say so in the notes.\n\n${rows.join('\n')}`;
}
// The line on the card while a pick waits: "🤖 Copilot picks Yes in 12s".
export function windowLine(p, now = Date.now()) {
  return `${p.agentName} picks ${p.words} in ${Math.max(0, Math.ceil((p.until - now) / 1000))}s`;
}
