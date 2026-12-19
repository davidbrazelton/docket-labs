// Watches (#1338): a desk's short records of something live that its sessions must not disturb ("Form test is live",
// from 08:00 until 12:00), with the things it depends on. Docket tells each session on the desk what is live, and stops a
// writing step that names one of those things until the person says Continue or Stop. Kept apart from the server so the
// matching can be tested: plain matching on exact targets, no model call.
import path from 'node:path';

const MAX_TARGETS = 40;
const clipS = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// A list given as an array or as text, one per line (or comma separated).
const listOf = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\r\n,]+/)).map((x) => clipS(x, 500)).filter(Boolean);
const uniq = (a) => [...new Set(a)].slice(0, MAX_TARGETS);

// A time given as ms, an ISO date-time or a date-time the browser's datetime-local field gives; null for none.
export function timeOf(v) {
  if (v === null || v === undefined || v === '') return null;
  const t = typeof v === 'number' ? v : Date.parse(String(v));
  if (!Number.isFinite(t)) throw new Error(`"${v}" is not a date and time`);
  return t;
}

// A watch as saved, from what a session, the person or a schedule gave. Throws with a plain reason when it is not usable.
// was: the watch it changes, whose id, maker and start are kept.
export function cleanWatch(input = {}, { now = Date.now(), was = null, id = '' } = {}) {
  const what = clipS(input.what ?? was?.what, 120);
  if (!what) throw new Error('Say what is live, e.g. "Form test is live"');
  const from = input.from !== undefined ? timeOf(input.from) : was?.from ?? null;
  const until = input.until !== undefined ? timeOf(input.until) : was?.until ?? null;
  if (from && until && until <= from) throw new Error('"until" must be after "from"');
  if (!was && until && until <= now) throw new Error('"until" is already past');
  const t = input.targets || {};
  const pick = (k) => uniq(listOf(t[k] ?? input[k] ?? was?.targets?.[k]));
  const targets = { paths: pick('paths'), ids: pick('ids').filter((x) => x.length >= 3), urls: pick('urls') };
  const also = clipS(input.also ?? was?.also ?? '', 300);
  if (!targets.paths.length && !targets.ids.length && !targets.urls.length && !also)
    throw new Error('Name at least one thing it depends on: a file or folder, a sheet, form or record ID, a URL or host, or "also affected by"');
  const schedule = input.schedule !== undefined ? clipS(input.schedule, 80) || null : was?.schedule ?? null;
  return {
    id: was?.id || id, what, from, until, targets, also, schedule,
    by: was?.by || input.by || { kind: 'person' },
    createdAt: was?.createdAt || now, changedAt: now, endedAt: was?.endedAt ?? null,
  };
}

// Whether a watch is live at `now`. scheduleOn(id): whether that schedule is turned on; a watch a schedule keeps is
// live only while it is (#1338: "while it runs, the desk has a watch for it").
export function isLive(w, now = Date.now(), scheduleOn = () => true) {
  if (!w || w.endedAt) return false;
  if (w.from && now < w.from) return false;
  if (w.until && now >= w.until) return false;
  if (w.schedule && !scheduleOn(w.schedule)) return false;
  return true;
}
export const liveWatches = (list, now = Date.now(), scheduleOn) => (list || []).filter((w) => isLive(w, now, scheduleOn));
// The watches that hold one session (#1558): a watch never holds its own keeper. One kept by a schedule (or tied to it)
// leaves that schedule's runs alone, and one a session added leaves that session alone; every other session is held.
//   who: { sessionId, scheduleId } of the session doing the step (scheduleId: the schedule that started it, if any).
export const watchesHolding = (list, { sessionId, scheduleId } = {}) => (list || []).filter((w) =>
  !(scheduleId && (w.schedule === scheduleId || (w.by?.kind === 'schedule' && w.by.id === scheduleId)))
  && !(sessionId && w.by?.kind === 'session' && w.by.id === sessionId));
