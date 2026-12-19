// What Docket offers on a step Claude Code's Auto mode turned down (#1285): the permission rule that would let it run
// next time (allowRule), shown on the refused line and applied through a settings card (suggest_settings, #1239), and
// whether the refusal more likely comes from how Docket set the session up than from what the session tried
// (docketCause), in which case allowing it only hides the problem. Kept apart from the server so it can be tested.
import path from 'node:path';
import { ruleError } from './terminal-commands.mjs';

// Whether a command joins several with && || ; or | outside quotes (#1754). A redirect like 2>&1 or &> is not a join.
export function joinedCommand(c) {
  const bare = String(c || '').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '').replace(/\d*>&\d*|&>/g, '');
  return /[;|]|&&/.test(bare);
}

// The rule for permissions.allow that lets this one step run, or '' when there is no narrow one to offer. An MCP tool
// is allowed by name. A command only as it is, word for word: Auto mode drops broad Bash and PowerShell rules anyway, and
// a blanket one would let any command through. Not a joined command: Claude Code checks each part of it on its own, so a
// rule naming the whole line never matches and the retry is refused again (#1754). A web fetch for its site. Anything
// else (file edits, writes) gets none: a rule broad enough to be worth a click would let every edit through.
export function allowRule(name, input = {}) {
  const n = String(name || '');
  let rule = '';
  if (/^mcp__\w[\w-]*__\w[\w-]*$/.test(n)) rule = n;
  else if ((n === 'Bash' || n === 'PowerShell') && typeof input?.command === 'string') {
    const c = input.command.trim();
    if (c && c.length <= 300 && !/[\r\n()]/.test(c) && !joinedCommand(c)) rule = `${n}(${c})`;
  } else if (n === 'WebFetch' && typeof input?.url === 'string') {
    try { const host = new URL(input.url).hostname; if (host) rule = `WebFetch(domain:${host})`; } catch {}
  }
  return rule && !ruleError(rule) ? rule : '';
}

// The merge patch for the settings file as it is now (currentText, '' for none) that adds rule to permissions.allow, or
// '' when the file has it already. The whole list goes in the patch: a merge patch replaces a list, it does not add to it.
export function allowPatch(currentText, rule) {
  let cur = {};
  try { cur = String(currentText || '').trim() ? JSON.parse(String(currentText).replace(/^﻿/, '')) : {}; } catch { cur = {}; }
  const allow = Array.isArray(cur?.permissions?.allow) ? cur.permissions.allow : [];
  if (allow.includes(rule)) return '';
  return JSON.stringify({ permissions: { allow: [...allow, rule] } });
}

