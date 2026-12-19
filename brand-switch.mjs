// Switching a session to another brand mid-session (#1669): Claude to Codex or Grok and back, at a turn boundary.
// It stays the same Docket session (row, title, group, parent and children, plan claim, pull request tracking); the
// old brand's process is stopped first, and the new brand starts in the same folder with a handover brief Docket
// writes from what it has: the goal, the turns so far (older ones summarized, the last few word for word), files
// touched, the git branch, open questions and the plan task. The rules are here, apart from the server, to be tested.
import { parentGear, topGearOf } from './gears.mjs';

// The brands a session can switch to: the desk's other signed-in brands. Empty on a desk with one brand.
export const switchTargets = (brands = [], current = 'claude') => brands.filter((b) => b && b !== (current || 'claude'));

// Whether a switch asked for can happen now: only between turns, never mid-turn. A turn still running, a question or
// permission waiting, or background jobs its turn holds for all wait; the switch then happens when the turn ends.
export function switchWhen({ status, asks = 0, runningJobs = 0, heldTurn = false }) {
  if (['starting', 'running', 'requires_action'].includes(status) || asks > 0 || runningJobs > 0 || heldTurn) return 'wait';
  return 'now';
}

// The gear a Shift session lands on in the new brand: the gear at the same height counted from the top (gears.mjs
// parentGear), so a session on its top gear lands on the new brand's top gear. null for a session not in Shift.
export function switchedGear({ from, to, gear, shift }) {
  if (!shift) return null;
  return (gear && parentGear(to, from, gear)) || topGearOf(to).id;
}

// One switch as the session's record keeps it (brandSwitches), and as the details panel shows it.
export const switchEntry = ({ from, to, at = Date.now(), by = 'person', fromModel = '', toModel = '' }) => ({ from, to, at, by, ...(fromModel ? { fromModel } : {}), ...(toModel ? { toModel } : {}) });

// "Claude → Codex at 14:02", for the chat and the details panel.
export const switchLine = (e, names = {}, time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) =>
  `${names[e.from] || e.from} → ${names[e.to] || e.to} at ${time(e.at)}`;

const clip = (t, n) => { const s = String(t || '').trim(); return s.length > n ? s.slice(0, n).trimEnd() + '…' : s; };
const oneLine = (t, n) => clip(String(t || '').replace(/\s+/g, ' '), n);

// The chat's events cut into turns: each starts with a message to the session (k 'user') and holds what the agent
// wrote (k 'text') and the tools it used (k 'tool'). Notes, cards and Done lines are left out. Events before the first
// message (a note at start) are dropped.
export function turnsOf(events = []) {
  const turns = [];
  let t = null;
  for (const e of events) {
    if (e.k === 'user') { t = { user: String(e.text || '').trim(), from: e.from || '', texts: [], tools: {} }; turns.push(t); continue; }
    if (!t) continue;
    if (e.k === 'text' && String(e.text || '').trim()) t.texts.push(String(e.text).trim());
    else if (e.k === 'tool' && e.name) t.tools[e.name] = (t.tools[e.name] || 0) + 1;
  }
  return turns.filter((x) => x.user || x.texts.length);
}

const toolList = (tools) => Object.entries(tools).map(([n, c]) => `${n.replace(/^mcp__portal__/, '')}${c > 1 ? ` ×${c}` : ''}`).join(', ');