// Not live yet, but waiting for its start: listed on the desk as coming.
export const comingWatches = (list, now = Date.now()) => (list || []).filter((w) => !w.endedAt && w.from && now < w.from && (!w.until || w.until > w.from));
// Ended, run out or past: dropped from the saved list after a week.
export const KEEP_ENDED_MS = 7 * 86400000;
export const keptWatches = (list, now = Date.now()) => (list || []).filter((w) => {
  const over = w.endedAt || (w.until && w.until <= now ? w.until : 0);
  return !over || now - over < KEEP_ENDED_MS;
});
// What a session was last told, to tell it again only when the set changes.
export const watchSig = (live) => live.map((w) => `${w.id}@${w.changedAt || 0}`).sort().join(',');

const clock = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
// One watch as a line: what, until when, what it depends on, who made it.
export function watchLine(w) {
  const t = w.targets || {};
  const deps = [...(t.paths || []), ...(t.ids || []), ...(t.urls || [])];
  const by = w.by?.kind === 'session' ? ` (added by the session "${w.by.title || w.by.id}", id ${w.by.id})`
    : w.by?.kind === 'schedule' ? ` (kept by the schedule "${w.by.title || w.by.id}" while it is on)` : ' (added by the user)';
  return `"${w.what}" [watch ${w.id}]${w.until ? `, until ${clock(w.until)}` : ''}${w.schedule && w.by?.kind !== 'schedule' ? ', while its schedule is on' : ''}${by}. Depends on: ${deps.length ? deps.join('; ') : 'nothing named'}${w.also ? `. Also affected by: ${w.also}` : ''}.`;
}
// The (From Docket: …) note a session gets when it starts and whenever the desk's live watches change. had: whether
// it was told of any before, so a set that went empty is said too.
export function watchNote(live, had = false) {
  if (!live.length) return had ? '(From Docket: no watches are live on this desk any more; the ones Docket told you about have ended.)' : '';
  return `(From Docket: live on this desk now, ${live.length === 1 ? 'one watch' : `${live.length} watches`}:\n${live.map((w) => '- ' + watchLine(w)).join('\n')}\nBefore a change that could affect one of these (its files, records or sites, or anything that could throw off what it measures), tell the user and let them decide. Docket stops a writing step that names one of these and asks the user to Continue or Stop.)`;
}

