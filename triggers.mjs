// An agent's ⚡ jobs (#1472): a task that starts a run when something Docket sees happens, beside its ⏱ scheduled jobs
// and ✋ handed tasks. Three kinds: a pull request's checks finishing in a GitHub repository, a file or folder changing on
// this computer, and something waiting on the person in their own sessions (the copilot, copilot.mjs, #1609). This file holds the rules, kept apart from the server so they can be tested: what a
// trigger is, which pull requests' checks just finished, which file changes count, and what a run is told.
import path from 'node:path';
import { cleanWindow } from './copilot.mjs';

export const TRIGGER_KINDS = { checks: "A pull request's checks finish", files: 'A file or folder changes', waits: 'Something waits on me' };
export const CHECKS_ON = { done: 'finish', pass: 'pass', fail: 'fail' };
const clip = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
export const triggerId = (rand = Math.random) => 'tr_' + Math.floor(rand() * 36 ** 6).toString(36).padStart(6, '0');

// A trigger as saved, from what the page sent, checked. was: the one it changes. Throws with a message for the person.
// checks: { repo: 'owner/name', on: done | pass | fail }; files: { path: a full path to a file or folder }; waits: { desk:
// '' (the agent's desk) or '*' (every desk here), group: a group id of the agent's desk or '', folder: '' or a full path,
// window: the Stop window in seconds }.
export function cleanTrigger(raw = {}, { was = null, id = triggerId(), cloud = false } = {}) {
  const kind = was?.kind || raw.kind;
  if (!TRIGGER_KINDS[kind]) throw new Error('Pick what starts this job.');
  const task = String(raw.task ?? was?.task ?? '').trim();
  if (!task) throw new Error('Say what each run of this job does.');
  const base = { id: was?.id || id, kind, title: clip(raw.title ?? was?.title ?? '', 80), task, enabled: raw.enabled === undefined ? was?.enabled !== false : !!raw.enabled };
  if (kind === 'checks') {
    const repo = String(raw.repo ?? was?.repo ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Name the GitHub repository as owner/name, like acme/website.');
    const on = CHECKS_ON[raw.on ?? was?.on] ? raw.on ?? was?.on : 'done';
    return { ...base, repo, on };
  }
  if (kind === 'waits') {
    if (cloud) throw new Error("A cloud agent cannot answer what waits on you: your sessions are on this computer.");
    const pick = (k) => String(raw[k] ?? was?.[k] ?? '').trim();
    const desk = pick('desk') === '*' ? '*' : '', folder = pick('folder');
    if (folder && !(path.isAbsolute(folder) || path.win32.isAbsolute(folder))) throw new Error('Give the full path of the folder, or leave it empty for any folder.');
    return { ...base, desk, group: desk ? '' : pick('group'), folder, window: cleanWindow(raw.window ?? was?.window) };
  }
  if (cloud) throw new Error('A cloud agent cannot watch a file or folder: it is on this computer.');
  const p = String(raw.path ?? was?.path ?? '').trim();
  if (!p || !(path.isAbsolute(p) || path.win32.isAbsolute(p))) throw new Error('Give the full path of the file or folder to watch.');
  return { ...base, path: p };
}

// When it starts a run, in words: "When a pull request's checks pass in acme/website".
export function triggerWhen(t) {
  if (t.kind === 'checks') return `When a pull request's checks ${CHECKS_ON[t.on] || 'finish'} in ${t.repo}`;
  if (t.kind === 'waits') return `When something waits on you${t.desk === '*' ? ' on any desk' : ''}${t.group ? ' in a group' : ''}${t.folder ? ` in ${t.folder}` : ''} (Stop window ${t.window}s)`;
  return `When ${t.path} changes`;
}

// ---------- pull requests' checks ----------
// prs: the repository's open pull requests now, [{ number, title, url, sha (its head commit), checks: pass | fail |
// pending | '' }]. seen: what the last look saw, `${number}@${sha}` -> checks. Returns { fire: the pull requests whose
// checks on their head commit just finished (pending, or not seen before while pending, to pass or fail) and match on,
// next: what to keep for the next look }. The first look (seen null) only learns: what finished before it fires nothing.
export function checksFinished(prs, seen, on = 'done') {
  const next = {}, fire = [];
  for (const p of prs || []) {
    const key = `${p.number}@${p.sha}`, was = seen?.[key];
    next[key] = p.checks || '';
    if (!seen || !['pass', 'fail'].includes(p.checks)) continue;
    if (was === 'pass' || was === 'fail') continue; // already finished at the last look
    // A head commit not seen before whose checks already finished (pushed and checked between two looks) counts too.
    if (on === 'done' || on === p.checks) fire.push(p);
  }
  return { fire, next };
}
// The query for a repository's open pull requests with their head commit's checks (GitHub GraphQL).
export function checksQuery(repo) {
  const [owner, name] = repo.split('/');
  return `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequests(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number title url headRefOid commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } } } } } }`;
}

// ---------- files ----------
// Changes that never count: version control, dependencies and editors' own files.
const NOISE = /(^|[\\/])(\.git|node_modules|\.svn|\.hg|__pycache__|\.DS_Store|Thumbs\.db)([\\/]|$)|~$|\.swp$|\.tmp$/i;
export const fileCounts = (name) => !!name && !NOISE.test(String(name));
// How long a burst of changes is let settle before a run starts, so saving many files starts one run.
export const SETTLE_MS = 10000;

// ---------- what a run is told ----------
// The note under the task in the run's chat: which job started it and what happened. what: { pr } for checks, or
// { files: [names] } for a change.
export function triggerContext(agent, deskName, t, what = {}) {
  const job = t.title ? `its job "${t.title}"` : 'one of its jobs';
  if (t.kind === 'checks' && what.pr) {
    const p = what.pr;
    return `(From Docket: this session is a run of the agent "${agent.name}" on ${deskName}, started by ${job}: the checks of pull request #${p.number} "${clip(p.title, 120)}" in ${t.repo} ${p.checks === 'pass' ? 'passed' : 'failed'} (${p.url}). The message above is the task that job, which the user set up, gives each run.)`;
  }
  const files = (what.files || []).slice(0, 20);
  const more = (what.files || []).length > files.length ? `, and ${what.files.length - files.length} more` : '';
  return `(From Docket: this session is a run of the agent "${agent.name}" on ${deskName}, started by ${job}: ${t.path} changed${files.length ? ` (${files.join(', ')}${more})` : ''}. The message above is the task that job, which the user set up, gives each run.)`;
}
