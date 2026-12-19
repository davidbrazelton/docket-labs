// PreToolUse hook: a writing step that touches something a live watch on the desk depends on (#1338) waits for the
// person's Continue or Stop on a card in the session. A Docket hook: a company turns it off with "watch-guard" in
// docketHooks.off.
//
// The hook asks the app (DOCKET_URL, with this session's DOCKET_SESSION and DOCKET_HOOK_TOKEN); the app matches the
// step against the desk's live watches (watches.mjs) and, on a hit, shows the card and answers with its id. The hook then
// holds the step, asking the app for the answer every few seconds, through an app restart too: Continue lets it run, Stop
// turns it down with a reason that says not to work around it. A hook runs in every permission mode, Bypass and Auto too.
// With no answer by WAIT_MS the step is turned down (a hook that ran out of time would let it run). The first check
// failing (the app restarting, no answer) lets the step run, so this hook never stops work on its own.
// On a desk with the watch check on (#1354), the app may also ask Haiku about a step the exact match missed: it answers
// within about 5 seconds, under this first check's own limit, with a card to wait on, a note, or nothing.

import { pathToFileURL } from 'node:url';
import { isOff } from './off.mjs';
import { writeKind } from '../../watches.mjs';

export const NAME = 'watch-guard';
const WAIT_MS = 55 * 60000; // under the hook's own timeout in hooks.json (3600 seconds)
const LOOK_MS = 2000;

export function hookOutput(reply) {
  // A note (the watch check's "maybe", #1354) goes to the session with the step's result; the step is not held.
  if (!reply?.deny) return reply?.note ? { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: String(reply.note) } } : null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reply.deny } };
}

async function ask(route, body, ms = 8000) {
  const r = await fetch(`${process.env.DOCKET_URL}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-docket-token': process.env.DOCKET_HOOK_TOKEN || '' },
    body: JSON.stringify({ session: process.env.DOCKET_SESSION, ...body }),
    signal: AbortSignal.timeout(ms),
  });
  return r.ok ? r.json() : null;
}

async function main() {
  if (isOff(NAME) || !process.env.DOCKET_URL || !process.env.DOCKET_SESSION) return;
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try { input = JSON.parse(raw); } catch { return; }
  const tool = input.tool_name, args = input.tool_input || {};
  if (!writeKind(tool, args)) return; // reads only: no need to ask
  let reply;
  try { reply = await ask('/api/hooks/watch-check', { tool, input: args, cwd: input.cwd || '', toolUseId: input.tool_use_id || '' }); } catch { return; }
  if (!reply?.wait) { const out = hookOutput(reply); if (out) process.stdout.write(JSON.stringify(out)); return; }
  const end = Date.now() + WAIT_MS;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, LOOK_MS));
    let a = null;
    try { a = await ask('/api/hooks/watch-answer', { card: reply.wait }); } catch { continue; } // the app restarting: ask again
    if (!a || a.state === 'open') continue;
    if (a.state === 'continue') return;
    const out = hookOutput(a);
    if (out) process.stdout.write(JSON.stringify(out));
    return;
  }
  try { const a = await ask('/api/hooks/watch-answer', { card: reply.wait, giveUp: true }); if (a?.state === 'continue') return; process.stdout.write(JSON.stringify(hookOutput(a?.deny ? a : { deny: 'Nobody answered the watch card in time; ask the user in the chat before trying this step again.' }))); }
  catch { process.stdout.write(JSON.stringify(hookOutput({ deny: 'Nobody answered the watch card in time; ask the user in the chat before trying this step again.' }))); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
