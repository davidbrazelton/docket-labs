// ---------- a session that is missing Docket's tools (#1586) ----------
// A session's Docket tools (mcp__portal__*) come from tools-helper.mjs, which asks the app for the list when the
// session's process starts. If that list does not arrive in time (the app restarting just then), the session runs
// without them: mark_turn, start_session and the rest fail with "no such tool" until it starts again. Docket notices
// this at the end of a turn and shows a card with Refresh. Nothing here asks an AI: what the session's start said,
// whether the helper fetched the list, and what the session says when asked are all it goes by.

// What the session's start (its init message) said about Docket's tools: whether the portal server was connected,
// and whether any mcp__portal__ tool was in its tool list.
export function portalAtInit(servers, tools) {
  return {
    connected: (servers || []).some((x) => x?.name === 'portal' && x.status === 'connected'),
    named: (tools || []).some((t) => String(t?.name ?? t).startsWith('mcp__portal__')),
  };
}

// Whether to ask the session itself which servers are connected (the live check), at the end of a turn.
// init: portalAtInit's answer, or null when no start was seen by this app (it restarted since).
// listed: true once the helper fetched the list for this process, false if it never did, null when unknown (the
// session's process was started before the app restarted). verified: the live check found the tools in this process.
// shown: the card is up, so the check can take it down once the tools are back.
export function toolsSuspect({ init, listed, verified, shown }) {
  if (shown) return true;
  if (verified) return false;
  if (init && (!init.connected || !init.named)) return true;
  if (listed === false) return true;
  return !init && listed == null; // after an app restart nothing is known: ask once
}

// What the session says (mcpServerStatus's list): 'missing' shows the card, 'ok' takes it down, and 'wait' (still
// connecting, or no answer) decides nothing, so a connection that is only slow to come up never shows it.
export function liveVerdict(list) {
  if (!Array.isArray(list)) return 'wait';
  const p = list.find((x) => x?.name === 'portal');
  if (!p) return 'missing';
  if (p.status === 'pending') return 'wait';
  if (p.status !== 'connected') return 'missing';
  return Array.isArray(p.tools) && !p.tools.length ? 'missing' : 'ok';
}
