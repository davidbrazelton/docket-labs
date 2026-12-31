// What a schedule does when it fires (#1721): its kind, and the rules around it, kept apart from the server so they can be tested.
// reminder: no AI. Docket parks a session row whose message box holds the schedule's prompt as a draft; Start sends it.
// script: runs a command the user confirmed in the Schedules editor, with a time limit, and parks its output and exit code
// in the draft; its escalation rule (a non-zero exit, or output matching a pattern) starts the AI session at once instead.
// session: every run is an AI session (what every schedule did before #1721, so schedules from before it are this).
export const KINDS = ['reminder', 'script', 'session'];
export const SCRIPT_TIMEOUT = { defaultSec: 60, maxSec: 600 };
export const ESCALATE = ['never', 'error', 'match'];
// What a script's run that does not start the AI leaves (#1824): park (a row waiting on the user, as before) or log (only a
// line in the schedule's runs, for a check that mostly finds nothing to do).
export const ON_NO_ESCALATE = ['park', 'log'];
const OUTPUT_MAX = 8000; // characters of a script's output kept in the draft: its end, where errors usually are

// A schedule as saved, with its kind filled in: a schedule from before kinds is a session schedule.
export const withKind = (s) => (KINDS.includes(s?.kind) ? s : { ...s, kind: 'session' });

// Prompts that read like a nudge to the user rather than work for an AI session.
const REMINDER_LIKE = /\b(remind(er)?s?( me)?|nudge|ping me|don'?t forget|check (in )?on|follow[- ]up on|heads[- ]up)\b/i;
export const reminderLike = (text) => REMINDER_LIKE.test(String(text || ''));

// Why a create_schedule or update_schedule call is refused, or '' when it may go ahead. kind: what the call gave (required,
// no default). prompt: the instructions it gives or keeps. confirmSession: the call's confirm_session, the backstop's yes.
export function kindRefusal({ kind, prompt = '', confirmSession = false, command = '', escalate, pattern = '', timeout, onNoEscalate }) {
  if (kind === undefined || kind === null || kind === '') return `Give kind: "reminder" (no AI: Docket parks a session with the prompt as a ready-to-send draft for the user to Start or mark Done), "script" (runs a fixed command the user confirms, and parks its output; optionally starts AI only when it fails), or "session" (an AI session on every run, only when each run needs AI judgement).`;
  if (!KINDS.includes(kind)) return `kind must be one of ${KINDS.join(', ')}.`;
  if (kind === 'session' && !confirmSession && reminderLike(prompt)) return `This prompt reads like a reminder, and a "session" schedule starts a full AI session on every run. Use kind "reminder" (no AI until the user presses Start) or "script" (a fixed check), or, if each run truly needs AI judgement, call again with confirm_session: true.`;
  if (kind === 'script' && !String(command || '').trim()) return 'A script schedule needs command: the exact command to run.';
  if (kind !== 'script' && String(command || '').trim()) return 'command is only for kind "script".';
  if (escalate !== undefined && !ESCALATE.includes(escalate)) return `escalate must be one of ${ESCALATE.join(', ')}.`;
  if (escalate === 'match' && !String(pattern || '').trim()) return 'escalate "match" needs pattern: the text or regular expression to look for in the output.';
  if (pattern) try { new RegExp(pattern, 'i'); } catch { return `pattern is not a valid regular expression: ${pattern}`; }
  if (onNoEscalate !== undefined && !ON_NO_ESCALATE.includes(onNoEscalate)) return `on_no_escalate must be one of ${ON_NO_ESCALATE.join(', ')}.`;
  if (timeout !== undefined && !(timeout >= 1 && timeout <= SCRIPT_TIMEOUT.maxSec)) return `timeout is in seconds, from 1 to ${SCRIPT_TIMEOUT.maxSec}.`;
  return '';
}

// The seconds a script may run: its own, within the limits, else the default.
export const scriptTimeout = (sec) => Math.min(SCRIPT_TIMEOUT.maxSec, Math.max(1, Math.round(Number(sec)) || SCRIPT_TIMEOUT.defaultSec));

// Whether a script's run starts the AI session at once. r: { code, output, timedOut }; a run cut off by its time limit or
// that could not start counts as an error.
export function escalates({ escalate = 'never', pattern = '' } = {}, r) {
  if (escalate === 'error') return r.code !== 0 || !!r.timedOut;
  if (escalate === 'match') { try { return !!pattern && new RegExp(pattern, 'i').test(r.output || ''); } catch { return false; } }
  return false;
}

// The draft a script's run leaves: the schedule's prompt, then its output and exit code.
export function scriptDraft(prompt, { code, output = '', timedOut = false, timeoutSec = 0, error = '' }) {
  let out = String(output || '').replace(/\s+$/, '');
  if (out.length > OUTPUT_MAX) out = '…' + out.slice(-OUTPUT_MAX);
  const how = error ? `could not start: ${error}` : timedOut ? `stopped after its ${timeoutSec}-second limit` : `exit code ${code}`;
  return `${String(prompt || '').trim()}\n\nThe scheduled script ran (${how}). Its output:\n\`\`\`\n${out || '(no output)'}\n\`\`\``;
}

// Done for now (#1824): a date a schedule's runs are skipped until. A bare date (2027-01-20) is that day's start in local
// time; any other date-time is read as given. Returns a Date, or null for text that is not one.
export function skipDate(text) {
  const t = String(text ?? '').trim();
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  const d = day ? new Date(+day[1], +day[2] - 1, +day[3]) : t ? new Date(t) : null;
  return d && !isNaN(d) ? d : null;
}
// A script's own say that its schedule is done for now: a line "DOCKET-SKIP-UNTIL: <date>" in its output (the last one
// counts). Returns the Date, or null.
export function skipMarker(output) {
  const all = [...String(output || '').matchAll(/^[ \t]*DOCKET-SKIP-UNTIL:[ \t]*(\S+)[ \t]*\r?$/gim)];
  return all.length ? skipDate(all[all.length - 1][1]) : null;
}
