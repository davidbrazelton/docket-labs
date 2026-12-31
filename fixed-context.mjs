// The fixed start of every call (#1698). Each model call in a Claude session carries the same block before any work:
// Claude Code's own instructions and tool definitions, Docket's added instructions, the name of every deferred tool
// (most of them MCP tools), each MCP server's own instructions, the skill and agent lists, the CLAUDE.md files and the
// memory index. A session's log keeps what went into it: the system prompt (a prompt_snapshot entry) and the
// attachments sent before the first reply. This splits that block by where it comes from, in tokens, and leaves what the
// log does not itemize (Claude Code's tool definitions, mostly) as the rest of the first call's measured size.
// It only reads a session's entries; server.mjs reads the file and serves the result to the Usage page.
import { PER_CHAR } from './setup-size.mjs';

// The first line of Docket's own instructions (APPEND_PROMPT in server.mjs): the system prompt block that starts with it
// is Docket's, and its sections are split at its # headings.
export const DOCKET_MARK = 'You are running inside Docket';
const tok = (chars, perChar) => Math.round(chars * perChar);
const textOf = (b) => (typeof b === 'string' ? b : b?.text || '');
// An MCP tool's server: mcp__portal__wait_until -> portal. Built-in deferred tools have none.
export const mcpServerOf = (name) => /^mcp__(.+?)__/.exec(name || '')?.[1] || null;
// A friendlier name for a server key: claude_ai_Google_Drive -> claude.ai Google Drive.
export const serverLabel = (key) => (key.startsWith('claude_ai_') ? `claude.ai ${key.slice(10).replace(/_/g, ' ')}` : key);

// Docket's block split at its headings: [{ name, chars }]. The text before the first heading is the opening lines; a
// heading's section runs to the next heading of any level.
export function docketSections(text) {
  const out = [];
  let cur = { name: 'Opening (browser, files)', chars: 0 };
  for (const line of String(text || '').split('\n')) {
    const h = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    if (h) { if (cur.chars) out.push(cur); cur = { name: h[1], chars: 0 }; }
    cur.chars += line.length + 1;
  }
  if (cur.chars) out.push(cur);
  return out;
}

// The breakdown for one session's log entries (parsed lines, in order), or null when the log has no measured first call.
// { total, model, at, parts: [{ group, name, chars, tokens }], listed, rest, firstMessage, fixed, snapshot }
// total: the first call's whole context (input + cache written + cache read); firstMessage: the tokens of the first user
// message, which is not part of the fixed block; fixed: total less that; rest: what the log does not itemize.
export function fixedContext(entries, { perChar = PER_CHAR } = {}) {
  const parts = [];
  const add = (group, name, chars) => { if (chars > 0) parts.push({ group, name, chars, tokens: tok(chars, perChar) }); };
  let usage = null, model = '', at = '', snapshot = false, firstMessage = 0, sawUser = false;
  for (const e of entries || []) {
    if (e?.type === 'assistant' && e.message?.usage && !e.isSidechain) { usage = e.message.usage; model = e.message.model || ''; at = e.timestamp || ''; break; }
    if (e?.type === 'user' && !sawUser && !e.isMeta && !e.isSidechain) {
      sawUser = true;
      const c = e.message?.content;
      firstMessage = typeof c === 'string' ? c.length : Array.isArray(c) ? c.reduce((n, b) => n + textOf(b).length, 0) : 0;
      continue;
    }
    const a = e?.type === 'attachment' ? e.attachment : e?.type === 'prompt_snapshot' ? e : null;
    if (!a) continue;
    if (a.type === 'prompt_snapshot') {
      snapshot = true;
      for (const b of Array.isArray(a.systemPrompt) ? a.systemPrompt : [a.systemPrompt]) {
        const t = textOf(b);
        if (t.startsWith(DOCKET_MARK)) for (const s of docketSections(t)) add('Docket instructions', s.name, s.chars);
        else if (t && !t.startsWith('__SYSTEM_PROMPT')) add('Claude Code', 'System prompt', t.length);
      }
    } else if (a.type === 'deferred_tools_delta') {
      const by = new Map();
      for (const n of a.addedNames || []) { const k = mcpServerOf(n) || ''; by.set(k, (by.get(k) || 0) + n.length + 1); }
      for (const [k, chars] of by) add(k ? 'MCP servers' : 'Claude Code', k ? `${serverLabel(k)} (tool names)` : 'Deferred tool names', chars);
      const waiting = [...(a.needsAuthMcpServers || []), ...(a.pendingMcpServers || []), ...(a.failedMcpServers || [])];
      if (waiting.length) add('MCP servers', `Servers not connected (${waiting.length})`, 300 + waiting.reduce((n, s) => n + String(s?.name || s).length + 3, 0));
    } else if (a.type === 'mcp_instructions_delta') {
      (a.addedBlocks || []).forEach((b, i) => add('MCP servers', `${a.addedNames?.[i] || 'MCP server'} (instructions)`, textOf(b).length));
    } else if (a.type === 'skill_listing') add('Skills', `Skill list (${a.skillCount ?? a.names?.length ?? '?'})`, String(a.content || '').length);
    else if (a.type === 'agent_listing_delta') add('Claude Code', 'Agent types', (a.addedLines || []).join('\n').length);
    else if (a.type === 'instructions') for (const f of a.files || []) add('Instructions', f.path || f.type || 'file', String(f.content || '').length);
    else if (a.type === 'output_style_instructions') add('Claude Code', 'Output style', JSON.stringify(a).length);
    else if (a.type === 'session_context') add('Claude Code', 'Session context (git status, email)', JSON.stringify(a.context || {}).length);
  }
  if (!usage) return null;
  const total = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const first = tok(firstMessage, perChar), listed = parts.reduce((n, p) => n + p.tokens, 0);
  return { total, model, at, parts, listed, firstMessage: first, fixed: Math.max(0, total - first), rest: Math.max(0, total - first - listed), snapshot };
}

// The parts added up by group, biggest first: [{ group, tokens, parts }], with the rest as its own group.
export function byGroup(fc) {
  if (!fc) return [];
  const m = new Map();
  for (const p of fc.parts) { const g = m.get(p.group) || { group: p.group, tokens: 0, parts: [] }; g.tokens += p.tokens; g.parts.push(p); m.set(p.group, g); }
  const out = [...m.values()].map((g) => ({ ...g, parts: g.parts.sort((a, b) => b.tokens - a.tokens) })).sort((a, b) => b.tokens - a.tokens);
  if (fc.rest) out.push({ group: 'Not itemized', tokens: fc.rest, parts: [{ group: 'Not itemized', name: "Claude Code's tool definitions and the rest", tokens: fc.rest }] });
  return out;
}