// Whether a permissions.allow list lets through the step that rule (allowRule's) was offered for (#1674): the rule
// itself, the bare tool, an MCP server's tools (mcp__srv, mcp__srv__*), or a prefix rule (Bash(gh pr:*), Bash(gh pr *))
// for a command with no && ; | or substitution in it, since Claude Code checks each part of those on its own.
export function ruleCovers(allow, rule) {
  if (!rule || !Array.isArray(allow)) return false;
  const m = /^(\w+)\((.*)\)$/s.exec(rule), srv = /^(mcp__\w[\w-]*?)__\w[\w-]*$/.exec(rule)?.[1];
  for (const a of allow) {
    if (typeof a !== 'string') continue;
    if (a === rule || (srv && (a === srv || a === srv + '__*'))) return true;
    if (!m || m[1] === 'WebFetch') continue;
    if (a === m[1]) return true;
    const p = /^(\w+)\((.*?)(:\*| \*|\*)\)$/s.exec(a), cmd = m[2];
    if (!p || p[1] !== m[1] || /[;&|`<>]|\$\(/.test(cmd)) continue;
    if (p[3] === '*' ? cmd.startsWith(p[2]) : cmd === p[2] || cmd.startsWith(p[2] + ' ')) return true;
  }
  return false;
}

// What Docket tells the session once the person applied the rule for a step Auto mode turned down (#1297): try it again,
// the same way, since the rule now lets it through. Claude Code takes permission changes in while it runs, so no restart.
export function retryNotice(step, rule, file) {
  return `The user allowed ${step}, which Auto mode turned down: ${rule} is now in ${file}. Try that step again now, the same way, and carry on with the task. If it is refused again, end the turn saying so; do not work around it.`;
}

// Every string in a tool's input, however deep.
function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}
const inside = (p, folder, P) => {
  const a = P.resolve(p).toLowerCase(), b = P.resolve(folder).toLowerCase();
  return a === b || a.startsWith(b.endsWith(P.sep) ? b : b + P.sep);
};

// The categories of an Auto mode refusal that can be about how Docket set a session up rather than about what the step
// does: a session's step that touches its overseer reads as undermining it.
const SETUP_REASON = /oversight|self[- ]?modif|tamper/i;

// Why a refused step looks like Docket's doing rather than the session's, or ''. folders: Docket's own (its folder, its
// data, its uploads). A step of Docket's own tools, or one that names a path in Docket's folders: Auto mode reads a
// session touching those as one tampering with its overseer. A path counts on its own (file_path) or as a word of a
// command. A folder the session works in (cwd) does not count: a session on Docket itself is meant to touch it. A step of
// the private browser Docket gives each session only when the refusal is about that setup (#1293): it names Docket's
// folders, or reason (Auto mode's category, when known) is one like Undermining Oversight. A click refused as
// Destructive or Unwanted Actions is about what it would do on the site, not about Docket.
export function docketCause({ name, input, reason, folders = [], cwd = '', platform = process.platform }) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const n = String(name || '');
  if (n.startsWith('mcp__portal__')) return "it is one of Docket's own tools, which Docket's sessions are meant to use";
  const theirs = folders.filter((f) => f && !(cwd && inside(cwd, f, P)));
  const words = strings(input).flatMap((s) => s.split(/[\s"'`;|&()<>,=]+/));
  const hit = words.find((s) => s && P.isAbsolute(s) && theirs.some((f) => inside(s, f, P)));
  if (n.startsWith('mcp__playwright__')) {
    if (!hit && reason && !SETUP_REASON.test(reason)) return '';
    return `it is the private browser Docket gives each session${hit ? `, and it names ${hit.slice(0, 200)} inside Docket's own folders` : ''}, so how Docket sets that browser up is the likely cause`;
  }
  return hit ? `it names ${hit.slice(0, 200)}, inside Docket's own folders, which a session should not have to touch` : '';
}

// What a refused step's line offers: { rule, docket }, the allow rule ('' for none) and docketCause. Allow stays for
// Docket's own tools and its browser when the refusal is Docket's doing, whose rule names only that tool, so the work goes
// on while it is reported; not for a step that names a path in Docket's folders, where allowing would let sessions touch
// Docket; and not for a browser step refused for what it does (#1293), where the tool's rule would let every click,
// typing or script on every site through. That one gets only Ask before acting, so the person approves the one step.
export function refusalOffer({ name, input, reason, folders, cwd, platform }) {
  const n = String(name || '');
  const docket = docketCause({ name: n, input, reason, folders, cwd, platform });
  const rule = (docket ? /^mcp__(portal|playwright)__/.test(n) : !n.startsWith('mcp__playwright__')) ? allowRule(n, input) : '';
  return { rule, docket };
}

// The names Docket's mode menu gives Claude Code's permission modes, for what it tells a session.
export const MODE_NAMES = { default: 'Ask before acting', acceptEdits: 'Accept edits', plan: 'Plan mode', auto: 'Auto', dontAsk: "Don't ask", bypassPermissions: 'Bypass permissions' };
const modeName = (m) => MODE_NAMES[m] || m;

// Whether a refused step's line offers Ask me for this step, for a session now in mode: one Auto mode turned down with no
// rule, while the session is in Auto (#1302); or one Claude Code refused because no one could answer its prompt (surface,
// #1310), in any mode but the two where that cannot help (Ask before acting asks already; Plan mode refuses it anyway).
export function askOffered(note, mode) {
  if (!note || note.rule) return false;
  if (note.source === 'auto') return mode === 'auto';
  if (note.source === 'surface') return !!mode && mode !== 'default' && mode !== 'plan';
  return false;
}

