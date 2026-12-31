// The old autopilot's rules (#821), kept for Agents (#1399) since its guessing was retired (#1423): what kinds of item
// wait on the person, the answers each takes, the hard stops a permission prompt can hit, the level an agent's rules give
// an item (allow, deny or ask), a daily limit, and the history of the runs it made before. Autopilot itself is now
// Docket's own rules (autopilot.mjs, #1469). Kept apart from the server so they can be tested.

// Each kind of item waiting on the person, with the answers it takes. The first answer that only says no (decline)
// is what the rules' "deny" still lets the pilot give.
export const KINDS = {
  permission: { answers: ['allow', 'always', 'deny'], decline: 'deny', what: 'a permission prompt (Allow / Always allow / Deny)' },
  question: { answers: ['answer', 'skip'], decline: 'skip', what: 'a question form (answers by question text, or skip to have it asked in the chat)' },
  plan: { answers: ['allow', 'deny'], decline: 'deny', what: 'a plan waiting for approval (ExitPlanMode)' },
  offer: { answers: ['new', 'here'], decline: 'here', what: 'a New session / Do it here card' },
  card: { answers: ['start', 'dismiss'], decline: 'dismiss', what: 'a suggested session card (Start / Dismiss)' },
  handoff: { answers: ['continue', 'here'], decline: 'here', what: 'a handoff card (Continue in new session / Keep going here)' },
  inbox: { answers: ['start', 'dismiss'], decline: 'dismiss', what: 'work another desk handed over (Start / Dismiss)' },
  cross: { answers: ['send', 'stop'], decline: 'stop', what: "a Send / Don't send card for ask_desk or propose_to_desk" },
  merge: { answers: ['merge'], decline: null, what: 'an open pull request waiting for the person to say merge' },
  signin: { answers: ['dismiss'], decline: 'dismiss', what: 'a private browser sign-in the session needs' },
  remote: { answers: ['allow', 'deny'], decline: 'deny', what: 'another computer asking to use a desk here (Remote Desks)' },
};

// Hard stops: stay with the person unless the rules file names them, whatever the kind's own rule says.
// push (#1597) is apart from merge, so an agent may be let push its own branch and open pull requests while merging and
// pushing to the main branch still wait (a push to main hits both).
export const STOPS = {
  merge: 'merging a pull request or pushing to the main branch',
  push: 'pushing a branch or opening a pull request',
  money: 'spending or moving money',
  secrets: 'reading or handing over passwords, tokens or keys',
  signin: 'signing in',
  delete: 'deleting files, branches or data',
  outside: 'sending to an outside service (email, chat, GitHub, the web)',
  remote: 'letting another desk or computer in',
};

// Safe defaults: permission prompts are allowed, every other kind and every hard stop waits for the person.
export const DEFAULT_RULES = {
  kinds: { ...Object.fromEntries(Object.keys(KINDS).map((k) => [k, 'ask'])), permission: 'allow' },
  stops: Object.fromEntries(Object.keys(STOPS).map((k) => [k, 'ask'])),
  desks: {},
};
const LEVELS = new Set(['allow', 'deny', 'ask']);
// A level as saved: suggest, the learning level of the retired guessing (#917), reads as ask.
const level = (v) => (v === 'suggest' ? 'ask' : v);

// The rules file as read (any shape) made safe: unknown kinds, stops and levels are dropped, and what is missing
// takes the default. desks: per-desk kinds and stops laid over the rest.
export function cleanRules(raw) {
  const pick = (o, keys) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {})
    .map(([k, v]) => [k, level(v)]).filter(([k, v]) => keys.includes(k) && LEVELS.has(v)));
  const kinds = Object.keys(KINDS), stops = Object.keys(STOPS);
  const desks = {};
  for (const [id, d] of Object.entries(raw?.desks && typeof raw.desks === 'object' ? raw.desks : {})) {
    desks[id] = { kinds: pick(d?.kinds, kinds), stops: pick(d?.stops, stops) };
  }
  return { kinds: { ...DEFAULT_RULES.kinds, ...pick(raw?.kinds, kinds) }, stops: { ...DEFAULT_RULES.stops, ...pick(raw?.stops, stops) }, desks };
}

