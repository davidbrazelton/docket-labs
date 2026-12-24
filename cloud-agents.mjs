// Cloud agents (#1399, step 3): an agent that runs on Anthropic's cloud (Claude Managed Agents, beta) instead of this
// computer. Its setup is a Managed Agent and an environment on the desk's own Anthropic API key, kept in step from
// Docket (updated, never made again); each run is a Managed Agents session that Docket follows as a session of the desk
// (engine 'cloud'), and its schedule is a scheduled deployment, which runs while this computer is off. This file holds
// what can be tested without the API: the key's store, what Docket sends for an agent, an environment and a schedule,
// how its rules become the toolset's permission policy, how the run's events read as the messages a session shows, its
// budget and its cost rows. The calls themselves are in server.mjs, through the Anthropic SDK.
import fs from 'node:fs';
import { STOPS } from './pilot.mjs';

// The beta every call here goes under (the SDK adds it on client.beta.agents, environments, sessions, deployments and
// deployment_runs; a files list by session needs it named).
export const CLOUD_BETA = 'managed-agents-2026-04-01';
export const TOOLSET = 'agent_toolset_20260401';
export const CLOUD_MODELS = [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']];
// Where its sandbox may reach: nothing outside (the web tools too reach only the sites listed), the package registries,
// or the open internet. hosts: sites it may reach either way.
export const NETWORKS = { closed: 'No internet', packages: 'Package registries', open: 'Open internet' };
export const consoleSession = (id) => `https://platform.claude.com/workspaces/default/sessions/${encodeURIComponent(id)}`;
// What a run writes here, the person can download from its chat.
export const OUTPUTS = '/mnt/session/outputs';

// ---------- the desk's API key: kept in one file on this computer, never logged or sent to the page ----------
// file: data/cloud-keys.json ({ deskId: key }), readable by this user only.
export function keyStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } };
  const write = (all) => { fs.writeFileSync(file + '.tmp', JSON.stringify(all), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); try { fs.chmodSync(file, 0o600); } catch {} };
  return {
    get: (desk) => read()[desk] || '',
    has: (desk) => !!read()[desk],
    set(desk, key) { const all = read(); all[desk] = key; write(all); },
    remove(desk) { const all = read(); if (desk in all) { delete all[desk]; write(all); } },
  };
}
// A pasted key, checked for shape only (the API says whether it works). Throws with a message for the person.
export function cleanKey(raw) {
  const k = String(raw ?? '').trim();
  if (!k) throw new Error('Paste the API key.');
  if (/\s/.test(k) || !/^sk-ant-/.test(k) || k.length < 40) throw new Error('That does not look like an Anthropic API key: it starts with sk-ant- and has no spaces. Make one in the Claude Console under API keys.');
  if (/^sk-ant-admin/.test(k)) throw new Error('That is an Admin key. Cloud agents need an ordinary API key.');
  return k;
}
// What a refused call means for the person. err: the SDK's APIError (status) or any error.
export function keyProblem(err) {
  const st = err?.status;
  if (st === 401) return 'The API turned this key down (401): it is wrong, or was deleted. Make a new one in the Claude Console under API keys.';
  if (st === 403) return 'The key works, but its account has no access to Managed Agents (403). It is in beta: ask for access, or use a key from an account that has it.';
  if (st === 429) return 'The API is busy for this account (429). Try again in a minute.';
  if (st) return `The API answered ${st}: ${apiMessage(err)}`;
  return `Could not reach the API: ${err?.message || err}`;
}
export const apiMessage = (err) => String(err?.error?.error?.message || err?.error?.message || err?.message || err).replace(/^\d{3}\s+/, '').slice(0, 300);

