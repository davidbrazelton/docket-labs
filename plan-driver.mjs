// Docket does the mechanical part of driving a plan (#1430), so its coordinator stays a short conversation. Measured
// on 19 plans, almost all of a coordinator's cost was re-reading its own conversation as it grew, and a quarter of its
// turns were child reports it did nothing with. So: Docket starts tasks that have a brief itself, holds reports that
// change nothing in the plan, and hands a coordinator that grew large (or whose cache is about to go cold) to a fresh
// session that reads the plan. Kept apart from the server so it can be tested; server.mjs does the starting and waking.
import { sessionReady } from './plans.mjs';

// Tasks Docket starts a session for by itself: free for a session (open, everything they wait on done, not the user's
// step) and with a brief a fresh session can act on. A task with no brief is still its coordinator's to start.
export const autoStartable = (plan) => sessionReady(plan).filter((t) => String(t.brief || '').trim());

// The title of a session Docket starts for a task: its id, then its title without the id when the coordinator already
// began the title with it ("T2 Confluence sweep" makes "T2 · Confluence sweep", not "T2 · T2 Confluence sweep").
export function taskTitle(t) {
  const id = String(t.id), rest = String(t.title || '').replace(new RegExp(`^${id.replace(/\./g, '\\.')}(?![\\d.])[\\s:.·\\-–—]*`, 'i'), '').trim();
  return `${id} · ${rest || id}`.slice(0, 60);
}

// What a coordinator's own start_session does with a plan task (#1550): Docket starts every task that has a brief by
// itself, so a coordinator that also starts one would give it a second session. The tasks a start is for are the ids
// its title names as whole words (T2, T3.1), or, when the title names none, those its brief says to claim. Returns
// null when it names no task of these plans; else { plan, task, act }: 'claim' (the task is free: the new session gets
// it, claimed before Docket's own start could), or 'refuse' with why (it already has a session, waits on other tasks,
// or the start names more than one task). A task that is done, dropped or the user's step is no session's, so not one.
const IDS = /\bT\d+(?:\.\d+)*\b(?!\.\d)/gi;
export function startedTask(plans, { title = '', prompt = '', self = '' } = {}) {
  let ids = String(title).match(IDS) || [];
  if (!ids.length) ids = [...String(prompt).matchAll(/plan_claim_task[^\n]{0,80}/gi)].flatMap((m) => m[0].match(IDS) || []);
  const hits = [...new Set(ids.map((x) => x.toUpperCase()))].flatMap((id) => plans.flatMap((p) => {
    const t = p.tasks.find((x) => x.id === id);
    return t && !t.forUser && t.state !== 'done' && t.state !== 'dropped' ? [{ plan: p, task: t }] : [];
  }));
  if (!hits.length) return null;
  if (hits.length > 1) return { ...hits[0], act: 'refuse', why: `This start names ${hits.map((h) => h.task.id).join(', ')}: each plan task gets one session of its own, and Docket starts each one that has a brief by itself. Leave task ids out of the title of a session that works no single task.` };
  const { plan, task } = hits[0];
  if (task.state === 'open') {
    if (sessionReady(plan).includes(task)) return { plan, task, act: 'claim' };
    return { plan, task, act: 'refuse', why: `${task.id} waits on ${task.after.join(', ')}, so it cannot start yet. Docket starts its session itself once those are done${String(task.brief || '').trim() ? '' : ' and it has a brief (give it one with brief on mcp__portal__plan_update_task)'}: do not start one for it.` };
  }
  if (task.holder && task.holder !== self) return { plan, task, act: 'refuse', why: `${task.id} already has its session: ${task.holderTitle || 'a session'} (id ${task.holder}) holds it. Do not start another. To tell it something, use mcp__portal__send_to_session; if it stopped and the task must run again, set the task open with mcp__portal__plan_update_task and Docket starts a new session for it.` };
  return null;
}

// The first message of a session Docket started for a task: the brief as the coordinator wrote it, then how the task
// works. Docket claims the task for the session before it starts.
export function taskMessage(plan, t) {
  return `${String(t.brief).trim()}

(From Docket: this session works task ${t.id} "${t.title}" of plan ${plan.id} "${plan.title}". Docket started it from the task's brief and has already claimed the task for it, so do not claim it again. When the work is finished, set the task done with mcp__portal__plan_update_task and a one-line note and links to what you made; the plan's coordinator then reviews it. If you need the user's answer, set it waiting_on_user; if you cannot finish it, set it open with a note saying why.)`;
}