// The handover brief the new brand's agent gets as its first message. from/to: brand names; turns: turnsOf(events);
// recent: how many of the last turns go word for word (the rest are summarized to a line each); budget: about how
// many characters the brief may take, the verbatim turns cut to fit. files: paths touched; questions: open numbered
// questions ({ q, text }); task: { id, title, plan, state } when the session holds a plan task; branch: its git branch.
export function handoverBrief({ from, to, title = '', cwd = '', branch = '', turns = [], files = [], questions = [], task = null, recent = 3, budget = 24000 }) {
  const goal = turns.find((t) => t.user && t.from !== 'session')?.user || turns[0]?.user || '';
  const older = turns.slice(0, Math.max(0, turns.length - recent)), last = turns.slice(-recent);
  const lines = [
    `(From Docket: this session has just been switched from ${from} to ${to}. It is the same Docket session: the same row, title, folder, group, parent and child sessions, plan task and pull requests. You are a new agent and do not remember the conversation, so Docket wrote this handover from it. Read it, check the files and the git state yourself before relying on them, and carry on from where the work stopped. If the last turn finished the work or ended waiting on the user, say so in a line or two and wait; do not redo finished work.)`,
    '',
    `Title: ${title || 'Untitled'}`,
    ...(cwd ? [`Folder: ${cwd}`] : []),
    ...(branch ? [`Git branch: ${branch}`] : []),
    ...(task ? [`Plan task: ${task.id} "${task.title}" of plan "${task.plan}" (${task.state}). It is still claimed for this session: do not claim it again.`] : []),
    '',
    '## Goal (the first message of the session)',
    !goal ? '(no message yet)' : older.length || last[0]?.user !== goal ? clip(goal, 3000) : '(the first turn below)',
  ];
  if (older.length) {
    lines.push('', `## Earlier turns, summarized (${older.length})`);
    older.forEach((t, i) => {
      const said = t.texts.at(-1);
      lines.push(`${i + 1}. Asked: ${oneLine(t.user, 240) || '(no text)'}${said ? ` — ${from} answered: ${oneLine(said, 320)}` : ''}${Object.keys(t.tools).length ? ` [tools: ${oneLine(toolList(t.tools), 160)}]` : ''}`);
    });
  }
  const head = lines.join('\n'), tail = [];
  if (files.length) tail.push('', `## Files touched (${files.length})`, ...files.slice(0, 40).map((f) => `- ${f}`), ...(files.length > 40 ? [`- …and ${files.length - 40} more`] : []));
  if (questions.length) tail.push('', '## Open questions to the user (not answered yet)', ...questions.map((q) => `- Q${q.q}: ${oneLine(q.text, 300)}`));
  const tailText = tail.join('\n');
  if (last.length) {
    // The verbatim turns share what is left of the budget, newest first so the latest turn is never the one cut.
    let left = Math.max(2000, budget - head.length - tailText.length);
    const parts = [];
    for (const t of [...last].reverse()) {
      const body = [`### Message to the session${t.from === 'session' ? ' (from another session)' : t.from === 'brief' ? ' (a brief)' : ''}`, clip(t.user, Math.max(400, Math.floor(left / 2))) || '(no text)'];
      const said = t.texts.join('\n\n');
      if (said) body.push(`### ${from} replied`, clip(said, Math.max(400, left - body.join('\n').length)));
      if (Object.keys(t.tools).length) body.push(`(tools used: ${oneLine(toolList(t.tools), 300)})`);
      const text = body.join('\n');
      parts.unshift(text);
      left -= text.length;
      if (left <= 400) break;
    }
    return [head, '', `## The last ${parts.length === 1 ? 'turn' : `${parts.length} turns`}, word for word`, ...parts.flatMap((p) => ['', p]), tailText].join('\n').trimEnd();
  }
  return (head + tailText).trimEnd();
}

// A Claude transcript (the session's .jsonl file) as Docket's kept chat holds a conversation: its messages in order,
// each with its time, and a result line after each turn (the kept chat's Done line). Read from the file itself, so a
// switch never waits on the Claude library. Side conversations, meta lines and compaction summaries are left out.
export function transcriptChat(text = '') {
  const out = [], seen = new Set();
  let lastAt = null, replied = false;
  for (const line of String(text).split('\n')) {
    let x; try { x = line.trim() ? JSON.parse(line) : null; } catch { x = null; }
    if (!x || (x.type !== 'user' && x.type !== 'assistant') || x.isSidechain || x.isMeta || x.isCompactSummary || !x.message || seen.has(x.uuid)) continue;
    seen.add(x.uuid);
    const at = Date.parse(x.timestamp) || null;
    const asks = x.type === 'user' && !(Array.isArray(x.message.content) && x.message.content.some((b) => b?.type === 'tool_result'));
    if (asks && replied) { out.push({ seq: null, at: lastAt, msg: { type: 'result', subtype: 'success' } }); replied = false; }
    if (x.type === 'assistant') { replied = true; lastAt = at; }
    out.push({ seq: null, at, msg: { type: x.type, uuid: x.uuid, session_id: x.sessionId, message: x.message, parent_tool_use_id: null } });
  }
  if (replied) out.push({ seq: null, at: lastAt, msg: { type: 'result', subtype: 'success' } });
  return out;
}