// ---------- an agent's cloud setup ----------
const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
// The cloud part of an agent as saved, from what the page sent, checked. was: the agent it changes. Throws with a
// message for the person.
export function cleanCloud(raw = {}, was = null) {
  const pick = (k) => (raw[k] !== undefined ? raw[k] : was?.[k]);
  const model = String(pick('model') || CLOUD_MODELS[0][0]);
  if (!CLOUD_MODELS.some(([m]) => m === model)) throw new Error(`Pick one of the models: ${CLOUD_MODELS.map(([, n]) => n).join(', ')}.`);
  const w = pick('web') || {};
  const web = { search: !!w.search, fetch: !!w.fetch };
  const network = String(pick('network') || 'closed');
  if (!NETWORKS[network]) throw new Error('Pick where its sandbox may reach.');
  const hostsRaw = pick('hosts');
  const hosts = [...new Set((Array.isArray(hostsRaw) ? hostsRaw : String(hostsRaw || '').split(/[\s,]+/)).map((h) => String(h).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')).filter(Boolean))];
  const badHost = hosts.find((h) => !HOST.test(h) || /(^|\.)(localhost|local|internal)$/.test(h));
  if (badHost) throw new Error(`${badHost} is not a site name like example.com or *.example.com.`);
  if (hosts.length > 64) throw new Error('List at most 64 sites.');
  const b = pick('runBudget'), runBudget = b === undefined || b === null || b === '' ? undefined : Math.round(Number(b) * 100) / 100;
  if (runBudget !== undefined && (!Number.isFinite(runBudget) || runBudget < 0.1 || runBudget > 500)) throw new Error('The limit per run is a dollar amount from 0.10 to 500, or blank for none.');
  return { model, web, network, hosts, ...(runBudget !== undefined ? { runBudget } : {}) };
}
// Its rules as the toolset's permission policies. Reading and searching files stay in its own sandbox and never ask.
// Writing files in the sandbox goes ahead when permission prompts are Allow. The shell and the web can reach outside
// services, delete or read secrets, so they go ahead only when, on top of that, every hard stop they could touch is
// Allow; otherwise each call waits for an answer (an Allow? card, which Docket answers under the same rules while
// it runs, agentLook, or the person). rules: cleanAgentRules' shape.
const SHELL_STOPS = ['merge', 'push', 'money', 'secrets', 'signin', 'delete', 'outside', 'remote'];
export function toolsetFor(rules, web = {}) {
  const ask = { type: 'always_ask' }, allow = { type: 'always_allow' };
  const go = rules?.kinds?.permission === 'allow';
  const shell = go && SHELL_STOPS.every((k) => rules?.stops?.[k] === 'allow');
  const outside = go && rules?.stops?.outside === 'allow';
  const cfg = (name, enabled, policy) => ({ name, enabled, ...(enabled ? { permission_policy: policy } : {}) });
  return {
    type: TOOLSET,
    default_config: { enabled: false, permission_policy: ask },
    configs: [
      cfg('read', true, allow), cfg('glob', true, allow), cfg('grep', true, allow),
      cfg('write', true, go ? allow : ask), cfg('edit', true, go ? allow : ask),
      cfg('bash', true, shell ? allow : ask),
      cfg('web_search', !!web.search, outside ? allow : ask), cfg('web_fetch', !!web.fetch, outside ? allow : ask),
    ],
  };
}
// One line for its page: what its calls do without an answer.
export function policyLine(rules, web = {}) {
  const t = toolsetFor(rules, web).configs.filter((c) => c.enabled);
  const free = t.filter((c) => c.permission_policy.type === 'always_allow').map((c) => c.name), asks = t.filter((c) => c.permission_policy.type === 'always_ask').map((c) => c.name);
  return `Runs without asking: ${free.join(', ') || 'nothing'}${asks.length ? `. Waits for an answer: ${asks.join(', ')}` : ''}.`;
}
// What its runs are told, on top of its role.
export function cloudSystem(a, deskName) {
  return `${a.role ? `${a.role}

---
` : ''}You are the agent "${a.name}", set up in Docket (the user's session portal) for the desk ${deskName}, running on Anthropic's cloud in a sandbox of your own: you cannot reach the user's computer, its files or its sign-ins. Each run is handed one task. Nobody may be watching as you work; some tool calls wait for the user's approval. Write every file the user should get in ${OUTPUTS}/ (make the folder if needed): they can download those from the run's chat when you finish. End your reply with what you did and which files you made.`;
}
// The Managed Agent Docket keeps for it (POST /v1/agents, and the same body to update it).
export function agentBody(a, deskName) {
  return {
    name: String(a.name).slice(0, 256),
    description: `Docket agent on ${deskName}`.slice(0, 2048),
    model: { id: a.model },
    system: cloudSystem(a, deskName),
    tools: [toolsetFor(a.rules, a.web)],
    metadata: { docket_agent: a.id, docket_desk: String(a.desk || '').slice(0, 500) },
  };
}
// Its environment: a cloud sandbox whose network is the setup's.
export function envBody(a) {
  const networking = a.network === 'open' ? { type: 'unrestricted' }
    : { type: 'limited', ...(a.network === 'packages' ? { allow_package_managers: true } : {}), ...(a.hosts?.length ? { allowed_hosts: a.hosts } : {}) };
  return { name: `docket-${a.id}`, description: `Docket: sandbox of the agent ${a.name}`.slice(0, 2048), config: { type: 'cloud', networking } };
}
// A run's budget: the smaller of its limit per run and what is left of its daily limit, in cents, or null for none.
// Returns { budget, cents } or { left: 0 } when nothing is left.
export function runBudget({ perRun, cap, spent = 0 }) {
  const left = Number.isFinite(cap) ? cap - spent : Infinity;
  const dollars = Math.min(perRun ?? Infinity, left);
  if (!Number.isFinite(dollars)) return { budget: null };
  const cents = Math.floor(dollars * 100 + 1e-6);
  if (cents < 1) return { left: 0 };
  return { budget: { type: 'limit', max_list_cost: { amount: String(cents), currency: 'USD' } }, cents };
}
// Its schedule as a scheduled deployment: the agent's latest version, its environment, the task each run gets, the cron
// in this computer's time zone and its limit per run.
export function deploymentBody(a, { cron, task, timezone, budget }) {
  return {
    name: `${a.name}: schedule`.slice(0, 256),
    agent: a.cloud.agentId,
    environment_id: a.cloud.envId,
    initial_events: [{ type: 'user.message', content: [{ type: 'text', text: task }] }],
    schedule: { type: 'cron', expression: cron, timezone },
    ...(budget ? { budget } : {}),
    metadata: { docket_agent: a.id },
  };
}
// An agent on the API account that Docket did not make, as the list shows it (read-only).
export function outsideAgent(x) {
  return { id: String(x.id), name: x.name || x.id, model: typeof x.model === 'string' ? x.model : x.model?.id || '', version: x.version || 0,
    description: String(x.description || '').slice(0, 300), archived: !!x.archived_at, docket: x.metadata?.docket_agent || '' };
}

// ---------- a run's events, read as the messages a Docket session shows ----------
// The sandbox's tools under the names Docket's chat knows (and the hard stops read: Bash's command, for one).
const TOOL_NAMES = { bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', glob: 'Glob', grep: 'Grep', web_fetch: 'WebFetch', web_search: 'WebSearch' };
export const toolName = (ev) => ev.type === 'agent.mcp_tool_use' ? `mcp__${ev.mcp_server_name || 'cloud'}__${ev.name}` : TOOL_NAMES[ev.name] || ev.name;
// The sandbox's inputs in the shape Docket's labels read (path to file_path, for one).
function toolInput(name, input = {}) {
  const i = { ...input };
  if (i.path && !i.file_path && ['read', 'write', 'edit'].includes(name)) i.file_path = i.path;
  return i;
}
const textOf = (content) => (content || []).map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : b.type === 'document' ? '[document]' : '')).filter(Boolean).join('\n');
const STOP_WORDS = {
  retries_exhausted: 'The run stopped: its requests failed again after retries.',
  budget_reached: 'The run paused: it reached its budget (its limit per run, or what was left of its daily limit). Raise the limit in its setup and hand it a new task.',
};
// One event to what Docket does with it: { msgs } (messages for the chat, as Claude Code's), { ask } (a tool call waiting
// for an answer), { status }, { end: { ok, text } } (the turn ended), { terminated }, { note }, { user } (a message the
// run got that Docket did not send, as a scheduled run's task), { usage }. ctx: { model, sent: Set of event ids Docket sent }.
export function readEvent(ev, ctx = {}) {
  const out = {};
  switch (ev.type) {
    case 'agent.message':
      out.msgs = [{ type: 'assistant', message: { id: ev.id, role: 'assistant', model: ctx.model || '', content: (ev.content || []).filter((b) => b.type === 'text') } }];
      break;
    case 'agent.tool_use': case 'agent.mcp_tool_use': {
      const name = toolName(ev), input = toolInput(ev.name, ev.input);
      out.msgs = [{ type: 'assistant', message: { id: ev.id, role: 'assistant', model: ctx.model || '', content: [{ type: 'tool_use', id: ev.id, name, input }] } }];
      if (ev.evaluated_permission === 'ask') out.ask = { id: ev.id, name, input };
      break;
    }
    case 'agent.custom_tool_use': // none are defined; answered as an error so the run does not hang
      out.custom = { id: ev.id, name: ev.name };
      break;
    case 'agent.tool_result': case 'agent.mcp_tool_result':
      out.msgs = [{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ev.tool_use_id || ev.mcp_tool_use_id, content: textOf(ev.content) || (ev.is_error ? 'Error' : ''), is_error: !!ev.is_error }] } }];
      break;
    case 'user.message':
      if (!ctx.sent?.has(ev.id)) out.user = textOf(ev.content);
      break;
    case 'session.status_running': out.status = 'running'; break;
    case 'session.status_rescheduled': out.status = 'running'; out.note = 'The run hit an error and is being started again'; break;
    case 'session.status_idle': {
      const why = ev.stop_reason?.type;
      if (why === 'requires_action') { out.status = 'requires_action'; break; }
      out.end = why === 'end_turn' || !why ? { ok: true } : { ok: false, text: STOP_WORDS[why] || `The run stopped (${why}).` };
      break;
    }
    case 'session.status_terminated': out.terminated = true; break;
    case 'session.error': out.note = `Error in the run: ${ev.error?.message || ev.error?.type || 'unknown'}`; break;
    case 'agent.thread_context_compacted': out.note = 'The run compacted its context'; break;
    case 'session.usage': out.usage = ev; break;
    default: break;
  }
  return out;
}
// List prices per million tokens (input, output) of the models a cloud agent can run on, and the sandbox's running time.
const LIST = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] }, PER_HOUR = 0.08;
// The run's spend so far from a usage object (the session's, or a session.usage event): dollars at list price, and tokens.
// The API gives its list cost rounded to the cent, so a small run reads $0.00: then the tokens are priced here instead.
export function usageOf(u, model) {
  if (!u) return null;
  const x = u.list_cost ? u : u.usage || u;
  const cents = Number(x.list_cost?.amount);
  const t = { input: x.input_tokens || 0, output: x.output_tokens || 0, cacheRead: x.cache_read_input_tokens || 0,
    cacheWrite: (x.cache_creation?.ephemeral_5m_input_tokens || 0) + (x.cache_creation?.ephemeral_1h_input_tokens || 0), cacheWrite1h: x.cache_creation?.ephemeral_1h_input_tokens || 0 };
  const [i, o] = LIST[model] || [0, 0];
  const priced = (t.input * i + t.output * o + t.cacheRead * i * 0.1 + (t.cacheWrite - t.cacheWrite1h) * i * 1.25 + t.cacheWrite1h * i * 2) / 1e6 + (x.active_seconds || 0) / 3600 * PER_HOUR;
  return { dollars: Number.isFinite(cents) && cents > 0 ? cents / 100 : Math.round(priced * 1e6) / 1e6, ...t };
}
// Its cost rows (the shape costs.mjs gives a session's), one per day: what each day added (seen: what the rows held
// before, now: the run's total). Billed to the desk's API key at list price, never the claude.ai plan.
export const API_BILLED = 'Anthropic API (cloud agents)';
const localDate = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function addCost(rows = [], { client, sessionId, title, model, at = Date.now(), now, seen, turns = 0 }) {
  const day = localDate(at), d = (k) => Math.max(0, (now?.[k] || 0) - (seen?.[k] || 0));
  let r = rows.find((x) => x.Date === day && x.Model === model);
  if (!r) {
    r = { Client: client, SessionId: sessionId, Date: day, Title: (title || '(untitled)').slice(0, 60), Source: 'main', Model: model,
      Turns: 0, Agents: 0, CacheExpiry: 0, Compacting: 0, ToolCalls: 0, FilesTouched: 0, AvgTokensPerTurn: 0,
      InputTokens: 0, OutputTokens: 0, CacheRead: 0, CacheCreate: 0, CacheCreate1h: 0, Cost: 0, PersonalCost: 0,
      BilledProfile: API_BILLED, ProfileInferred: 0, Connection: 'api',
      HypotheticalCost: 0, CacheSaved: 0, Brand: 'cloud', AgentSeconds: 0, WaitSeconds: 0, UserSeconds: 0, LinesAdded: 0, LinesRemoved: 0, Cause: 'cloud agent',
      Starts: 0, StartCost: 0, Child: 0, ShortChild: 0 };
    rows = [...rows, r];
  }
  r.Turns += turns; r.Title = (title || r.Title).slice(0, 60);
  r.InputTokens += d('input'); r.OutputTokens += d('output'); r.CacheRead += d('cacheRead'); r.CacheCreate += d('cacheWrite'); r.CacheCreate1h += d('cacheWrite1h');
  r.Cost = Math.round((r.Cost + d('dollars')) * 10000) / 10000;
  r.HypotheticalCost = r.Cost;
  r.AvgTokensPerTurn = r.Turns ? Math.round((r.InputTokens + r.OutputTokens + r.CacheRead + r.CacheCreate) / r.Turns) : 0;
  return rows;
}
// The note under a task handed to a cloud run (Docket's own words; the run reads them as part of its message).
export function cloudHanded(a, deskName, by) {
  if (by?.scheduled) return '';
  return by?.title ? `(From Docket: this task was handed to you by the session "${by.title}" on the desk ${deskName}, which gets your finished turns as reports.)` : '';
}
// Which of a run's output files are new: files the API lists for the session that Docket has not saved yet.
export const newFiles = (listed = [], had = []) => listed.filter((f) => f.downloadable !== false && !had.includes(f.id));
// A file name safe to save on this computer.
export const safeName = (n) => String(n || 'file').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
// A hard stop is named in the toolset's note on the page: used by the tests to keep the two lists in step.
export const SHELL_STOP_KEYS = SHELL_STOPS.filter((k) => k in STOPS);