// Ask me for this step (#1302), for a refusal with no rule to offer: Docket puts the session in Ask before acting and
// tells it to try the step again, so the person approves that one step in the ordinary permission prompt. back: the mode
// it goes back to afterwards. surface: Claude Code refused it because no one could answer (#1310), and told the session
// not to try again in this session, which no longer holds now that someone can.
export function askNotice(step, { back = 'auto', surface = false } = {}) {
  const name = modeName(back);
  if (surface) return `The user chose to approve ${step} themselves: it was refused because no one could answer its prompt in ${name}. This session is in Ask before acting until that step is answered, so the user can answer it now, then Docket puts it back in ${name}. Try that step again now, exactly the same way, so the user gets the permission prompt for it: the refusal's "do not retry in this session" no longer applies, since someone can answer now. Carry on with the task. If the user declines it, end the turn saying so; do not work around it.`;
  return `The user chose to approve ${step}, which Auto mode turned down, themselves: this session is in Ask before acting until that step is answered, then Docket puts it back in ${name}. Try that step again now, exactly the same way, so the user gets the permission prompt for it, and carry on with the task. If the user declines it, end the turn saying so; do not work around it.`;
}

// Whether an Ask me for this step is over, so Docket puts the session back in the mode it was in: once the notice reached the session
// (sent), the first permission prompt for the refused tool that the person answers (a question form or a plan is not
// that step), or the end of the turn, whichever comes first. An allowed prompt (the caller sets a.allowed) ends it only
// once a step of that tool has run (ran: its name): some tools check the mode again as they run, and in the mode it
// was in they refuse the step again (#1310).
export function askOnceEnds(a, { tool = '', ran = '', turnEnded = false } = {}) {
  if (!a?.sent) return false;
  if (turnEnded) return true;
  if (ran) return !!a.allowed && (!a.tool || a.tool === ran);
  return !!tool && tool !== 'AskUserQuestion' && tool !== 'ExitPlanMode' && (!a.tool || a.tool === tool);
}

// ---------- the Allow? card (#1326) ----------
// On a desk set to "When Auto mode stops a step: Ask me right away" (on unless refusalAsk is false), a refusal with no
// rule to offer and no sign of Docket's doing becomes a yellow Allow? card in plain words: what the step does, why Auto
// mode stopped it, and why the session wanted it. Allow once is Ask me for this step with the prompt answered for the
// person, but only for the very step they approved (askOnceAllows); Don't allow tells the session not to work around it.
export const refusalAskOn = (client) => client?.refusalAsk !== false;

// Why Auto mode stopped a step, one plain sentence per category of its reason, and one for a category not known here.
const REASONS = [
  [/exfiltrat|data (leak|transfer|export)|send(ing)? data/i, 'It could send your files or data to somewhere outside this computer.'],
  [/unauthori[sz]ed|credential|secret|password|token/i, "It reaches something the session wasn't clearly given access to, such as accounts, keys or other people's files."],
  [/oversight|self[- ]?modif|tamper|monitor/i, 'It changes the settings, tools or files that keep watch over the session, so you should look first.'],
  [/destruct|irreversib|delet|data loss/i, 'It could delete or overwrite things in a way that is hard to undo.'],
  [/security|weaken|privilege|escalat|sandbox/i, "It loosens a security protection or raises the session's own permissions."],
  [/external|outward|publish|third[- ]party|network/i, 'It acts outside this computer, where others can see it or it cannot be taken back.'],
  [/unwanted|scope|unrequested|not (asked|requested)|beyond/i, 'It goes further than what you asked for, so Auto mode wants you to confirm it.'],
];
export const REASON_OTHER = 'Auto mode judged it riskier than a session should do on its own, so it leaves the choice to you.';
export function reasonText(reason) {
  const r = String(reason || '');
  return (REASONS.find(([re]) => re.test(r)) || [, REASON_OTHER])[1];
}

// What the step does, in the step's own words where it has them (a command's description), else from its tool.
export function stepDoes(name, input = {}, label = '') {
  const n = String(name || ''), clipped = (t) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > 200 ? t.slice(0, 200) + '…' : t; };
  if (typeof input?.description === 'string' && input.description.trim()) return clipped(input.description);
  const file = input?.file_path || input?.notebook_path || input?.path;
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(n) && file) return clipped(`Change the file ${file}`);
  if (n === 'Write' && file) return clipped(`Write the file ${file}`);
  if (n === 'Read' && file) return clipped(`Read the file ${file}`);
  if (n === 'WebFetch' && input?.url) return clipped(`Read the page ${input.url}`);
  if ((n === 'Bash' || n === 'PowerShell') && input?.command) return clipped(`Run a command: ${input.command}`);
  const m = n.match(/^mcp__(\w[\w-]*?)__(\w[\w-]*)$/);
  if (m) return clipped(`Use ${m[2].replace(/_/g, ' ')} (from ${m[1]})${label ? `: ${label}` : ''}`);
  return clipped(`${n}${label ? ` ${label}` : ''}`);
}