// ---------- what a tool call writes ----------
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'search_replace', 'write']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Shell', 'run_terminal_command']);
// A shell command that changes files or sends a change somewhere. A command that only reads is let through. Tried on one
// step of the command at a time (see shellSteps), with what was quoted taken out; redirects are found by shellSteps.
const SHELL_WRITES = [
  /^\|\s*tee\b/,
  /(^|[\s;&|(`])(rm|rmdir|mv|cp|touch|mkdir|ln|chmod|chown|truncate|dd|install|rsync|unzip|tar|del|erase|ren|rename|copy|move|xcopy|robocopy|mklink|attrib)(\.exe)?\s/i,
  /\b(sed|perl)\s+(-\w*\s+)*-i/,
  /\b(Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|Clear-Content|Set-ItemProperty|Expand-Archive|Compress-Archive)\b/i,
  /\bgit(\.exe)?\s+(-\S+\s+(\S+\s+)?)*(commit|push|checkout|reset|merge|rebase|pull|apply|am|clean|rm|mv|restore|switch|stash|tag|cherry-pick|revert)\b/,
  /\b(npm|pnpm|yarn)\s+(install|i|ci|add|uninstall|remove|update|version|publish|run)\b/,
  /\b(curl|wget)\b.*\s(-X\s*(POST|PUT|PATCH|DELETE)|--request\s+(POST|PUT|PATCH|DELETE)|-d|--data\S*|-F|--form|-T|--upload-file|-o|-O|--output)\b/i,
  /\b(Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b.*-(Method\s+(Post|Put|Patch|Delete)|Body|OutFile)\b/i,
  /\bgh\s+(pr|issue|release|repo|label|workflow|run)\s+(create|edit|close|merge|comment|delete|reopen|run|cancel|rerun)\b|\bgh\s+api\b.*(-X|--method)\s*(POST|PUT|PATCH|DELETE)/i,
];

// Heredoc bodies and PowerShell here-strings are text a command reads, not part of it: taken out, so a `>` in them is no
// redirect (#1559). The heredoc's own line, `cat > q.sql <<'EOF'`, stays.
export function stripHeredocs(cmd) {
  const lines = String(cmd || '').split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const here = /@(['"])\s*$/.exec(line);
    if (here) {
      let j = i + 1; while (j < lines.length && !lines[j].startsWith(here[1] + '@')) j++;
      if (j < lines.length) { out.push(line.slice(0, here.index) + "''" + lines[j].slice(2)); i = j; continue; }
    }
    out.push(line);
    for (const m of line.matchAll(/(?<!<)<<(-?)\s*(['"]?)([\w.-]+)\2/g)) {
      let j = i + 1; while (j < lines.length && (m[1] ? lines[j].replace(/^\t+/, '') : lines[j]).trimEnd() !== m[3]) j++;
      i = j;
    }
  }
  return out.join('\n');
}
// A command's words and operators. A word is { v: its value, quotes taken off; m: as written with what was quoted
// emptied, for the write checks; q: whether any of it was quoted }; an operator is { op } (';', '&&', '||', '|', '&',
// '(', ')', '>', '>>', '<', '<<', or 'dup' for 2>&1).
function tokenize(cmd) {
  const s = stripHeredocs(cmd), toks = [];
  let w = null;
  const end = () => { if (w) toks.push(w); w = null; };
  const add = (v, m, q = false) => { w ||= { v: '', m: '', q: false }; w.v += v; w.m += m; if (q) w.q = true; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"') {
      let j = i + 1, v = '';
      for (; j < s.length && s[j] !== c; j++) { if (c === '"' && s[j] === '\\' && (s[j + 1] === '"' || s[j + 1] === '\\')) j++; v += s[j]; }
      add(v, c + c, true); i = j; continue;
    }
    if (c === '\n' || c === ';' || c === '(' || c === ')') { end(); toks.push({ op: c === '\n' ? ';' : c }); continue; }
    if (/\s/.test(c)) { end(); continue; }
    if (c === '&' && s[i + 1] === '>') { end(); add('&', '&'); continue; } // &> file
    if (c === '&' || c === '|') {
      end(); const n = s[i + 1];
      if (n === c) { toks.push({ op: c + c }); i++; } else { toks.push({ op: c }); if (c === '|' && n === '&') i++; }
      continue;
    }
    if (c === '>') {
      if (w && !w.q && /[-=]$/.test(w.m)) { add(c, c); continue; } // an arrow (->, =>), not a redirect
      const fd = w && !w.q && /^(\d+|\*|&)$/.test(w.m) ? w.m : '';
      if (fd) w = null; else end();
      let j = i + 1, op = '>';
      if (s[j] === '>') { op = '>>'; j++; } else if (s[j] === '|') j++;
      if (s[j] === '&') { let k = j + 1; while (/[\d-]/.test(s[k] || '')) k++; toks.push({ op: 'dup' }); i = k - 1; continue; }
      toks.push({ op, fd }); i = j - 1; continue;
    }
    if (c === '<') { end(); let j = i + 1; while (s[j] === '<') j++; toks.push({ op: j - i === 2 ? '<<' : '<' }); i = j - 1; continue; }
    add(c, c);
  }
  end();
  return toks;
}
const SINK = /^(\/dev\/null|\$null|nul)$/i;
const SEP = new Set([';', '&&', '||', '|', '&']);
// What runs a command before the command itself: `timeout 150 python …`, `sudo rm …`, `X=1 npm …`.
const WRAPPERS = /^(sudo|env|nice|nohup|command|exec|time|timeout|stdbuf)$/;
const LAUNCHER = /(^|\s)((ba|z|da)?sh|pwsh|powershell|cmd)(\.exe)?\s(.*\s)?([-/]c(ommand)?)(\s|$)|(^|\s)eval\s/i;
const CD = /^(cd|chdir|pushd|set-location|push-location|sl)$/i;
// Words a known writing command writes to, or null when they cannot be told (a $VARIABLE, an unknown command).
function knownTargets(name, args) {
  const vals = args.map((a) => a.v);
  if (vals.some((v) => /[$`%]/.test(v))) return null;
  const pos = []; let opts = true, script = false, tdir = null;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (opts && v === '--') { opts = false; continue; }
    if (opts && /^-./.test(v)) {
      if ((name === 'sed' || name === 'perl') && /^(-[a-z]*e|-f|--expression|--file)$/.test(v)) { script = true; i++; }
      else if ((name === 'cp' || name === 'mv') && /^(-t|--target-directory)$/.test(v)) tdir = vals[++i];
      else if ((name === 'cp' || name === 'mv') && v.startsWith('--target-directory=')) tdir = v.slice(19);
      continue;
    }
    pos.push(v);
  }
  switch (name) {
    case 'rm': case 'rmdir': case 'mkdir': case 'touch': case 'tee': return pos;
    case 'cp': case 'mv': return tdir != null ? [tdir] : pos.length >= 2 ? pos.slice(-1) : null;
    case 'sed': case 'perl': return script ? pos : pos.slice(1);
    default: return null;
  }
}
// The steps of a shell command, in order (#1559): { cd: folder, or null when it cannot be told }, { push } / { pop } for
// a ( … ) group, and { targets, words } for each step that writes: targets are the paths it writes when they can all be
// told (redirect targets, sed -i files, a cp or mv destination), else null; words are the step's words that may be paths.
export function shellSteps(cmd) {
  const toks = tokenize(cmd), out = [];
  let cur = [], before = ';';
  const flush = (after) => {
    const seg = cur; cur = [];
    const words = [], redirs = []; let wrote = false;
    for (let i = 0; i < seg.length; i++) {
      const t = seg[i];
      if (t.op === '>' || t.op === '>>') { const n = seg[i + 1]; if (n && !n.op) { i++; if (!SINK.test(n.v)) { redirs.push(n.v); wrote = true; } } continue; }
      if (t.op === '<' || t.op === '<<') { if (seg[i + 1] && !seg[i + 1].op) i++; continue; }
      if (!t.op) words.push(t);
    }
    let k = 0;
    while (k < words.length && !words[k].q && (/^\w+=/.test(words[k].m) || WRAPPERS.test(words[k].v) || (/^\d+[smhd]?$/.test(words[k].v) && /^timeout$/.test(words[k - 1]?.v || '')) || (/^-/.test(words[k].v) && WRAPPERS.test(words[k - 1]?.v || '')))) k++;
    const name = String(words[k]?.v || '').replace(/\.exe$/i, '').toLowerCase(), args = words.slice(k + 1);
    if (CD.test(name) && before !== '|' && after !== '|') {
      const dir = args.find((a) => a.q || !/^(-\w.*|\/d)$/i.test(a.v));
      out.push({ cd: !dir ? '~' : /[$`%]/.test(dir.v) || dir.v === '-' ? null : dir.v });
      return;
    }
    const text = (before === '|' ? '| ' : '') + words.map((x) => x.m).join(' ');
    const cmdWrites = SHELL_WRITES.some((re) => re.test(text)) || (LAUNCHER.test(text) && words.some((x) => x.q && shellWrites(x.v)));
    if (!wrote && !cmdWrites) return;
    const named = cmdWrites ? knownTargets(name, args) : [];
    out.push({ targets: named && [...redirs, ...named], words: commandWords(words.map((x) => x.v).join(' ')) });
  };
  for (const t of toks) {
    if (SEP.has(t.op)) { flush(t.op); before = t.op; }
    else if (t.op === '(' || t.op === ')') { flush(';'); before = ';'; out.push(t.op === '(' ? { push: true } : { pop: true }); }
    else cur.push(t);
  }
  flush(';');
  return out;
}
export const shellWrites = (cmd) => shellSteps(cmd).some((x) => !('cd' in x) && !x.push && !x.pop);
// An MCP tool that changes a record: its own name has a word that changes something, and none that only reads.
// Docket's own tools are left alone: add_watch names the very targets it protects.
const MCP_READS = /^(get|list|read|search|query|fetch|find|view|describe|show|lookup|check|count|download|export|browse|preview|snapshot|status|whoami|info|resolve)(_|$)/i;
const MCP_WRITES = /(^|_)(create|update|delete|remove|write|set|add|append|insert|edit|modify|move|rename|copy|trash|share|send|post|publish|upload|submit|batch|replace|clear|archive|merge|patch|put|close|reopen|assign|import|sync|apply|enable|disable|toggle|reply|comment|draft|save|run|execute|start|stop|cancel|schedule|unpublish|restore)(_|$)/i;
export function mcpWrites(tool) {
  const m = /^mcp__([\w-]+)__(.+)$/.exec(String(tool || ''));
  if (!m || m[1] === 'portal') return false;
  return !MCP_READS.test(m[2]) && MCP_WRITES.test(m[2]);
}
// What kind of writing step a call is: 'file', 'shell', 'record', or null for one that only reads.
export function writeKind(tool, input = {}) {
  if (EDIT_TOOLS.has(tool)) return 'file';
  if (SHELL_TOOLS.has(tool)) return shellWrites(input?.command) ? 'shell' : null;
  if (mcpWrites(tool)) return 'record';
  return null;
}

// Every string in a tool's input, however deep.
function strings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}
const pathApi = (platform) => (platform === 'win32' ? path.win32 : path.posix);
const norm = (p, P, platform) => { const r = P.resolve(p).replace(/[\\/]+$/, '') || P.sep; return platform === 'win32' ? r.toLowerCase().replace(/\//g, '\\') : r; };
// A session's scratchpad ($TEMP/claude/<project>/<session>/scratchpad) is its own: never inside a watched folder unless
// the watch names it, or something in it (#1559).
const SCRATCH = /[\\/]claude[\\/][^\\/]+[\\/][^\\/]+[\\/]scratchpad([\\/]|$)/i;
const inside = (p, target, P, platform) => {
  const a = norm(p, P, platform), b = norm(target, P, platform);
  if (SCRATCH.test(a) && !SCRATCH.test(b)) return false;
  return a === b || a.startsWith(b.endsWith(P.sep) ? b : b + P.sep);
};
// A watched path as written: ~ is the home folder, and a Git Bash /c/... path is C:\... on Windows.
function expand(p, { home = '', platform }) {
  let s = String(p || '').trim().replace(/^["']|["']$/g, '');
  if (home && /^~([\\/]|$)/.test(s)) s = home + s.slice(1);
  if (platform === 'win32') { const m = /^\/([a-z])(\/.*)?$/i.exec(s); if (m) s = `${m[1]}:${m[2] || '\\'}`; }
  return s;
}
// The words of a command that may be paths, quotes and redirects taken off.
const commandWords = (cmd) => String(cmd || '').split(/[\s;|&()<>,=`]+/).map((w) => w.replace(/^["']+|["']+$/g, '')).filter((w) => w && /[\\/.~]/.test(w) && !/^-/.test(w) && !/^\w+:\/\//.test(w));

// A target URL or host: { host, prefix } where prefix is the URL down to its path, when one was given.
function urlTarget(t) {
  const s = String(t).trim();
  try {
    const u = new URL(/^\w+:\/\//.test(s) ? s : 'https://' + s);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const pathPart = (u.pathname || '/').replace(/\/+$/, '');
    return host ? { host, prefix: pathPart ? (host + pathPart + u.search).toLowerCase() : '' } : null;
  } catch { return null; }
}
const URL_RE = /\bhttps?:\/\/[^\s"'<>`)\]]+/gi;
function urlHit(texts, target) {
  const t = urlTarget(target); if (!t) return false;
  for (const s of texts) {
    for (const m of s.match(URL_RE) || []) {
      let u; try { u = new URL(m); } catch { continue; }
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      if (host !== t.host && !host.endsWith('.' + t.host)) continue;
      if (!t.prefix || (host + u.pathname + u.search).toLowerCase().startsWith(t.prefix)) return true;
    }
    // a bare host in a command (ssh deploy.example.com, scp x host:/y)
    if (!t.prefix && new RegExp(`(^|[^\\w.-])${t.host.replace(/[.]/g, '\\.')}($|[^\\w.-])`, 'i').test(s.replace(URL_RE, ' '))) return true;
  }
  return false;
}
// An ID inside a string, standing alone (not part of a longer word): a sheet's ID in its URL, a record's in a field.
const idHit = (texts, id) => { const re = new RegExp(`(^|[^A-Za-z0-9_-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_-])`); return texts.some((s) => re.test(s)); };

// The live watches a tool call would touch: [{ watch, target, kind }], or [] when it writes nothing watched.
// cwd: the session's folder, for relative paths in a command; home: for ~.
export function matchCall({ tool, input = {}, cwd = '', home = '', platform = process.platform }, live) {
  const kind = writeKind(tool, input);
  if (!kind || !live?.length) return [];
  const P = pathApi(platform);
  const base = cwd ? expand(cwd, { home, platform }) : '';
  const abs = (p, from = base) => { const e = expand(p, { home, platform }); return P.isAbsolute(e) ? e : from ? P.join(from, e) : ''; };
  const texts = strings(input);
  const files = kind === 'file' ? [input.file_path, input.notebook_path, input.path, input.target_file].filter((x) => typeof x === 'string').map((p) => abs(p)) : [];
  // Each writing step of a command, with the folder it runs in: a `cd <dir> &&` before it moves that folder.
  const steps = [];
  if (kind === 'shell') {
    let at = base; const stack = [];
    for (const st of shellSteps(input.command)) {
      if ('cd' in st) at = st.cd == null ? base : abs(st.cd, at) || base;
      else if (st.push) stack.push(at);
      else if (st.pop) at = stack.length ? stack.pop() : at;
      else steps.push({ at, targets: st.targets && st.targets.map((p) => abs(p, at)), words: st.words.map((p) => abs(p, at)) });
    }
  }
  const hits = [];
  for (const w of live) {
    const t = w.targets || {};
    let hit = null;
    for (const target of t.paths || []) {
      const T = expand(target, { home, platform });
      if (!P.isAbsolute(T)) continue;
      const within = (p) => p && inside(p, T, P, platform);
      // A step whose targets can all be told writes only those. Otherwise any path it names counts, and a writing
      // step run inside a watched folder changes what is in it, whether or not it names a path.
      if (files.some(within) || steps.some((st) => (st.targets ? st.targets.some(within) : st.words.some(within) || within(st.at)))) { hit = target; break; }
    }
    if (!hit && kind !== 'file') hit = (t.ids || []).find((id) => idHit(texts, id)) || (t.urls || []).find((u) => urlHit(texts, u)) || null;
    if (hit) hits.push({ watch: w, target: hit, kind });
  }
  return hits;
}

// What the session is told when the person chose Stop, or when nobody answered in time.
export function stopReason(w, target, how) {
  const said = how === 'stop' ? 'The user chose Stop' : 'Nobody answered Docket\'s Continue / Stop card in time';
  return `${said}: "${w.what}" (watch ${w.id}) is live and depends on ${target}, which this step would change. Do not make this change, and do not get the same result another way. ${how === 'stop' ? 'Tell the user in one line what you were about to do, and carry on with anything that does not touch it.' : 'Ask the user in the chat whether to go ahead, and try the step again only once they say so.'}`;
}