// The line a coordinator gets when one of its tasks is finished and waits for its review.
export function reviewLine(plan, tasks) {
  const ids = tasks.map((t) => `${t.id} ${t.title}`).join('; '), many = tasks.length > 1;
  return `- Plan "${plan.title}" (${plan.id}), which you coordinate: ${ids} ${many ? 'are' : 'is'} finished and in review. Check ${many ? 'each' : 'its'} result (its session's report, its files, its git branch), then set ${many ? 'each' : 'it'} done with mcp__portal__plan_update_task, or sent_back with a note saying what is missing (and tell its session the same with mcp__portal__send_to_session). Tasks after ${many ? 'them' : 'it'} start only once ${many ? 'they are' : 'it is'} done.`;
}

// A child's finished turn that is held for the coordinator's next turn instead of waking it: the child works a task
// of a plan its report goes to the coordinator of, its turn changed nothing in the plan, and it asks nothing, failed
// nothing and was not held on a lower gear. A task finished, sent to review or given up wakes it as before.
export const quietPlanReport = ({ coordinates, holdsTask, planTouched, waiting, error, lowGear }) =>
  !!coordinates && !!holdsTask && !planTouched && !waiting && !error && !lowGear;

// When a coordinator is handed to a fresh session. capTokens: its conversation is this big (checked between turns,
// with its cache still warm). coldTokens: it is this big and its cache has expired, so waking it would load it all again
// at the full price (checked when Docket is about to wake it). A cache still warm while its children work is kept warm by
// keep-warm.mjs, which costs less than a restart. quietMs: how long its turn has been over, so the user can read and
// answer its last reply first (at most half the cache's life).
export const RESTART = { capTokens: 150000, coldTokens: 100000, quietMs: 10 * 60000 };

// Whether to restart a coordinator now: '' (no), 'big' (it is asked for a handoff brief first, while its cache is warm)
// or 'cold' (its cache is gone; Docket writes the brief from its last reply, as asking would load it all again). Only
// between turns, with nothing asked of the user (askedUser, an open numbered question, a form or permission ask),
// nothing on its way to it, and only while its plan has work left and is not paused. base: the size of a coordinator
// Docket restarted, at its first reply (its rules and the plan); it is restarted again only once it has grown by a third
// of the cap past that, so a plan whose fresh start is already near the cap never restarts over and over.
export function restartDue({ tokens = 0, base = 0, lastReplyAt = 0, cacheTtl = 300, now = Date.now(), idle = false, asked = false, busy = false, open = true, paused = false, cfg = RESTART }) {
  if (!idle || asked || busy || !open || paused || !tokens || !lastReplyAt) return '';
  if (base && tokens - base < cfg.capTokens / 3) return '';
  const since = now - lastReplyAt, life = cacheTtl * 1000;
  if (since < Math.min(cfg.quietMs, life / 2)) return '';
  if (since >= life) return tokens >= cfg.coldTokens ? 'cold' : '';
  return tokens >= cfg.capTokens ? 'big' : '';
}

const k = (n) => `${Math.round(n / 1000)}k`;
// What the coordinator is asked, in a quiet Docket turn, before it is handed over: its handoff brief.
export function briefAsk(plans, tokens) {
  const names = plans.map((p) => `"${p.title}" (${p.id})`).join(', ');
  return `(From Docket: this conversation has grown to about ${k(tokens)} tokens, so Docket is handing ${plans.length > 1 ? 'the plans' : 'plan'} ${names} to a fresh coordinator session, which reads the plan with mcp__portal__plan_read. Write its handoff brief now: only what the plan file does not hold, such as what the user told you they want or prefer, promises you made, what you are watching for or waiting on, and anything in flight. Do not repeat the plan's tasks, briefs or decisions. Reply with only the brief, and call no tools.)`;
}

// The fresh coordinator's first message.
export function freshMessage(plans, { oldTitle = '', oldId = '', brief = '', lastReply = '', why = 'big' } = {}) {
  const names = plans.map((p) => `"${p.title}" (${p.id})`).join(', ');
  const reason = why === 'big' ? 'its conversation had grown large' : 'its cache had gone cold with a large conversation';
  const notes = String(brief || '').trim()
    ? `The previous coordinator's handoff brief:\n\n${String(brief).trim()}`
    : `The previous coordinator's last reply:\n\n${String(lastReply || '(none)').trim().slice(0, 4000)}`;
  return `You now coordinate ${plans.length > 1 ? 'the plans' : 'plan'} ${names}, taking over from the session "${oldTitle || 'Session'}" (id ${oldId}). Docket restarted the coordinator fresh because ${reason}. Read the plan first with mcp__portal__plan_read: it holds every task with its state, brief and note, and every decision for the user with its answer. Never ask an answered decision again.

${notes}

Carry on as the plan's coordinator. If nothing needs doing now, reply in one line that you have taken over.`;
}