// A value with its object keys in order, so two inputs compare by what they say, not how they were written.
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
export const sameInput = (a, b) => JSON.stringify(sorted(a ?? {})) === JSON.stringify(sorted(b ?? {}));
// What of a step's input a standing approval holds to (#1597): all of it, but a shell command's description, which is
// the session's own words for it and changes from one run to the next while the command it runs does not.
export function stepInput(tool, input) {
  if ((tool === 'Bash' || tool === 'PowerShell') && input && typeof input === 'object') { const { description, ...rest } = input; return rest; }
  return input ?? {};
}
// Whether a step is the very one approved (#1597, and #1327 later): the same tool, the same input (stepInput) and the
// same folder, nothing similar. A folder compares as a full path, without case on Windows. a, b: { tool, input, cwd }.
export function sameStep(a, b, platform = process.platform) {
  if (!a?.tool || a.tool !== b?.tool || !a.cwd || !b.cwd) return false;
  const P = platform === 'win32' ? path.win32 : path.posix, dir = (d) => { const r = P.resolve(String(d)).replace(/[\\/]+$/, ''); return platform === 'win32' ? r.toLowerCase() : r; };
  return dir(a.cwd) === dir(b.cwd) && sameInput(stepInput(a.tool, a.input), stepInput(b.tool, b.input));
}

// Whether Docket answers a permission prompt itself after Allow once: only once the session heard it was allowed (sent),
// only for an Allow once (approved, not Ask me for this step), and only for the same tool with the same input. Any other
// prompt, or the same tool with a changed input, goes to the person as usual.
export function askOnceAllows(a, { tool = '', input } = {}) {
  return !!(a?.sent && a.approved && a.tool && a.tool === tool && sameInput(a.input, input));
}

// While a standing approval holds an agent's run in Ask before acting for its retry (#1597), what Docket does with a
// permission prompt: 'allow' for the approved step itself (sent or not: the run may retry before the notice reaches it),
// 'hold' for any other step, which is turned down with holdNotice rather than left waiting on a person nobody may be,
// and '' for a question form or a plan, or when no standing approval holds it.
export function standingHold(a, { tool = '', input } = {}) {
  if (!a?.standing || !a.approved || !a.tool) return '';
  if (a.tool === tool && sameInput(stepInput(tool, a.input), stepInput(tool, input))) return 'allow';
  return tool === 'AskUserQuestion' || tool === 'ExitPlanMode' ? '' : 'hold';
}
export const holdNotice = (step) => `Not run yet: Docket first lets through the step the user approved for every run of this agent, ${step}, which Auto mode turned down. Try that step again now, exactly the same way (the same tool and the same input); this session goes back to Auto once it has run. Then try this step again.`;

// What Docket tells the session after Allow once (it then answers that one prompt itself) and after Don't allow.
export function allowOnceNotice(step) {
  return `The user allowed ${step}, which Auto mode turned down, once, on its Allow? card: this session is in Ask before acting until that step runs, then Docket puts it back in Auto. Try that step again now, exactly the same way (the same tool and the same input), and Docket lets it through without another prompt; carry on with the task. A changed step goes to the user as a normal permission prompt.`;
}
// What a run hears when a standing approval of its agent lets a refused step through (#1597), or the person just gave one.
export function standingNotice(step, agent, { now = false } = {}) {
  return `${now ? `The user allowed ${step}, which Auto mode turned down, for every run of the agent "${agent}" from now on, on its Allow? card` : `Auto mode turned down ${step}, and the user approved that very step for every run of the agent "${agent}" (a standing approval on its page)`}: this session is in Ask before acting until that step runs, then Docket puts it back in Auto. Try that step again now, exactly the same way (the same tool and the same input), and Docket lets it through without a prompt; carry on with the task. A changed step goes to the user as a normal permission prompt.`;
}
export function declineNotice(step) {
  return `The user declined ${step}, which Auto mode turned down, on its Allow? card. Do not try it again or get the same result another way. Carry on with what you can do without it, or end the turn saying what is left undone because of it.`;
}
