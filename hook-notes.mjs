// What Claude Code's hooks did that the person should see in a session's chat (#1207). The hooks come from the
// Claude settings the session loads, often a company's managed settings; Docket only shows what they did.
// The Claude library reports them as (seen with Claude Code's SDK 0.3.x):
// - a prompt a UserPromptSubmit hook blocked: a system "informational" message whose prompt_submit_outcome.kind is
//   blocked_by_hook, then a result with no error and no turns. Claude never got the message.
// - a tool call a PreToolUse hook denied: the tool's result, an error that reads "PreToolUse:Bash hook error: <reason>"
//   (its tool_result_meta says source hook).
// - any hook that exits 2 or fails: a hook_response with outcome error (only with includeHookEvents, which Docket sets;
//   SessionStart's always come).

const clip = (t, n = 1000) => { t = String(t || '').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

// A prompt a hook blocked: { event, reason, text } for the chat's error, or null. text's first line is what the row's
// problem tip shows.
export function promptBlock(m) {
  if (m?.type !== 'system' || m.subtype !== 'informational') return null;
  const outcome = m.prompt_submit_outcome, content = String(m.content || '');
  const said = content.match(/^(\w+) operation blocked by hook:?\s*([\s\S]*?)(?:\n\nOriginal prompt:[\s\S]*)?$/);
  if (outcome?.kind !== 'blocked_by_hook' && !said) return null;
  const event = said?.[1] || 'UserPromptSubmit';
  // The content names the hook's command first ("[node guard.js]: reason"); the outcome has the reason alone.
  const reason = clip(outcome?.reason || (said?.[2] || '').replace(/^\[[^\n]*?\]:\s*/, '')) || 'no reason given';
  return { event, reason, text: `A ${event} hook blocked this message: ${reason}\n\nThe hook is in the Claude Code settings this session loads (on a work computer, often set by your company), so Claude did not get the message. Change the message, or ask whoever set the hook.` };
}

// A tool call something refused before it ran (#1207 for hooks, #1235 for the rest): { source, reason, tag } from the
// call's result, or null when nothing refused it. tag is the line its step and the chat show. source is one of
//   hook       a PreToolUse hook denied it ("PreToolUse:Bash hook error: <reason>")
//   auto       the Auto mode check turned it down ("... denied by the Claude Code auto mode classifier. Reason: [..]")
//   rule       a deny rule in the settings ("Permission to use Bash with command rm x has been denied.")
//   dontAsk    the session is in Don't ask mode, which turns down whatever would ask
//   prompt     it needed a permission prompt that could not be shown ("... but you haven't granted it yet.")
//   surface    a step that always needs a person's yes (an Artifact delete or share) in a mode Claude Code takes to have
//              no one to ask, such as Bypass permissions ("... and no one can answer it in this session") (#1310)
//   person     the person turned down the prompt
//   autopilot  Docket's autopilot turned down the prompt
//   docket     Docket stopped the turn while the step ran (its stall stop, a pause): Claude Code words it as the person's
//              decline, and stopFor tells them apart (#1561)
//   stopped    the person stopped the turn (Stop, Pause) while the step ran: no refusal either
//   sandbox    the sandbox refused it (only when the result's meta says so: its error text is a command's own)
//   other      refused in some other way the meta or the text says
// The texts are Claude Code's own (seen in its 2.x program); meta is the user message's tool_result_meta entry for
// this call, which only a live message has: its permission_decision.reason_type (or source) names the source when
// present, and the text patterns do otherwise.
const META_SOURCE = { hook: 'hook', classifier: 'auto', rule: 'rule', mode: 'dontAsk', sandboxOverride: 'sandbox', permissionPromptTool: 'prompt' };
const TAGS = {
  hook: (r) => `Stopped by a hook: ${r}`,
  auto: (r) => `Turned down by Auto mode: ${r}`,
  rule: (r) => `Blocked by a settings rule: ${r}`,
  dontAsk: () => "Turned down: the session is in Don't ask mode",
  prompt: (r) => `Needed a permission that could not be asked for: ${r}`,
  surface: (r) => `Needs your yes, which this session's mode does not ask for: ${r}`,
  person: () => 'Declined by you',
  autopilot: () => 'Declined by the autopilot',
  docket: (r) => `Stopped by Docket: ${r}`,
  stopped: () => 'Stopped by you',
  sandbox: (r) => `Blocked by the sandbox: ${r}`,
  other: (r) => `Refused: ${r}`,
  agent: () => "Picked for itself under its agent's rules",
};
const NO_SURFACE = /no one can answer (?:it|the prompt) in this session|approval surface; this session has none/i;
function refusalText(text) {
  const t = String(text || '').replace(/^<tool_use_error>([\s\S]*?)<\/tool_use_error>$/, '$1').replace(/^Error: /, '').trim();
  let m;
  if ((m = t.match(/^(\w+)(?::\S+)? hook error:\s*([\s\S]*)$/))) return { source: 'hook', reason: m[2] };
  if ((m = t.match(/denied by the Claude Code auto mode classifier\. Reason: \[?([^\]\n]*?)\]?(?:\.\s|\.?$)/))) return { source: 'auto', reason: m[1] };
  if (/has been denied because Claude Code is running in don't ask mode/.test(t)) return { source: 'dontAsk', reason: "Don't ask mode" };
  if ((m = t.match(/^Permission to (use|edit|read|write to) ([\s\S]+?) has been denied(?: by your rule ([^\n]+?)(?:\.\s|\.?$)|[.:\s—-]|$)/))) return { source: 'rule', reason: m[3] || (m[1] === 'use' ? m[2] : `${m[1]} ${m[2]}`) };
  // Plan mode's own refusals word it the same way, but there the answer is to finish planning, not to ask.
  if (NO_SURFACE.test(t) && !/plan mode/i.test(t)) return { source: 'surface', reason: t.split('\n')[0] };
  if ((m = t.match(/^Claude requested permissions to ([\s\S]+?), but you haven't granted it yet/))) return { source: 'prompt', reason: m[1].replace(/^use /, '') };
  if (/^The user doesn't want to (proceed with|take) this|^The user declined this\./.test(t)) return { source: 'person', reason: 'declined' };
  if (/^Docket's autopilot declined this/.test(t)) return { source: 'autopilot', reason: 'declined' };
  if (/^Nobody is watching this agent run/.test(t)) return { source: 'agent', reason: "its agent's rules let it pick" }; // a form Docket declined so the run picks (#1854)
  if ((m = t.match(/^Permission for this action (?:was|has been) denied\.(?: Reason: ([^\n]+?)(?:\.\s|\.?$))?/))) return { source: 'other', reason: m[1] || 'no reason given' };
  return null;
}
export function refusal(text, error, meta) {
  const pd = meta?.permission_decision;
  const metaSaid = pd?.decision && !/^(allow|accept|approve)/.test(pd.decision) ?(META_SOURCE[pd.reason_type] || META_SOURCE[pd.source] || 'other') : null;
  if (!error && !metaSaid) return null;
  const said = refusalText(text);
  if (!said && !metaSaid) return null;
  // The meta names such a refusal by its check, not by why it could not ask, so the text's surface wins.
  const source = metaSaid && metaSaid !== 'other' && said?.source !== 'surface' && said?.source !== 'agent' ? metaSaid : said?.source || metaSaid;
  const reason = clip(said?.reason || pd?.reason || String(text || '').split('\n')[0], source === 'hook' ? 600 : 200) || 'no reason given';
  return { source, reason, tag: TAGS[source](reason.split('\n')[0].slice(0, 160)) };
}
// Whether a refusal gets its own line in the chat: not one the person or the autopilot answered, whose card already
// says so, nor Docket's stall stop, whose note already says so, nor a form an agent's rules had the run pick for itself
// (#1854), which its form's line says.
export const refusalNoted = (r) => !!r && !['person', 'autopilot', 'docket', 'stopped', 'agent'].includes(r.source);
// Whether a refusal counts in its turn's "N steps refused": not a step cut off by a stop, nor an agent's own pick.
export const refusalCounts = (r) => !!r && !['docket', 'stopped', 'agent'].includes(r.source);

// A step's refusal once a stop of the turn is known (#1561): a step cut off when Docket or the person stopped the turn
// (stop = { by: 'docket' | 'person', tool, minutes }; tool and minutes for the stall stop's own step) is reported by
// Claude Code as the person's decline. Then it says who stopped it, and why; anything else is left as it was.
export function stopFor(r, toolUseId, stop) {
  if (r?.source !== 'person' || !stop?.by) return r;
  if (stop.by === 'person') return { source: 'stopped', reason: 'stopped', tag: TAGS.stopped() };
  const reason = stop.tool && stop.tool === toolUseId ? `no answer for ${stop.minutes} min` : 'it stopped the turn';
  return { source: 'docket', reason, tag: TAGS.docket(reason) };
}

// The text of a turn's error to show: Claude Code's own diagnostic lines ("[ede_diagnostic] result_type=user ...")
// left out, as its own UI does (#1561).
export const errorLines = (texts) => (texts || []).flatMap((t) => String(t || '').split('\n')).filter((l) => l.trim() && !/^\s*\[ede_diagnostic\]/.test(l)).join('\n').trim();

// Whether a turn's error result is only the end of a stop Docket or the person asked for (the Stop button, a stall stop,
// a pause): Claude Code then ends the turn with error_during_execution, which is no error to show (#1561). stop is
// { by, at } of the last stop asked for; one older than a few minutes is not this turn's.
export function askedStopEnd(m, stop, now = Date.now()) {
  if (!stop?.at || now - stop.at > 5 * 60000) return false;
  if (m?.subtype !== 'error_during_execution') return false;
  const text = errorLines([typeof m.result === 'string' ? m.result : '', ...(m.errors || [])]);
  return !text || /\b(interrupt|abort)(ed)?\b/i.test(text);
}

// Whether a hook's block likely came from the session running in Bypass permissions, for the nudge to switch it to
// Auto (#1209). Company settings often forbid that mode, and their hooks then block every prompt made in it. Only a
// Claude session in bypass; a blocked prompt is enough, a denied tool call only when the hook's reason names the mode
// (a hook that turns down one command is about the command).
export function bypassBlocked({ engine = 'claude', mode, prompt = false, reason = '' }) {
  if (engine !== 'claude' || mode !== 'bypassPermissions') return false;
  return prompt || /bypass|permission[ _-]?mode|skip[ _-]?permissions/i.test(reason);
}

// A hook_response worth a line in the chat: { text } or null. A blocked prompt and a denied tool call are left out:
// promptBlock and refusal show those.
export function hookResponseNote(m) {
  if (m?.type !== 'system' || m.subtype !== 'hook_response' || m.outcome !== 'error') return null;
  const event = m.hook_event || String(m.hook_name || '').split(':')[0] || 'A';
  const name = m.hook_name || event;
  const said = clip(m.stderr || m.output || m.stdout);
  if (m.exit_code === 2) {
    if (event === 'UserPromptSubmit' || event === 'PreToolUse') return null;
    if (event === 'Stop' || event === 'SubagentStop') return { text: `A ${name} hook kept Claude working instead of ending the turn${said ? ': ' + said : ''}` };
    return { text: `A ${name} hook objected${said ? ': ' + said : ''}` };
  }
  return { text: `A ${name} hook failed${m.exit_code != null ? ` (exit code ${m.exit_code})` : ''}${said ? ': ' + said : ''}` };
}