// ---------- the cloud check (#1472) ----------
// Before Anthropic cloud is picked for an agent, Docket reads its role and jobs for what only this computer has: paths to
// files and folders here, ⚡ jobs that watch a file or folder, and tools that are Docket's own or run on this computer.
// draft: { role, jobs: [{ title, task }], triggers: [{ kind, title, path }], folder }. Returns [{ what, why }], one per
// thing found (at most a few of each), for "Won't work in the cloud".
const WIN_PATH = /(?:^|[\s"'(`])((?:[A-Za-z]:[\\/]|\\\\[\w.-]+\\)[^\s"'`)<>|]*)/g;
const UNIX_PATH = /(?:^|[\s"'(`])((?:~\/|\/)(?![\s/])[\w.@-]+(?:\/[\w.@-]*)*)/g;
const LOCAL_TOOLS = [
  [/\bmcp__portal__\w+|\b(?:start_session|send_to_session|send_to_agent|present_file|wait_until|recycle)\b/i, "Docket's own tools"],
  [/\bmcp__playwright__\w+|\bprivate browser\b|\bplaywright\b/i, "Docket's private browser"],
  [/\bthis (?:computer|pc|machine|laptop)\b|\bmy (?:desktop|downloads folder|documents folder)\b/i, 'this computer'],
];
const UNIX_ROOTS = /^\/(?:Users|home|mnt|Volumes|var|srv|opt|tmp|etc|usr|private|data|work|projects?)\b/i;
export function cloudCheck(draft = {}) {
  const out = [], seen = new Set();
  const add = (what, why) => { const k = what + why; if (!seen.has(k) && out.length < 8) { seen.add(k); out.push({ what, why }); } };
  const texts = [['Its role', draft.role], ...(draft.jobs || []).map((j, i) => [`Its job "${j.title || `#${i + 1}`}"`, j.task]), ...(draft.triggers || []).map((t, i) => [`Its job "${t.title || `⚡ #${i + 1}`}"`, t.task])];
  for (const [who, text] of texts) {
    const s = String(text || '');
    for (const m of s.matchAll(WIN_PATH)) add(`${who} reads ${m[1].replace(/[.,;:]+$/, '')}`, 'a folder or file on this computer');
    for (const m of s.matchAll(UNIX_PATH)) {
      const p = m[1].replace(/[.,;:]+$/, ''), before = s.slice(Math.max(0, m.index - 8), m.index + 1);
      if (/https?:|:\/$/.test(before) || p.length < 3) continue; // part of a web address
      if (p.startsWith('~/') || UNIX_ROOTS.test(p) || /^\/[\w.-]+$/.test(p)) add(`${who} reads ${p}`, 'a folder or file on this computer');
    }
    for (const [re, name] of LOCAL_TOOLS) if (re.test(s)) add(`${who} uses ${name}`, 'only on this computer');
  }
  for (const t of draft.triggers || []) if (t.kind === 'files') add(`Its job "${t.title || 'When a file or folder changes'}" watches ${t.path || 'a file here'}`, 'it watches this computer');
  if (String(draft.folder || '').trim()) add(`It works in ${draft.folder}`, 'a folder on this computer');
  return out;
}
// What Anthropic cloud is, in one line, where it is picked.
export const CLOUD_LINE = 'Works in your online tools and runs with this computer off. Needs an API key and bills at API prices, not your plan.';