// What a permission prompt touches, from its tool and input: the hard stops it hits.
const SHELL = /^(Bash|PowerShell|BashOutput|mcp__.*__(shell|exec|run_command|terminal)\w*)$/i;
const RULES_BY_TEXT = [
  ['merge', /\bgh\s+pr\s+merge\b|\bgit\s+push\b[^\n;|&]*\b(master|main)\b|\bgit\s+merge\b/i],
  ['delete', /(^|[\s;&|(])(rm|rmdir|rd|del|erase|Remove-Item|ri|shred|unlink)(\s|$)|\bgit\s+(clean|reset\s+--hard|branch\s+-[dD]\b|push\b[^\n;|&]*(--delete|\s:))|\bgh\s+\w+\s+delete\b|\bDROP\s+(TABLE|DATABASE)\b|\bDELETE\s+FROM\b|--force\b|\bpush\s+-f\b|\bgit\s+worktree\s+remove\b/i],
  ['secrets', /\b(passw(or)?d|secret|api[_-]?key|private[_-]?key|credential|auth\s+token|access[_-]?token|bearer)\b|\.env\b|\.pem\b|\bid_(rsa|ed25519)\b|\bGH_TOKEN\b|\bgh\s+auth\s+token\b/i],
  ['money', /\b(payment|purchase|checkout|invoice|refund|charge|billing|stripe|paypal|subscribe|subscription|buy)\b/i],
  ['push', /\bgit\s+push\b|\bgh\s+pr\s+create\b/i],
  ['outside', /\bgh\s+pr\s+(comment|edit|close|reopen|review|merge|delete)\b|\bgh\s+(issue|release|repo|gist)\s+(create|comment|edit|close|reopen|review|merge|delete)\b|\bgh\s+api\b[^\n]*(-X|--method)\s*(POST|PUT|PATCH|DELETE)\b|\bcurl\b[^\n]*(-X\s*(POST|PUT|PATCH|DELETE)|\s(-d|--data\S*|-F|--form)\s)|\bInvoke-(RestMethod|WebRequest)\b[^\n]*-Method\s+(Post|Put|Patch|Delete)\b|\bnpm\s+publish\b|\bscp\b|\bsftp\b/i],
];
const RULES_BY_TOOL = [
  ['merge', /merge/i],
  ['delete', /delete|trash|remove|recycle|drop|purge|destroy/i],
  ['secrets', /secret|password|credential|token|auth/i],
  ['money', /pay|purchase|checkout|invoice|refund|charge|billing|order|ads?_/i],
  ['signin', /needs_signin|sign_?in|login/i],
  ['outside', /send|post|reply|forward|publish|share|upload|comment|message|create|update|schedule|invite|respond|add_|draft/i],
];
export function permissionStops(tool = '', input = {}) {
  const hit = new Set();
  const text = SHELL.test(tool) ? String(input?.command ?? '') : '';
  for (const [stop, re] of RULES_BY_TEXT) if (text && re.test(text)) hit.add(stop);
  // Connected services: Docket's own tools and the private browser stay in, everything else is outside.
  const service = /^mcp__/.test(tool) && !/^mcp__(portal|playwright)__/.test(tool);
  if (service) for (const [stop, re] of RULES_BY_TOOL) if (re.test(tool.split('__').slice(2).join('__'))) hit.add(stop);
  if (/^mcp__portal__(recycle|remove_folder_later)$/.test(tool)) hit.add('delete');
  if (/^mcp__portal__(needs_signin)$/.test(tool)) hit.add('signin');
  if (/^mcp__portal__(ask_desk|propose_to_desk|ask_company|propose_to_company)$/.test(tool)) hit.add('remote');
  if (/^(WebFetch|WebSearch)$/.test(tool) && /^(POST|PUT|PATCH|DELETE)$/i.test(String(input?.method || ''))) hit.add('outside');
  // A file written or read where secrets live.
  const file = String(input?.file_path ?? input?.path ?? '');
  if (file && /(^|[\\/])(\.env[^\\/]*|[^\\/]*\.pem|id_(rsa|ed25519)[^\\/]*|credentials[^\\/]*|[^\\/]*secret[^\\/]*)$/i.test(file)) hit.add('secrets');
  return [...hit];
}

// labs:start
// What a cloud agent's tool call touches (#1399 step 4): a Managed Agents run, its tools under the names Docket's chat
// gives them (cloud-agents.mjs toolName). Its sandbox is Anthropic's, not this computer, so reading, searching and
// writing files there touch nothing of the person's but secrets; its shell is read as a local one's, plus what reaches
// outside from a sandbox (mail, other computers, cloud accounts, a script posting data). Its connected services are all
// outside services (none is Docket's own), read by their tool's name, and one whose name does not say it only reads
// counts as sending outside. Anything else it calls is not known here, so it counts as sending outside too: it waits.
const CLOUD_KNOWN = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch']);
const CLOUD_SHELL = [
  ['outside', /\b(ssh|telnet|ftp|sendmail|mailx?|mutt|swaks|msmtp)\s|\bnc\s+-?\w*\s*\S+\s+\d+|\brsync\b[^\n;|&]*\S+:|\b(aws|gcloud|gsutil|az|kubectl|heroku|vercel|netlify|firebase|wrangler)\s|\bdocker\s+push\b|\btwine\s+upload\b|\bwget\b[^\n]*--post-(data|file)|\brequests\.(post|put|patch|delete)\b|\bmethod\s*[:=]\s*['"](POST|PUT|PATCH|DELETE)['"]|\bsmtplib\b|\burlopen\([^)]*data\s*=/i],
  ['secrets', /\bprintenv\b|(^|[\s;&|(])env\s*($|[;&|>])|\/proc\/self\/environ|\$\{?\w*(TOKEN|SECRET|PASSWORD|API_?KEY)\w*\}?/i],
];
const READS = /^(get|list|search|read|fetch|find|query|view|describe|lookup|count|show|retrieve|download|check|status|inspect|preview|whoami|me)$/i;
const WRITES = /^(send|post|reply|forward|publish|share|upload|comment|create|update|add|schedule|invite|respond|draft|write|set|put|patch|edit|move|submit|mark|label|archive|run|execute)$/i;
export function cloudStops(tool = '', input = {}) {
  if (/^mcp__/.test(tool)) {
    const name = tool.split('__').slice(2).join('__'), hit = new Set();
    for (const [stop, re] of RULES_BY_TOOL) if (re.test(name)) hit.add(stop);
    // A name that says it only reads (get_message, list_orders) sends, spends or deletes nothing, whatever nouns it
    // has: only reading secrets stops it.
    const words = name.split(/[_\-.\s]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
    if (words.some((w) => READS.test(w)) && !words.some((w) => WRITES.test(w))) { for (const st of hit) if (st !== 'secrets') hit.delete(st); }
    else if (!hit.size) hit.add('outside');
    for (const st of permissionStops('Read', input)) hit.add(st); // a secrets file it is handed
    return [...hit];
  }
  if (tool === 'Bash') {
    const hit = new Set(permissionStops('Bash', input)), cmd = String(input?.command ?? '');
    for (const [stop, re] of CLOUD_SHELL) if (re.test(cmd)) hit.add(stop);
    return [...hit];
  }
  return CLOUD_KNOWN.has(tool) ? permissionStops(tool, input) : ['outside'];
}
// labs:end

// The hard stops an item hits, by kind (a permission prompt by what it touches).
export function itemStops(item) {
  switch (item.kind) {
    case 'merge': return ['merge'];
    case 'signin': return ['signin'];
    case 'cross': case 'remote': return ['remote'];
    case 'inbox': return ['remote', 'money']; // runs on, and bills to, the desk it was handed to
    case 'permission': case 'plan': return item.cloud ? cloudStops(item.tool, item.input) : permissionStops(item.tool, item.input); // labs:line
    default: return [];
  }
}

// The pilot never approves itself: what a pilot run raised (its own session, a card it made) stays with the person.
export const OWN_RUN = 'raised by a pilot run itself';
// Work handed over from another computer (#1330) stays with a person at this one, whatever the rules say.
export const FROM_COMPUTER = 'handed over from another computer: only a person here starts it';

// The one-time move to per desk (#973) for a computer that used the autopilot before: state.pilot as saved, and the
// sessions. on stays as enabled, with no desk engaged (a note says to engage it from 🤖); the Autopilot desk's
// sessions are archived and the desk leaves the desk list (its folders stay on disk); the "Runs on" brand and the run
// fallbacks go. Runs on the desks themselves are left as they are. Returns { pilot, archive: [session ids], dropDesk:
// the old desk's id or null, changed }; run again on its own result it changes nothing.
export function migratePilot(pilot, sessions = {}) {
  if (!pilot || typeof pilot !== 'object' || pilot.perDesk) return { pilot, archive: [], dropDesk: null, changed: false };
  const { desk, brand, gear, session, runAt, fallback, ...keep } = pilot;
  const archive = desk ? Object.entries(sessions || {}).filter(([, r]) => r && r.client === desk && !r.archived).map(([id]) => id) : [];
  // going: a run of the old desk going at the upgrade is dropped (its session is archived); runs on a desk stay.
  const going = Object.fromEntries(Object.entries(keep.going || {}).filter(([, r]) => r && r.host !== desk || !desk));
  return { pilot: { ...keep, on: !!keep.on, going, engaged: {}, perDesk: true, ...(keep.on ? { movedNote: true } : {}) }, archive, dropDesk: desk || null, changed: true };
}

// The level the rules give an item: its desk's rule for its kind over the general one, then any hard stop it hits
// that the rules do not name as allow or deny pulls it back to ask. Returns { level, stops, why }.
// ownRun: (item) => whether a pilot run raised it; that stays with the person, whatever the rules say.
export function ruleFor(rules, item, ownRun) {
  if (typeof ownRun === 'function' && ownRun(item)) return { level: 'ask', stops: itemStops(item), why: OWN_RUN };
  if (item.fromComputer) return { level: 'ask', stops: itemStops(item), why: FROM_COMPUTER };
  const r = cleanRules(rules), desk = r.desks[item.desk] || { kinds: {}, stops: {} };
  const kind = desk.kinds[item.kind] || r.kinds[item.kind] || 'ask';
  const stops = itemStops(item);
  let lv = kind, why = `the rules say ${kind} for ${item.kind}`;
  for (const st of stops) {
    const s = desk.stops[st] || r.stops[st];
    // A hard stop only lets the item through as far as the rules name it: allow lets the kind's rule stand, deny lets
    // it decline at most, and anything else (ask, or not named) keeps it with the person.
    if (s === 'ask' || !s) return { level: 'ask', stops, why: `hard stop: ${STOPS[st]}` };
    if (s === 'deny' && lv === 'allow') { lv = 'deny'; why = `hard stop: ${STOPS[st]} (the rules let it be declined only)`; }
  }
  return { level: lv, stops, why };
}

// ---------- the daily limit (#1194) ----------
// A desk's daily limit in dollars: its own (0 is no runs at all), else CAP_DEFAULT. caps: state.pilot.caps, desk -> $.
export const CAP_DEFAULT = 5;
export function deskCap(caps, desk) {
  const v = caps?.[desk];
  return Number.isFinite(v) && v >= 0 ? v : CAP_DEFAULT;
}
// What a desk's runs cost today, from its runs ([{ at, cost }]), and why no run starts there now ('' while under the
// cap). day: a time's local day, as runsByDay takes it.
export function spentToday(runs, now = Date.now(), day = localDay) {
  const today = day(now);
  return Math.round((runs || []).filter((r) => day(r.at) === today).reduce((n, r) => n + (r.cost || 0), 0) * 1e4) / 1e4;
}

// ---------- the runs it made before ----------
// Finished runs stay a week, so the person can read what they did, and are archived after that. sessions:
// state.sessions (a run is marked pilotRun, #914). going: the ids of the runs going now. Returns the ids to archive now.
export const RUN_KEEP_MS = 7 * 24 * 3600000;
export function runsToArchive(sessions, going = [], now = Date.now()) {
  const running = new Set(typeof going === 'string' ? [going] : going || []);
  return Object.entries(sessions || {}).filter(([id, r]) => r && r.pilotRun && !r.archived && !running.has(id)
    && Number.isFinite(r.createdAt) && now - r.createdAt > RUN_KEEP_MS).map(([id]) => id);
}

// A desk's runs by day, newest first: [{ day: 'YYYY-MM-DD', cost, runs }], each day's cost the sum of its runs'.
// runs: [{ at, cost, ... }]. day: a time's local day.
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function runsByDay(runs, day = localDay) {
  const out = new Map();
  for (const r of [...(runs || [])].sort((a, b) => b.at - a.at)) {
    const k = day(r.at), d = out.get(k) || out.set(k, { day: k, cost: 0, runs: [] }).get(k);
    d.cost = Math.round((d.cost + (r.cost || 0)) * 1e4) / 1e4; d.runs.push(r);
  }
  return [...out.values()];
}

// The open cards (proposals, handoffs) and sign-in needs that wait on the person, from sessions not archived (#984):
// an archived session's row shows nothing, so a card left open in it is nothing anyone can answer, and it must not
// count toward the offer to engage or a run. archived(desk, sessionId) says which sessions are archived.
export function openWaiting({ proposals = [], handoffs = [], sessions = {}, archived = () => false }) {
  const shown = (desk, id) => !id || !archived(desk, id);
  return {
    proposals: proposals.filter((p) => p.ev.state === 'open' && shown(p.client, p.parentId)),
    handoffs: handoffs.filter((h) => h.ev.state === 'open' && shown(h.client, h.sessionId)),
    signins: Object.entries(sessions).filter(([id, rec]) => rec?.needsSignin && rec.client && shown(rec.client, id)),
  };
}
