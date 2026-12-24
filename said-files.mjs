// Which files a session's replies and tool calls name, and how the Files list tells them apart (#1459, #1563).

// A code reference: a path followed by a line number (index.html:17591, server.mjs:120:5, notes.md#L12). It points at
// a place in a file the session read, not at a file it made, so a reply that writes one gets no file card (#1563).
export const isCodeRef = (text, end) => /^(?::\d+|#L\d+)/.test(String(text).slice(end, end + 12));

// Tools that never write a file. A file that changed while only these ran (or while nothing ran) was changed by
// something else: Docket's own update, git in another window, the person (#1563).
const READ_ONLY = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'ToolSearch', 'TodoWrite', 'Skill',
  'AskUserQuestion', 'TaskOutput', 'ListMcpResourcesTool', 'ReadMcpResourceTool']);
// When each of the session's tool calls that could write a file ran: [start, end] in ms. A step still running ends
// now; one started in the background runs on to the end of its turn.
export function writeSpans(events, now = Date.now()) {
  const out = [];
  events.forEach((e, i) => {
    if (e.k !== 'tool' || !e.at || READ_ONLY.has(e.name) || /^mcp__portal__/.test(e.name || '')) return;
    let end = e.endAt || now;
    if (e.input?.run_in_background) { const r = events.slice(i + 1).find((x) => x.k === 'result' && x.at); end = r ? Math.max(end, r.at) : now; }
    out.push([e.at, end]);
  });
  return out;
}
// Whether a file named in the chat counts as made by the session: it changed while one of its tool calls ran. With no
// step times (an old transcript), changed since the session started, as before (#1563).
export function madeBySession(mtime, { started, spans, timed }) {
  if (!timed) return mtime >= started - 60000;
  return spans.some(([a, b]) => mtime >= a - 5000 && mtime <= b + 5000);
}

// A page that needs the server it belongs to (an app's own page, like Docket's index.html): it opens a live socket to
// its host or loads scripts, styles or data from its root. Previewed on its own it only shows a loading error, so the
// preview shows its source instead (#1563).
export const needsItsServer = (html) => /\bnew\s+WebSocket\s*\([^)]*\blocation\./.test(html)
  || /\bfetch\(\s*['"`]\/(?!\/)/.test(html)
  || /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']\/(?!\/)/i.test(html);

// Files with the same name told apart (#1563): each gets `where`, the fewest folders at the end of its path that no
// other file of that name shares (scratchpad, Docket, docs/old).
export function sameNameHints(files, sep = '\\') {
  const by = new Map();
  for (const f of files) { const k = f.name.toLowerCase(); by.set(k, [...(by.get(k) || []), f]); }
  for (const g of by.values()) {
    if (g.length < 2) continue;
    const parts = g.map((f) => String(f.folder).split(/[\\/]+/).filter(Boolean));
    const tail = (p, n) => p.slice(-n).join('/').toLowerCase();
    g.forEach((f, i) => {
      const n = Array.from({ length: parts[i].length }, (_, k) => k + 1).find((n) => parts.every((p, j) => j === i || tail(p, n) !== tail(parts[i], n)));
      f.where = n ? parts[i].slice(-n).join(sep) : f.folder;
    });
  }
  return files;
}
