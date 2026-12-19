// Talk mode's words (#1105): what a heard sentence asks for, which desk or session a spoken name means, what to read
// aloud from a reply, and the words that prime the speech model. Nothing here touches the page or the microphone.
// No imports: the page loads this file too (GET /talk-grammar.mjs, from talk.mjs), so the rules are the ones tested here.

const NUMBERS = { zero: 0, one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Lower case, punctuation gone, number words as digits, and "Q 7", "queue seven" or "cue 7" as q7.
export function normalize(text) {
  let t = ` ${String(text || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ')} `;
  t = t.replace(/ (twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety) (one|two|three|four|five|six|seven|eight|nine) /g,
    (m, a, b) => ` ${NUMBERS[a] + NUMBERS[b]} `);
  const qWord = '(?:q|queue|cue|kyu|que|question)';
  t = t.replace(new RegExp(` ${qWord} ?(\\d+|${Object.keys(NUMBERS).join('|')}) `, 'g'), (m, n) => ` q${/\d/.test(n) ? n : NUMBERS[n]} `);
  t = t.replace(new RegExp(` ${qWord} ?(\\d+|${Object.keys(NUMBERS).join('|')}) `, 'g'), (m, n) => ` q${/\d/.test(n) ? n : NUMBERS[n]} `);
  return t.replace(/\s+/g, ' ').trim();
}

// The words the speech model may mishear for a command word, read as the command word.
const SOUNDS_LIKE = [[/^(?:sent|sand|cent|scent)$/, 'send'], [/^(?:merch|merged|merj)$/, 'merge'], [/^(?:reed|red)$/, 'read']];
const fixWord = (w) => { for (const [re, to] of SOUNDS_LIKE) if (re.test(w)) return to; return w; };

const YES = /^(?:yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|do it|go ahead|send|send it|yes send|yes send it|yes please|please do|correct|right)$/;
const NO = /^(?:no|nope|cancel|cancel that|cancel it|never mind|nevermind|forget it|dont|do not|abort|scratch that|clear|clear it)$/;

// The text after a dictation word, taken from what was heard (its own capitals and punctuation), not the normalized form.
function after(raw, words) {
  const re = new RegExp(`^\\W*(?:${words})\\b[\\s,:;.-]*`, 'i');
  const m = String(raw).match(re);
  if (!m) return '';
  const rest = String(raw).slice(m[0].length).trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : '';
}
const DICTATE = 'tell (?:it|them|him|her|the session|claude)(?: that)?|reply(?: with)?|respond(?: with)?|answer(?: with)?|say|dictate|message|write';

// "what's the question", "what was its question", "read the question", "what is the first question", "second question"
const NTH = { first: 1, '1st': 1, one: 1, second: 2, '2nd': 2, two: 2, third: 3, '3rd': 3, three: 3, fourth: 4, '4th': 4, four: 4 };
const Q_LEAD = '(?:whats|what is|what was|what are|read|read me|say|repeat)(?: the| its| their| that)?', Q_NTH = `(${Object.keys(NTH).join('|')})`;
// "the second one" alone may pick an option, so "one" needs a lead word ("what's the second one")
const QUESTION = new RegExp(`^(?:and )?(?:(?:${Q_LEAD} )?(?:the )?(?:${Q_NTH} question|questions?)|${Q_LEAD} (?:the )?${Q_NTH} one)(?: again| then| please)?$`);
// "merge", "please merge", "merge it", "merge 1357", "merge the relay fix one" (#1364)
const MERGE = /^(?:please |go ahead and )?merge(?: (.+))?$/;
// A number said as digits or number words, read as one: "1357", "13 57", "thirteen 57", "one three five seven".
export function spokenNumber(t) {
  const w = String(t || '').trim().split(' ').filter(Boolean), word = (x) => Object.hasOwn(NUMBERS, x) && !['to', 'too', 'for', 'ate'].includes(x);
  if (!w.length || !w.every((x) => /^\d+$/.test(x) || word(x))) return null;
  return Number(w.map((x) => (/^\d+$/.test(x) ? x : String(NUMBERS[x]))).join('')) || null;
}

// What a heard sentence asks for. ctx.pending: something waits on a spoken yes or cancel, so those words answer it
// first. ctx.desks ([{ name }]): a sentence may start with a desk's name (#1371, leadDesk). Returns { kind, ... } (kind
// 'none' when it is not a command), with risky set on what needs a yes first.
export function parse(raw, ctx = {}) {
  const t = normalize(raw).split(' ').map(fixWord).join(' ');
  if (!t) return { kind: 'none', heard: '' };
  if (ctx.pending && YES.test(t)) return { kind: 'yes' };
  if (ctx.pending && NO.test(t)) return { kind: 'cancel' };
  const lead = ctx.desks?.length ? leadDesk(raw, ctx.desks) : null;
  if (lead) return onDesk(parse(lead.rest, { ...ctx, desks: null }), lead);
  let m;
  if (/^(?:stop|skip|quiet|hush|be quiet|shut up|stop reading|stop talking|enough|thats enough)$/.test(t)) return { kind: 'stop' };
  if (/^(?:stop|interrupt|halt|abort) (?:the |this )?(?:session|turn|work|it now)$|^interrupt(?: it| this| this one| that one)?$/.test(t)) return { kind: 'interrupt', risky: true };
  // "interrupt relay fix", "stop the relay fix session" (#1371): that session, found in talk.mjs
  if ((m = t.match(/^(?:interrupt|halt) (?:the )?(.+?)(?: session| one| chat)?$|^stop (?:the )?(.+?) (?:session|one|chat)$/))) {
    const name = sessionName(m[1] || m[2]);
    if (name) return { kind: 'interrupt', name, risky: true };
  }
  // On request (#1190): what talk mode heard (or the message waiting on send), and the replies not read aloud yet.
  if (/^(?:read back|readback|read it back|read that back|read back what (?:i said|you heard)|what did you hear|what did i say)$/.test(t)) return { kind: 'readBack' };
  // The last status announcement again, chime included (#1374).
  if (/^(?:repeat|repeat that|repeat the last (?:one|line|announcement)|what was that|say that again|say it again|come again)$/.test(t)) return { kind: 'repeat' };
  if (/^(?:read unread|read the unread|read (?:the )?unread (?:ones|replies)|catch me up|catch up|read what i missed)$/.test(t)) return { kind: 'unread' };
  if (/^(?:read|read it|read that|read this|read the (?:reply|answer|last reply)|read again|read it again|read that again|again|what did it say)$/.test(t)) return { kind: 'read' };
  // A question read word for word (#1497): "what's the question" (the one just announced), "the second question".
  if ((m = t.match(QUESTION))) return { kind: 'question', ...(m[1] || m[2] ? { nth: NTH[m[1] || m[2]] } : {}) };
  // Dictation next: "tell it to merge" is a message, not a merge.
  const said = after(raw, DICTATE);
  if (new RegExp(`^(?:${DICTATE})\\b`).test(t) && said) return { kind: 'dictate', text: said };
  if ((m = t.match(/^q(\d+)(?: (.+))?$/))) {
    if (!m[2]) return { kind: 'none', heard: raw };
    // The answer as heard: as many of the last words heard as the answer has once normalized.
    const heardWords = String(raw).trim().split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
    return { kind: 'answer', n: Number(m[1]), text: heardWords.slice(-m[2].split(' ').length).join(' ') || m[2] };
  }
  if (/^(?:send|send it|send that|send the message|send message)$/.test(t)) return { kind: 'send' };
  if (/^(?:cancel|cancel that|cancel it|never mind|nevermind|clear(?: (?:it|that|the box))?|scratch that|forget it)$/.test(t)) return { kind: 'cancel' };
  if ((m = t.match(MERGE))) {
    // "merge 1357", "merge pull request 1357", "merge the relay fix one" (#1364): which session's merge, found in talk.mjs
    const rest = (m[1] || '').replace(/^(?:it|that|this)\b ?/, '').replace(/^(?:the )?(?:pull request|pr|branch|request)(?: (?:number|no))? ?/, '').replace(/^(?:number|no) /, '').trim();
    const n = spokenNumber(rest);
    if (!rest) return { kind: 'merge', risky: true };
    if (n) return { kind: 'merge', n, risky: true };
    const name = rest.replace(/^(?:in|for|on) /, '').replace(/^the /, '').replace(/ (?:one|session|chat)$/, '').replace(/(?:s)? (?:pull request|pr)$/, '').trim();
    if (name && !/\b(?:into|with|from|and|then|to|main|master)\b/.test(name) && name.split(' ').length <= NAME_WORDS) return { kind: 'merge', name, risky: true };
  }
  // "archive", "archive that one": the session just read aloud, else the open one; "archive hidden desks", "archive the
  // relay fix session", "close relay fix" (#1371): that session. "close" with a name that fits no session is a message.
  if (/^(?:archive|close) (?:this|it|this one|this session|the session|that one|that|that session|it now)$|^archive$/.test(t)) return { kind: 'archive', risky: true };
  if ((m = t.match(/^(archive|close) (.+)$/))) {
    const name = sessionName(m[2]);
    if (name) return { kind: 'archive', name, ...(m[1] === 'close' ? { close: true } : {}), risky: true };
  }
  if (/^(?:more|read more|go on|keep going|continue|continue reading|keep reading|and then|whats next|the rest|read the rest)$/.test(t)) return { kind: 'more' };
  // "read the T3 comparison", "read me what relay fix said" (#1672): that session's latest reply, open or not
  if ((m = t.match(/^read (?:me )?(?:what )?(.+?)(?: (?:said|says|wrote|replied))?$/))) {
    const name = sessionName(m[1].replace(/s? (?:last )?(?:reply|answer)$/, ''));
    if (name && !/^(?:me|aloud|out loud|back(?: .*)?|(?:it|that|this) (?:out|aloud|out loud|to me))$/.test(name)) return { kind: 'read', name };
  }
  if (/^(?:next|next waiting|next one waiting|next session|next session waiting(?: on me)?|next one|whats waiting|what is waiting|whats next waiting|waiting on me|next on me)$/.test(t)) return { kind: 'next' };
  if ((m = t.match(/^(?:scroll |page |go |go to the |go to |jump to (?:the )?|to the )?(up|down|top|bottom|start|end|beginning)(?: of (?:the )?(?:chat|page|session))?$/))
    && (m[1] === 'top' || m[1] === 'bottom' || m[1] === 'start' || m[1] === 'end' || m[1] === 'beginning' || /^(?:scroll|page)/.test(t))) {
    return { kind: 'scroll', dir: { start: 'top', beginning: 'top', end: 'bottom' }[m[1]] || m[1] };
  }
  const fresh = parseNew(raw);
  if (fresh) return fresh;
  if ((m = t.match(/^(?:(?:go to|switch to|change to|show|open|take me to) )?(?:the )?(.+?) desk$|^desk (.+)$/))) return { kind: 'desk', name: (m[1] || m[2]).trim() };
  if ((m = t.match(/^(?:open|show(?: me)?|go to|switch to|take me to|jump to|bring up|find)(?: up)? (.+)$/))) {
    const name = m[1].replace(/^the /, '').replace(/^(?:session|chat|one|conversation)(?: (?:about|called|named|on|for|with|titled))? ?/, '').replace(/^(?:about|called|named) /, '').replace(/ (?:session|one|chat)$/, '').trim();
    return name ? { kind: 'open', name } : { kind: 'none', heard: raw };
  }
  return { kind: 'none', heard: raw };
}

// ---------- where a sentence goes (#1148) ----------
// Talk mode does a sentence itself only when the whole of it is one of its screen commands. Everything else is a
// message for the open session (or the first message of a new one), which does the work with the tools it has.
const SCREEN = new Set(['yes', 'cancel', 'stop', 'send', 'readBack', 'repeat', 'unread', 'question', 'more', 'read', 'next', 'scroll', 'answer', 'merge', 'archive', 'interrupt']);
// a command with a spoken name in it, which may run on into a message
const NAMED = new Set(['open', 'desk', 'new']);
const NAME_WORDS = 4;
// The sentences in what was heard: split on . ! ? ; and on "and then" / ", then".
export function clauses(text) {
  return String(text || '').split(/(?<=[.!?;])\s+|\s*,?\s+(?:and then|and after that|after that)\s+|,\s+then\s+/i)
    .map((s) => s.replace(/^[\s,]+|[\s.!?;,]+$/g, '')).filter((s) => /[a-z0-9]/i.test(s));
}
// "Tell it to use the second option" → "To use the second option": only "tell ..." is taken off; any other sentence
// goes as it was said ("write a test" keeps its "write").
const TELL = /^\W*tell (?:it|them|him|her|the session|claude)\b(?: that)?[\s,:;.-]*/i;
// Where a heard sentence goes. parsed: parse() of it. known(parsed): the name in an open / desk / new command fits a
// session, desk or group well. Returns { via: 'local' } to do parsed here, or { via: 'message', text }.
export function route(text, parsed, { known } = {}) {
  const k = parsed?.kind || 'none', said = String(text || '').trim();
  const message = () => {
    const m = said.match(TELL), rest = m ? said.slice(m[0].length).trim() : said;
    return { via: 'message', text: rest ? rest[0].toUpperCase() + rest.slice(1) : said };
  };
  if (k === 'archive' && parsed.close) return known?.(parsed) ? { via: 'local' } : message(); // "close the dialog first" is work
  if (SCREEN.has(k) || k === 'deskSay') return { via: 'local' };
  // A new session's first message may run on for sentences (#1371): only the desk and group names have to fit.
  if (!NAMED.has(k) || (k !== 'new' && clauses(said).length > 1)) return message();
  if (known?.(parsed)) return { via: 'local' };
  const name = (k === 'new' ? [parsed.desk, parsed.group] : [parsed.name, parsed.desk, parsed.group, parsed.title]).filter(Boolean).join(' ');
  const n = normalize(name).split(' ').filter(Boolean).length;
  return n <= NAME_WORDS && !/\b(?:and|then|but|so|because)\b/.test(normalize(name)) ? { via: 'local' } : message();
}

// ---------- desks and sessions said anywhere in a sentence (#1371) ----------
// The words as heard, each lower case with its punctuation gone, where it sits in the text, and whether a comma (or
// other mark) ends it.
const toks = (raw) => [...String(raw ?? '').matchAll(/\S+/g)]
  .map((m) => ({ w: m[0].toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ''), start: m.index, end: m.index + m[0].length, mark: /[,;:.!?]$/.test(m[0]) }))
  .filter((x) => x.w);
const up1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const restOf = (raw, tk) => up1(String(raw).slice(tk.start).replace(/^[\s,;:.-]+/, '').trim());

// A session's name after "archive", "close" or "interrupt": the words with "the" and a closing "one"/"session" taken
// off, or '' when they are not a name (too many words, or a sentence of work: "archive the logs and then ...").
const NOT_A_NAME = /^(?:it|this|that|them|everything|all|all of them)$/;
function sessionName(s) {
  const name = String(s || '').replace(/^(?:the|that|this) /, '').replace(/ (?:one|session|chat)$/, '').trim();
  return name && !NOT_A_NAME.test(name) && !/\b(?:into|with|from|and|then|to|after|before|because|so|when|if)\b/.test(name) && name.split(' ').length <= NAME_WORDS + 2 ? name : '';
}

// A desk's name said first: "Contoso, new session about the quote form", "Contoso new session", "Contoso, tell it yes".
// Taken as a desk only when a comma follows it or what follows starts a new session, and it fits a desk well.
// desks: [{ name }]. Returns { desk (its name as listed), rest (what follows, as heard) } or null.
export function leadDesk(raw, desks, sure = 0.8) {
  const T = toks(raw), items = desks.map((d) => ({ id: d.name, label: d.name }));
  for (let n = Math.min(3, T.length - 1); n >= 1; n--) {
    const hit = bestMatch(T.slice(0, n).map((x) => x.w).join(' '), items, sure);
    if (!hit) continue;
    const rest = restOf(raw, T[n]);
    if (T[n - 1].mark || parseNew(rest)) return { desk: hit.label, rest };
  }
  return null;
}
// What a sentence after a desk's name does: a new session there, a message for that desk (deskSay:
// to the session just read aloud on it, else a new session there), or any other command as it is.
function onDesk(c, { desk, rest }) {
  if (c.kind === 'new') return { ...c, desk: c.desk || desk };
  if (c.kind === 'none') return { kind: 'deskSay', desk, text: rest };
  if (c.kind === 'dictate') return { kind: 'deskSay', desk, text: c.text };
  if (c.kind === 'answer') return { kind: 'deskSay', desk, text: `Q${c.n} ${c.text}` };
  return c;
}

// A new session, said any way round: "new session", "start a session in Contoso in the sales group to fix X", "new
// Contoso session about X", "spin up a session on the Northwind desk", "new session in Contoso, sales group, about X".
// Returns { kind: 'new', desk, group?, title, text?, risky } or null: desk and group as said (lower case, matched in
// talk.mjs), title from "called X" (or "about X"), and text, the rest as heard, its first message.
const NEW_VERB = new Set(['start', 'open', 'create', 'make', 'begin', 'spin', 'kick', 'fire']);
const LEAD_FILL = new Set(['please', 'lets', 'can', 'could', 'would', 'you', 'ok', 'okay', 'so', 'now', 'um', 'uh', 'hey']);
const SESSION_W = new Set(['session', 'chat', 'conversation']);
const PLACE = new Set(['in', 'on', 'at', 'under', 'for']);
const LINK = new Set(['to', 'about', 'and', 'that', 'so', 'regarding', 'which']);
const TITLED = new Set(['called', 'named', 'titled']);
export function parseNew(raw) {
  const T = toks(raw), W = T.map((x) => x.w);
  let i = 0;
  while (LEAD_FILL.has(W[i])) i++;
  const verb = NEW_VERB.has(W[i]) ? W[i++] : '';
  if (verb && ['up', 'off'].includes(W[i])) i++; // spin up, kick off
  const art = ['a', 'an', 'another'].includes(W[i]);
  if (art) i++;
  const isNew = W[i] === 'new';
  if (isNew) i++;
  // "open the relay session" opens one; "make the session faster" is work
  if ((!verb && !isNew) || (verb === 'open' && !isNew) || (verb && !isNew && !art)) return null;
  // the session word within four words; any words before it name the desk ("new Contoso session")
  let k = i;
  while (k < W.length && k - i < 4 && !SESSION_W.has(W[k])) k++;
  if (!SESSION_W.has(W[k])) return null;
  const between = W.slice(i, k).filter((w) => w !== 'the');
  if (between.some((w) => PLACE.has(w) || LINK.has(w) || TITLED.has(w))) return null;
  let desk = between.join(' '), group = '', title = '', text = '', about = false;
  const join = (a, b) => W.slice(a, b).filter((w) => w !== 'the').join(' ');
  // a phrase's words: up to four, ending before a place, link or title word, or after a comma
  const phrase = (j) => { let e = j; while (e < W.length && e - j < 4 && !PLACE.has(W[e]) && !LINK.has(W[e]) && !TITLED.has(W[e])) { if (['group', 'desk'].includes(W[e])) return { e, mark: W[e] }; e++; if (T[e - 1].mark) break; } return { e, mark: '' }; };
  let j = k + 1;
  while (j < W.length) {
    const w = W[j];
    if (w === 'please') { j++; continue; }
    if (PLACE.has(w)) { // "in the sales group", "in Contoso", "on the Northwind desk"; "for" only with "desk" or "group"
      const p = phrase(j + 1);
      if (p.mark === 'group' && p.e > j + 1) { group = join(j + 1, p.e); j = p.e + 1; continue; }
      if (p.mark === 'desk' && p.e > j + 1) { desk = join(j + 1, p.e); j = p.e + 1; continue; }
      if (w !== 'for' && p.e > j + 1 && !desk) { desk = join(j + 1, p.e); j = p.e; continue; }
      text = restOf(raw, T[j]); break;
    }
    if (TITLED.has(w)) { // "called invoice cleanup", up to a place word, a link or the end
      let e = j + 1; while (e < W.length && !PLACE.has(W[e]) && !LINK.has(W[e])) e++;
      if (e > j + 1) title = String(raw).slice(T[j + 1].start, T[e - 1].end).replace(/[\s,;:.!?]+$/, '');
      j = e; continue;
    }
    if (LINK.has(w)) { about = w === 'about' || w === 'regarding'; if (j + 1 < W.length) text = restOf(raw, T[j + 1]); break; }
    const p = phrase(j); // ", sales group," on its own
    if (p.mark === 'group' && p.e > j) { group = join(j, p.e); j = p.e + 1; continue; }
    text = restOf(raw, T[j]); break;
  }
  if (about && !title) title = text.replace(/[\s,;:.!?]+$/, '').split(/\s+/).slice(0, 8).join(' ');
  return { kind: 'new', desk, ...(group ? { group } : {}), title, ...(text ? { text } : {}), risky: true };
}

// Which session "archive" or "interrupt" means (#1371): the one named (its best fit; the session just read aloud wins
// a near tie), else the session just read aloud (asked: its id), else the open one. sessions: [{ id, title, desk }],
// this desk's first. Returns { target } or { why }, said when none fits.
export function sessionTarget({ name = '', id = '' } = {}, { sessions = [], asked = null, open = null, min = 0.7 } = {}) {
  if (id) { const t = sessions.find((s) => s.id === id); return t ? { target: t } : { why: 'That session is not listed any more.' }; } // the interpreter's pick (#1365)
  if (name) {
    const hit = bestMatch(name, sessions.map((s) => ({ ...s, label: s.title })), min);
    if (!hit) return { why: `No session matches "${name}".` };
    const pick = hit.close && [asked, open].includes(hit.close.id) && ![asked, open].includes(hit.id) ? hit.close : hit;
    return { target: sessions.find((s) => s.id === pick.id) };
  }
  const t = sessions.find((s) => s.id === asked) || sessions.find((s) => s.id === open);
  return t ? { target: t } : { why: 'Open a session first.' };
}

// ---------- names ----------
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'in', 'on', 'one', 'session', 'chat', 'about', 'called', 'named', 'desk', 'that', 'this', 'with', 'is', 'it']);
const words = (s) => normalize(s).split(' ').filter((w) => w && !STOP.has(w));
function lev(a, b) {
  if (a === b) return 0;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}
const wordSim = (a, b) => (a === b ? 1 : (b.startsWith(a) && a.length >= 3) || (a.startsWith(b) && b.length >= 3) ? 0.85 : 1 - lev(a, b) / Math.max(a.length, b.length));

// How well a spoken name fits a label, 0 to 1: each spoken word's best fit among the label's words, averaged, and a
// little more when the words run together in the label ("relay fix" in "Relay fix for the proxy").
export function nameScore(spoken, label) {
  const q = words(spoken), l = words(label);
  if (!q.length || !l.length) return 0;
  const joined = l.join('');
  const per = q.map((w) => Math.max(...l.map((x) => wordSim(w, x)), joined.includes(w) && w.length >= 4 ? 0.8 : 0));
  let s = per.reduce((a, b) => a + b, 0) / q.length;
  if (normalize(label).includes(q.join(' '))) s = Math.min(1, s + 0.1);
  return s;
}

// The best fit for a spoken name among items ({ id, label }), or null when nothing fits well enough.
// close: the runner-up fits nearly as well, so the page says which one it took.
export function bestMatch(spoken, items, min = 0.62) {
  const scored = items.map((it) => ({ ...it, score: nameScore(spoken, it.label) })).filter((x) => x.score >= min).sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  return { ...scored[0], close: scored.length > 1 && scored[0].score - scored[1].score < 0.05 ? scored[1] : null };
}

// Which session "merge" means (#1364), among those waiting on a merge (waiting: [{ id, title, desk, pr }]): the one
// with the spoken number, else the spoken name, else the session just read aloud (asked: its id), else the open one
// (open: its id), else the only one. Returns { target } or { why }, said when none fits. A spoken number also finds a
// session that owns that open pull request without asking to merge it (owners: the same shape, #1493): one whose
// pull request has a conflict or failed checks ends its turn with a reply, not a merge ask.
export function mergeTarget({ n = null, name = '' } = {}, { waiting = [], owners = [], asked = null, open = null } = {}) {
  if (n) { const t = [...waiting, ...owners].find((s) => Number(s.pr) === Number(n)); return t ? { target: t } : { why: `No session is waiting to merge #${n}.` }; }
  if (!waiting.length) return { why: 'No session is waiting on a merge.' };
  if (name) {
    const hit = bestMatch(name, waiting.map((s) => ({ ...s, label: s.title })));
    return hit ? { target: waiting.find((s) => s.id === hit.id) } : { why: `No session waiting on a merge matches "${name}".` };
  }
  const t = waiting.find((s) => s.id === asked) || waiting.find((s) => s.id === open) || (waiting.length === 1 ? waiting[0] : null);
  return t ? { target: t } : { why: `${waiting.length} sessions wait on a merge: say merge and its number.` };
}
// What a session does first when "merge" is sent for a pull request that cannot merge yet (#1493): a conflict or failed
// checks are the session's to fix, so Talk sends it "merge" instead of refusing. '' for any other state.
export const mergeFirst = (how) => ({ conflict: 'it brings in master first', checks: 'it fixes its checks first' }[how] || '');

// ---------- reading aloud ----------
// Numbers that are labels, read the way people say them (#1157): issue and pull request numbers in pairs ("eleven
// forty-six", "nine forty-two", "eleven oh five", "eleven hundred"; five digits or more one by one), versions part by
// part ("version one, two forty-three"), and a commit's hash as "a commit". Amounts, counts, times, money and Qn stay.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const upTo99 = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''));
// The last two digits after a leading digit or pair: "forty-six", "oh five", or "hundred" for 00.
const tail = (d) => (d === '00' ? 'hundred' : d[0] === '0' ? `oh ${ONES[+d[1]]}` : upTo99(+d));
export function labelNumber(digits) {
  const d = String(digits);
  if (!/^\d+$/.test(d)) return d;
  if (d.length >= 5 || (d.length > 1 && d[0] === '0')) return [...d].map((x) => ONES[+x]).join(' ');
  if (d.length <= 2) return upTo99(+d);
  if (d.length === 3) return `${ONES[+d[0]]} ${tail(d.slice(1))}`;
  if (d.endsWith('000')) return `${ONES[+d[0]]} thousand`;
  return `${upTo99(+d.slice(0, 2))} ${tail(d.slice(2))}`;
}
const COMMIT_HASH = '(?=[0-9a-f]*\\d)[0-9a-f]{7,40}';
export function sayNumbers(text) {
  const hash = COMMIT_HASH;
  return String(text || '')
    .replace(new RegExp(`\\b(?:(?:the|a)\\s+)?commit\\s+\`?${hash}\`?(?![\\w-])`, 'gi'), 'a commit')
    .replace(new RegExp(`\`${hash}\``, 'g'), 'a commit')
    .replace(/\b(?:version\s+v?|v)(\d+(?:\.\d+)+)\b/gi, (m, v) => {
      const parts = v.split('.'); while (parts.length > 1 && /^0+$/.test(parts.at(-1))) parts.pop();
      return `version ${parts.map(labelNumber).join(', ')}`;
    })
    .replace(/\b(issues?|PRs?|pull requests?|builds?|sessions?)(\s+)#?(\d+)\b(?![.,:]\d)/gi, (m, w, sp, n) => `${w}${sp}${labelNumber(n)}`)
    .replace(/(?<![\w&#])#(\d+)\b/g, (m, n) => labelNumber(n));
}

// ---------- paths said the way a person would (#1729) ----------
// A path anywhere read aloud (a title, a status line, a reply) as a person says it: a file as its name
// ("C:\Work\acme\JOB.md" is "JOB.md", which saySymbols makes "JOB dot md"), a folder as "the acme folder", a drive
// alone as "the C drive". Windows paths, and Unix ones from the root, home or here (/a/b, ~/a, ./a) with two parts or
// more; a line number after it goes, and a path cut short with … ends at its last whole part. A relative path says its
// file name ("src/talk.mjs"); one with no file name ("src/lib/talk") stays, as do dates, 50/50 and read/write.
const PATH_PART = String.raw`[^\s\\/:*?"<>|]+`;
const PATH = new RegExp(String.raw`(?<![\w/\\.])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|/(?=${PATH_PART}[\\/]))(?:${PATH_PART}[\\/]?)*(?::\d+)*`
  + String.raw`|(?<![\w/\\.@-])[\w.@-]+(?:[\\/][\w.@-]+)+\.[A-Za-z][A-Za-z0-9]{0,5}(?![\w/\\])(?::\d+)*`, 'g');
const CLIP = /(?:…|\.{3})$/;
export function sayPaths(text) {
  return String(text || '').replace(PATH, (m, at, all) => {
    // "the ~/.claude folder" and "the folder C:\acme" already say it is a folder.
    const named = /\bthe\s+$/i.test(all.slice(0, at)) && /^\S*\s+(?:folder|directory)\b/i.test(all.slice(at + m.length - 1)) || /\b(?:folder|directory)\s+$/i.test(all.slice(0, at));
    let p = m.replace(/(?::\d+)+$/, ''), tail = '';
    const clipped = CLIP.test(p);
    if (clipped) p = p.replace(CLIP, '');
    else { tail = p.match(/[.,;!?)\]'"]*$/)[0]; p = p.slice(0, p.length - tail.length); }
    const parts = p.split(/[\\/]/);
    if (clipped && parts.length > 1) parts.pop(); // the part cut short
    const drive = /^[A-Za-z]:$/.test(parts[0]) ? parts[0][0].toUpperCase() : '';
    const last = parts.filter((x) => x && !/^(?:[A-Za-z]:|~|\.{1,2})$/.test(x)).at(-1);
    if (!last) return drive ? `the ${drive} drive${tail}` : m;
    return `${named || (!clipped && /\w\.[A-Za-z][A-Za-z0-9]{0,5}$/.test(last) && !/[\\/]$/.test(p)) ? last : `the ${last} folder`}${tail}`;
  });
}

// ---------- punctuation said the way a person would (#1421) ----------
// For everything read aloud: "50/50" as "50 50", "read/write" as "read or write", "and/or" as "and or" (a date or a
// path with more slashes stays), & as "and", -> and → as "to", a spaced dash or an em dash as a comma's light pause,
// and a dot in front of a word (".wiki", ".md") as "dot", so the voice does not stop there as at a sentence's end.
export function saySymbols(text) {
  return sayPaths(text)
    .replace(/\band\/or\b/gi, 'and or')
    .replace(/(?<![\w/.])(\d+)\/(\d+)(?![\w/.])/g, '$1 $2')
    .replace(/(?<![\w/.:])([A-Za-z]{2,})\/([A-Za-z]{2,})(?![\w/.])/g, '$1 or $2')
    .replace(/\s*(?:->|→)\s*/g, ' to ')
    .replace(/\s+&\s+|(?<=\w)&(?=\w)/g, ' and ')
    .replace(/,?\s+(?:--?|–|—)\s+|(?<=\w)—(?=\w)/g, ', ')
    .replace(/(^|[\s(])\.(?=[A-Za-z])/g, '$1dot ')
    .replace(FILE_DOT, ' dot ');
}
// A file name's dot before a known file type (#1481): "natural-shot.png" as "natural-shot dot png", where the voice
// would run the name and its type together. Only these types, so "e.g." and "Mr.Smith" stay.
const FILE_TYPES = ['wav', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf', 'md', 'json', 'yaml', 'yml', 'csv', 'xlsx', 'docx', 'pptx', 'mjs', 'js', 'ts', 'tsx', 'jsx', 'html', 'css', 'txt', 'log', 'exe', 'zip', 'mp3', 'mp4', 'm4a', 'ps1', 'sh', 'py', 'xml', 'toml'];
const FILE_DOT = new RegExp(`(?<=[\\w)\\]-])\\.(?=(?:${FILE_TYPES.join('|')})(?![\\w-]|\\.\\w))`, 'gi');
// A session's title as it is said, before the rules above: a colon is read through, not paused at (one between digits,
// a time, stays), issue numbers in brackets go ("(#1234)", "(#12, #34)", #1622), and other brackets go too, except
// that (…) is read as an aside set off by commas, its list with "and" before the last item, as a person reads it:
// "Triage employee (read, monitor)" is "Triage employee, read and monitor" (#1657). lead: the title starts a line, so an
// aside at its end keeps its closing comma ("…, read and monitor, has a question"). The title itself is not changed.
const andList = (s) => { const a = s.split(/\s*,\s*/).filter(Boolean); return a.length < 2 ? s : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`; };
export const sayTitle = (t, { lead = false } = {}) => {
  const s = sayPaths(t).replace(/\s*\(#\d+(?:[,\s]+#?\d+)*\)/g, '').replace(/\(([^()]*)\)/g, (m, x) => (x.trim() ? `, ${andList(x.trim())}, ` : ' '))
    .replace(/(?<!\d):|:(?!\d)/g, ' ').replace(/[()[\]{}]/g, '').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/,(?:\s*,)+/g, ',').replace(/,\s*([.!?])/g, '$1').trim().replace(/^,\s*/, '');
  return lead ? s : s.replace(/,$/, '');
};
// The "say it as" list (🎙▾ > Say it as…): [written, spoken] pairs, matched as whole words, exactly as written, after the
// rules; the longest written form first, so "vs." wins over "vs". Kept per computer (talk:sayAs); these until edited.
export const SAY_AS = [['PR', 'pull request'], ['PRs', 'pull requests'], ['e.g.', 'for example'], ['i.e.', 'that is'], ['vs.', 'versus'], ['vs', 'versus'], ['w/', 'with']];
export function sayAs(text, list = SAY_AS) {
  const pairs = (list || []).filter(([w, s]) => String(w || '').trim() && s != null).map(([w, s]) => [String(w).trim(), String(s).trim()]).sort((a, b) => b[0].length - a[0].length);
  if (!pairs.length) return String(text || '');
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), to = new Map(pairs);
  const re = new RegExp(pairs.map(([w]) => `(?<!\\w)${esc(w)}(?!\\w)`).join('|'), 'g');
  // A dotted form at the very end ("... Smith et al.") keeps its dot as the sentence's end.
  return String(text || '').replace(re, (m, i, s) => { const t = to.get(m) ?? m; return m.endsWith('.') && !t.endsWith('.') && !s.slice(i + m.length).trim() ? `${t}.` : t; });
}
// The list as typed in its box, one "written = spoken" a line, and back.
export const sayAsText = (list) => (list || []).map(([w, s]) => `${w} = ${s}`).join('\n');
export const parseSayAs = (text) => String(text || '').split(/\r?\n/).map((l) => l.match(/^\s*(.+?)\s*=\s*(.*?)\s*$/)).filter((m) => m && m[1]).map((m) => [m[1], m[2]]);
// File types and abbreviations said the way people say them (#1481), checked against Kokoro's phonemes: only what it
// says wrong (".wav" as "whav", CLI as "kly"), and letters in capitals, which both voices spell. Built in, so every
// computer has them whether or not its list was edited, and left out for a word that list has, so its entry wins.
// A file type after "dot" (saySymbols makes "name.wav" and ".wav" "dot wav"); an abbreviation as a whole word as written.
export const SAY_FILES = [['wav', 'wave'], ['png', 'ping'], ['jpg', 'jay peg'], ['json', 'jason'], ['yaml', 'yammel'], ['yml', 'yammel'], ['webp', 'web P'], ['txt', 'text'], ['docx', 'doc X'], ['md', 'MD'], ['svg', 'SVG'], ['pdf', 'PDF'], ['csv', 'CSV'], ['xlsx', 'XLSX'], ['pptx', 'PPTX'], ['mjs', 'MJS'], ['js', 'JS'], ['ts', 'TS'], ['html', 'HTML'], ['css', 'CSS'], ['exe', 'EXE'], ['mp3', 'MP3'], ['mp4', 'MP4'], ['ps1', 'PS1'], ['sh', 'SH'], ['py', 'PY']];
// Common English abbreviations (#1556), from Wikipedia's List of Latin abbreviations and the usual units, dates,
// titles and short forms: what a voice would spell, read as a word or stop at (a dot it takes for a sentence's end).
// Left out when they are also real words or mean two things: in, am, us, it, IT, US, min, max, no., est., St., Inc.
export const SAY_WORDS = [['WAV', 'wave'], ['PNG', 'ping'], ['JPG', 'jay peg'], ['JPEG', 'jay peg'], ['JSON', 'jason'], ['CLI', 'C-L-I'], ['ETA', 'E-T-A'], ['URL', 'U-R-L'], ['URLs', 'U-R-Ls'], ['CI', 'C-I'], ['QA', 'Q-A'], ['UX', 'U-X'], ['UI', 'U-I'], ['AI', 'A-I'], ['ID', 'I-D'], ['IDs', 'I-Ds'], ['OS', 'O-S'], ['DB', 'D-B'], ['VM', 'V-M'], ['VMs', 'V-Ms'], ['APIs', 'A-P-Is'], ['CPUs', 'C-P-Us'], ['GPUs', 'G-P-Us'], ['SSDs', 'S-S-Ds'], ['LLMs', 'L-L-Ms'], ['PDFs', 'P-D-Fs'], ['CSVs', 'C-S-Vs'], ['FAQs', 'F-A-Qs'], ['GUI', 'gooey'], ['SaaS', 'sass'], ['OAuth', 'oh auth'], ['npm', 'N-P-M'], ['macOS', 'mac O-S'], ['iOS', 'eye O-S'], ['sudo', 'sue doo'], ['localhost', 'local host'], ['stdout', 'standard out'], ['stderr', 'standard error'], ['stdin', 'standard in'],
  ['GB', 'gigs'], ['Gb', 'gigs'], ['MB', 'megs'], ['Mb', 'megs'], ['KB', 'kilobytes'], ['TB', 'terabytes'],
  ['e.g.', 'for example'], ['E.g.', 'For example'], ['e.g', 'for example'], ['i.e.', 'that is'], ['I.e.', 'That is'], ['i.e', 'that is'], ['vs.', 'versus'], ['vs', 'versus'], ['etc', 'et cetera'], ['et al', 'and others'], ['cf.', 'compare'], ['viz.', 'namely'], ['ca.', 'circa'], ['N.B.', 'note'], ['P.S.', 'P-S'], ['a.m.', 'A-M'], ['p.m.', 'P-M'], ['A.M.', 'A-M'], ['P.M.', 'P-M'], ['ibid.', 'ibid'], ['q.v.', 'which see'], ['QED', 'Q-E-D'], ['a.k.a.', 'also known as'], ['aka', 'also known as'], ['AKA', 'also known as'], ['PhD', 'P-H-D'], ['Ph.D.', 'P-H-D'],
  ['Mr.', 'Mister'], ['Mrs.', 'Missus'], ['Ms.', 'Miz'], ['Dr.', 'Doctor'], ['Prof.', 'Professor'], ['Jr.', 'Junior'], ['Sr.', 'Senior'],
  ['approx.', 'approximately'], ['approx', 'approximately'], ['appt.', 'appointment'], ['appt', 'appointment'], ['dept.', 'department'], ['dept', 'department'], ['govt.', 'government'], ['govt', 'government'], ['misc.', 'miscellaneous'], ['misc', 'miscellaneous'], ['avg.', 'average'], ['avg', 'average'], ['esp.', 'especially'], ['incl.', 'including'], ['incl', 'including'], ['excl.', 'excluding'], ['excl', 'excluding'], ['ext.', 'extension'], ['fig.', 'figure'], ['Fig.', 'Figure'], ['vol.', 'volume'], ['pp.', 'pages'], ['qty', 'quantity'], ['pct', 'percent'], ['msg', 'message'], ['msgs', 'messages'], ['pls', 'please'], ['plz', 'please'], ['thx', 'thanks'],
  ['w/o', 'without'], ['b/c', 'because'], ['c/o', 'care of'], ['N/A', 'N-A'], ['n/a', 'N-A'], ['btw', 'by the way'], ['BTW', 'by the way'], ['fyi', 'F-Y-I'], ['imo', 'in my opinion'], ['IMO', 'in my opinion'], ['imho', 'in my humble opinion'], ['IMHO', 'in my humble opinion'], ['afaik', 'as far as I know'], ['AFAIK', 'as far as I know'], ['iirc', 'if I remember correctly'], ['IIRC', 'if I remember correctly'], ['tbd', 'T-B-D'], ['tba', 'T-B-A'], ['asap', 'as soon as possible'], ['ASAP', 'as soon as possible'], ['diy', 'D-I-Y'], ['faq', 'F-A-Q'], ['rsvp', 'R-S-V-P'], ['TL;DR', 'T-L-D-R'], ['tl;dr', 'T-L-D-R'], ['TLDR', 'T-L-D-R'], ['tldr', 'T-L-D-R']];
// Units, said only after a number ("12 GB", "12GB"), so "in", "min" and "pt" as words stay: [written forms, one, more].
export const SAY_UNITS = [[['GB', 'Gb', 'gb', 'GiB'], 'gig', 'gigs'], [['MB', 'Mb', 'mb', 'MiB'], 'meg', 'megs'], [['KB', 'kB', 'Kb', 'kb', 'KiB'], 'kilobyte', 'kilobytes'], [['TB', 'Tb', 'tb', 'TiB'], 'terabyte', 'terabytes'], [['PB'], 'petabyte', 'petabytes'],
  [['MB/s'], 'meg a second', 'megs a second'], [['GB/s'], 'gig a second', 'gigs a second'], [['kbps', 'Kbps'], 'kilobit a second', 'kilobits a second'], [['Mbps', 'Mb/s'], 'megabit a second', 'megabits a second'], [['Gbps', 'Gb/s'], 'gigabit a second', 'gigabits a second'],
  [['Hz'], 'hertz', 'hertz'], [['kHz'], 'kilohertz', 'kilohertz'], [['MHz'], 'megahertz', 'megahertz'], [['GHz'], 'gigahertz', 'gigahertz'], [['fps'], 'frame a second', 'frames a second'], [['px'], 'pixel', 'pixels'], [['pt', 'pts'], 'point', 'points'], [['rpm', 'RPM'], 'R-P-M', 'R-P-M'], [['kW'], 'kilowatt', 'kilowatts'], [['kWh'], 'kilowatt hour', 'kilowatt hours'], [['mAh'], 'milliamp hour', 'milliamp hours'],
  [['ms'], 'millisecond', 'milliseconds'], [['sec', 'secs'], 'second', 'seconds'], [['min', 'mins'], 'minute', 'minutes'], [['h', 'hr', 'hrs'], 'hour', 'hours'], [['wk', 'wks'], 'week', 'weeks'], [['mo', 'mos'], 'month', 'months'], [['yr', 'yrs'], 'year', 'years'],
  [['am', 'AM', 'a.m.'], 'A-M', 'A-M'], [['pm', 'PM', 'p.m.'], 'P-M', 'P-M'],
  [['mm'], 'millimeter', 'millimeters'], [['cm'], 'centimeter', 'centimeters'], [['km'], 'kilometer', 'kilometers'], [['ft'], 'foot', 'feet'], [['yd', 'yds'], 'yard', 'yards'], [['mi'], 'mile', 'miles'], [['sq ft'], 'square foot', 'square feet'], [['mph'], 'mile an hour', 'miles an hour'], [['km/h', 'kph'], 'kilometer an hour', 'kilometers an hour'],
  [['mg'], 'milligram', 'milligrams'], [['kg'], 'kilogram', 'kilograms'], [['lb', 'lbs'], 'pound', 'pounds'], [['oz'], 'ounce', 'ounces'], [['ml', 'mL'], 'milliliter', 'milliliters'], [['°F'], 'degree Fahrenheit', 'degrees Fahrenheit'], [['°C'], 'degree Celsius', 'degrees Celsius'], [['°'], 'degree', 'degrees']];
// Months next to a day or year ("Jan 5", "5 Jan", "Jan. 2026"), and weekdays before a date ("Tue, Dec 9"), since
// "Jan", "Sat" and "Sun" are also names and words.
export const SAY_MONTHS = [['Jan', 'January'], ['Feb', 'February'], ['Mar', 'March'], ['Apr', 'April'], ['Jun', 'June'], ['Jul', 'July'], ['Aug', 'August'], ['Sep', 'September'], ['Sept', 'September'], ['Oct', 'October'], ['Nov', 'November'], ['Dec', 'December']];
export const SAY_DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Tues', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Thur', 'Thursday'], ['Thurs', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const sayKey = (w) => String(w || '').trim().toLowerCase().replace(/^(?:dot\s+|\.)/, '');
export function builtInSayAs(list = SAY_AS) {
  const mine = new Set((list || []).map(([w]) => sayKey(w))), same = mineAsWritten(list);
  const files = SAY_FILES.flatMap(([w, s]) => [[`dot ${w}`, `dot ${s}`], [`dot ${w.toUpperCase()}`, `dot ${s}`]]);
  return [...files.filter(([w]) => !mine.has(sayKey(w))), ...SAY_WORDS.filter(([w]) => !same.has(w))];
}
// The list's words as written, for the built-in words, units and dates: "e.g." there leaves the built-in "E.g." in.
const mineAsWritten = (list) => new Set((list || []).map(([w]) => String(w || '').trim()));
// Units after a number and dates, said before the say-as list; a written form that list has is left to it.
const escRe = (w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const alt = (ws) => [...ws].sort((a, b) => b.length - a.length).map(escRe).join('|');
export function sayUnits(text, list = SAY_AS) {
  const mine = mineAsWritten(list);
  const unit = new Map(SAY_UNITS.flatMap(([ws, one, more]) => ws.filter((w) => !mine.has(w)).map((w) => [w, [one, more]])));
  const month = new Map(SAY_MONTHS.filter(([w]) => !mine.has(w)));
  const day = new Map(SAY_DAYS.filter(([w]) => !mine.has(w)));
  const MONTH_NAMES = [...new Set(SAY_MONTHS.map(([, s]) => s)), 'May'].join('|');
  let s = String(text || '');
  if (unit.size) s = s.replace(new RegExp(`(?<![\\w.])(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d+)?\\s?(${alt(unit.keys())})(?!\\w)`, 'g'),
    (m, n, dec, u) => `${n}${dec || ''} ${unit.get(u)[n === '1' && !dec ? 0 : 1]}`);
  if (month.size) s = s.replace(new RegExp(`(?<!\\w)(${alt(month.keys())})(?:\\.(?=\\s+\\d))?(?=,?\\s+\\d)|(?<=\\d\\s+)(${alt(month.keys())})(?!\\w)`, 'g'), (m, a, b) => month.get(a || b));
  if (day.size) s = s.replace(new RegExp(`(?<!\\w)(${alt(day.keys())})\\.?(?=,?\\s+(?:\\d|(?:${MONTH_NAMES})\\b))`, 'g'), (m, d) => day.get(d));
  return s;
}
// One piece of text as the voice gets it: label numbers, then punctuation, units and dates, then the say-as list and
// the built-ins.
export const sayAloud = (text, list = SAY_AS) => sayAs(sayUnits(saySymbols(sayNumbers(text)), list), [...(list || []), ...builtInSayAs(list)]);

// A reply as it reads aloud, from its plain text: code blocks, tables and links shortened, paths as their file name,
// markdown symbols gone. head: the first paragraph and every numbered question line; rest: everything else.
export function speakable(md) {
  const text = String(md || '').replace(/\r/g, '');
  const blocks = [];
  let cur = [], inCode = false, table = 0;
  const flush = () => { if (table) { blocks.push(`A table with ${Math.max(0, table - 2)} row${table - 2 === 1 ? '' : 's'}.`); table = 0; } if (cur.length) { blocks.push(cur.join(' ')); cur = []; } };
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { if (!inCode) { flush(); blocks.push('Code block skipped.'); } inCode = !inCode; continue; }
    if (inCode) continue;
    if (/^\s*\|.*\|\s*$/.test(line)) { if (cur.length) { blocks.push(cur.join(' ')); cur = []; } table++; continue; }
    if (table) flush();
    if (!line.trim()) { flush(); continue; }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line) || /^\s*#{1,6}\s/.test(line) || /^\s*\**Q\d+\b/.test(line)) { flush(); cur.push(line); flush(); continue; }
    cur.push(line);
  }
  flush();
  // Numbers and paths stay as written, for the band (#1729): sayAloud says them as each piece plays. A hash in
  // backticks says it is a commit before the backticks go, so the voice still says "a commit" for it.
  const clean = (s) => s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(new RegExp(`(\\bcommit\\s+)?\`(${COMMIT_HASH})\``, 'gi'), (m, c, h) => `${c || 'commit '}${h}`)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/, '').replace(/^\s*>\s?/, '').replace(/^\s*(?:[-*+])\s+/, '')
    .replace(/\*\*|__|~~|(?<!\w)[*_](?!\s)|(?<!\s)[*_](?!\w)/g, '')
    .replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = blocks.map(clean).filter(Boolean);
  const isQ = (s) => /^Q\d+\b/.test(s);
  const firstIdx = parts.findIndex((p) => !isQ(p));
  const head = parts.filter((p, i) => i === firstIdx || isQ(p));
  const rest = parts.filter((p, i) => !(i === firstIdx || isQ(p)));
  return { head, rest };
}

// A pause in Read aloud's parts (#1466): silence, ms long, that the speak queue (talk.mjs) waits out with a timer for
// either voice. A string, so parts stay strings; plainText() is the parts' words without them, for logs and "repeat".
const PAUSE = '⁠pause ';
export const pause = (ms) => `${PAUSE}${ms}`;
export const pauseMs = (p) => (typeof p === 'string' && p.startsWith(PAUSE) ? +p.slice(PAUSE.length) || 0 : 0);
// A pause between words with no end mark before it reads as a colon here ("Acme desk: Relay fix has a question: Q12 …").
export const plainText = (parts) => parts.reduce((s, p, i) => (!pauseMs(p) ? (s ? `${s} ${p}` : String(p))
  : s && i < parts.length - 1 && !/[.!?:;,]$/.test(s) ? `${s}:` : s), '');
// The pauses a status line is said with (#1466, #1657): after the desk's name, and before what a line carries (a
// question's words, a done line's outcome, a merge's pull request), each said as a piece of its own. Each voice reads a
// comma, colon or dash its own way (Heart and Puck differ), and a pause sounds the same in every voice.
export const DESK_PAUSE_MS = 150, DETAIL_PAUSE_MS = 150;

// Read aloud's pieces for a voice that makes one piece at a time (#1147): each part split into sentences, so the first
// sound comes quickly and the next is made while one plays. A long sentence is cut at a comma before `max` letters, and
// pieces stay under `first` until that many letters are queued, since nothing plays until the first is made; but only
// at a comma: a sentence is never cut at a space to start sooner, which split "<title> | is done." (#1216), and only
// one over `max` is cut at a space. A short piece rides with the next sentence, in the same part or the next (a title
// read first), so it never plays alone and leaves a gap while the next is made.
// Whether the space at i sits inside a number said in words ("eleven fifty-four"), which is never cut.
const NUM_WORD = new RegExp(`^(?:${[...ONES, ...TENS.filter(Boolean), 'hundred', 'thousand', 'oh'].join('|')})(?:-\\w+)?[,.]?$`, 'i');
const numberWords = (s, i) => NUM_WORD.test(s.slice(s.lastIndexOf(' ', i - 1) + 1, i)) && NUM_WORD.test(s.slice(i + 1).split(' ')[0]);
// A pause (pause(ms), #1466) is passed through as a piece of its own: nothing rides across it.
// say (#1729): the parts are as written and each piece is said with say when it plays, so the band shows the written
// words; a dot the voice does not stop at ("e.g." said "for example") does not end a sentence here either.
const splitSentences = (p, say) => String(p || '').split(/(?<=[.!?]["')\]]*)\s+/).reduce((a, s) => {
  if (a.length && say && !/[.!?]["')\]]*\s+zq$/.test(say(`${a.at(-1)} zq`))) a[a.length - 1] += ` ${s}`; else a.push(s);
  return a;
}, []);
export function sentences(parts, max = 240, first = 50, say = null) {
  const out = [];
  const lim = () => (out.join('').length < first ? first : max);
  let cur = '';
  for (const p of parts) {
    if (pauseMs(p)) { if (cur) out.push(cur); cur = ''; out.push(p); continue; }
    for (let s of splitSentences(p, say)) {
      s = s.trim(); if (!s) continue;
      if (cur && cur.length + 1 + s.length <= max) s = `${cur} ${s}`; else if (cur) out.push(cur);
      cur = '';
      while (s.length > lim()) {
        const n = lim();
        let i = s.lastIndexOf(', ', n - 1);
        if (i < n / 2) {
          if (s.length <= max) break;
          i = s.lastIndexOf(' ', max); while (i > 0 && numberWords(s, i)) i = s.lastIndexOf(' ', i - 1);
          if (i < 1) i = max;
        }
        out.push(s.slice(0, i + 1).trim()); s = s.slice(i + 1).trim();
      }
      if (s.length >= 25) out.push(s); else cur = s;
    }
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

// ---------- how much a spoken message is read back before it goes (#1190) ----------
// From quickest to most careful. Read it all is the default (what talk mode always did); Send at once is the old
// "Send what I say at once" switch (talk:sendNow). Merge, stop, archive, new session and a message that starts a new
// session keep their spoken yes whatever is picked here.
export const READBACKS = [
  ['now', 'Send at once'],
  ['pause', 'Send after a pause'],
  ['ask', "Ask, don't read"],
  ['start', 'Read the start'],
  ['all', 'Read it all'],
];
export const readbackOf = (v) => (READBACKS.some(([k]) => k === v) ? v : 'all');
export const PAUSE_MS = 3000;
export const START_WORDS = 8;
// The first n words of a message, with … when there were more.
export function firstWords(text, n = START_WORDS) {
  const w = String(text || '').trim().replace(/[.!?]+$/, '').split(/\s+/).filter(Boolean);
  return w.length > n ? `${w.slice(0, n).join(' ').replace(/[,;:]+$/, '')}…` : w.join(' ');
}
// What to do with a spoken message for the session called title: { send } sends it at once, { pause } sends it after
// PAUSE_MS unless cancelled, otherwise it waits on send or cancel. say is spoken, about shown in the talk line.
export function readback(mode, title, msg) {
  const t = sayTitle(title);
  const said = String(msg || '').replace(/[.!?]+$/, '');
  switch (readbackOf(mode)) {
    case 'now': return { send: true, say: `Sent to ${t}.`, about: `Sent to ${title}.` };
    case 'pause': return { pause: true, say: `Sending to ${t}.`, about: `Sending to ${title} in ${PAUSE_MS / 1000} s: "${msg}". Say cancel to stop it, or send.` };
    case 'ask': return { say: `Send to ${t}?`, about: `Send to ${title}: "${msg}"? Say send or cancel.` };
    case 'start': return { say: `Send to ${t}: ${firstWords(said)}?`, about: `Send to ${title}: "${msg}"? Say send or cancel.` };
    default: return { say: `Send to ${t}: ${said}?`, about: `Send to ${title}: "${msg}"? Say send or cancel.` };
  }
}

// Said and shown when a read-back is cut short (send, cancel, the key or a click before it finished): who cuts it
// short is who wants a shorter one. Clicked, it opens the talk menu.
export const READBACK_TIP = 'Tip: choose a shorter read-back in the talk menu, Listening options, under When I speak a message.';
// The first time Listen is turned on, the setting is named.
export const READBACK_NOTE = 'What you say is read back before it is sent. How much: the talk menu, Listening options, under When I speak a message.';
// The replies "catch me up" reads: from the first not read aloud (readTo, how many were read) through the latest. With
// none read in this session yet, the last few.
export function unreadReplies(replies, readTo, few = 3) {
  const n = replies.length, from = Number.isInteger(readTo) ? Math.min(Math.max(readTo, 0), n) : Math.max(0, n - few);
  return replies.slice(from);
}

// ---------- Read aloud's levels (#1148, named for what you hear since #1337) ----------
// What is spoken when a session finishes or needs you, from any unmuted session (#1337; it was only the open session
// and the sessions under it). Off: nothing at all, talk mode's answers included (#1177; Docket's chimes follow ☰ > Sound
// on their own). When something needs me: "{session title} has a question", a merge, a sign-in or a wait. Also when things
// finish: that, "{session title} is done", and for a session that started others the first sentence of its reply; their own
// "done" lines and reports wait for it while it is open (#1346). Read replies too: that, and the reply of the session we're talking about (#1645;
// before, the open session's), or with none the open session's. Each level's note says what it speaks, in 🎙▾.
export const READ_LEVELS = [
  ['off', 'Off', 'Nothing is spoken.'],
  ['needs', 'When something needs me', 'Questions, merges, sign-ins and waits, from any session.'],
  ['done', 'Also when things finish', 'Adds “{session title} is done: {outcome}”, with the outcome its turn ended on, and what a session that started others found. Its sessions stay quiet while it is open: it reports for them.'],
  ['replies', 'Read replies too', 'Adds the reply of the session you’re talking about (the one read aloud or answered last; with none, the open session) when its turn ends. Say “more” for the rest.'],
];
// The levels stored before #1337, as the closest new one: Who and why said "done" lines too; Open session and With its
// sessions read the open session's reply (and reports, now on from Also when things finish). Chimes was Off (#1177).
export const OLD_LEVELS = { chimes: 'off', who: 'done', open: 'replies', family: 'replies' };
export const readLevelOf = (v) => (READ_LEVELS.some(([k]) => k === v) ? v : OLD_LEVELS[v] || 'off');
// How much each kind of line says (#1645, 🎙▾ > Read aloud > Detail): "title only" (false) or "with detail" (true).
// A question with detail is read word for word with its options; a done line says the outcome its turn ended on
// (#1530); a merge ask the pull request's title after its number (the number is always said: "merge 12" needs it); a
// sign-in the site. The defaults are what was said before #1645. Kept per computer (talk:detail).
export const DETAILS = [
  ['question', 'Questions', 'The question word for word, with its options'],
  ['done', 'Done lines', 'The outcome its turn ended on'],
  ['merge', 'Merge asks', "The pull request's title"],
  ['signin', 'Sign-ins', 'The site to sign in to'],
];
export const DETAIL_DEFAULT = { question: false, done: true, merge: false, signin: true };
export const detailOf = (v) => ({ ...DETAIL_DEFAULT, ...Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k, x]) => k in DETAIL_DEFAULT && typeof x === 'boolean')) });
// The reasons a line says that you are needed; the rest ("done") are news.
export const NEEDS_YOU = ['signin', 'question', 'merge', 'waiting'];
// A line about a session on a desk that lives on another computer (a remote desk, #1351) is said only by a page showing
// that desk: that computer speaks for its own desks, and this one must not read them out unasked. desk: the session's
// desk id; shown: the desk this page shows; remote(id): whether a desk is a remote desk here.
export const elsewhere = (desk, { shown, remote }) => !!desk && desk !== shown && !!remote(desk);
export const levelAtLeast = (level, k) => READ_LEVELS.findIndex(([x]) => x === readLevelOf(level)) >= READ_LEVELS.findIndex(([x]) => x === k);
// The open session itself, or a session under it (its children and theirs). parentOf(id) gives a parent id or null.
export function inFamily(id, openId, parentOf) {
  if (!id || !openId) return false;
  const seen = new Set();
  for (let x = id; x && !seen.has(x); x = parentOf(x)) { if (x === openId) return true; seen.add(x); }
  return false;
}
// Why a session needs you, from the page's reason (needLabel), as the five kinds a line can say (signin: #1253).
export const whyOf = (label) => (label === 'signin' ? 'signin' : label === 'question' ? 'question' : label === 'merge' ? 'merge' : label === 'card' || label === 'problem' ? 'waiting' : 'done');
// The open session's line when its turn ends (#1181), or '' for none: only when it needs you (needsYou) or the turn
// declared a label that leaves something for you (mark_turn question, merge, reply). A turn marked done, a quiet one
// (report_quiet) or one that declared nothing and does not need you gets no line; its reply may still be read.
// label: the row's need label, 'merge' only when the turn asked to merge (the page's needOf).
export const turnWhy = ({ label, needs = false, said = '', quiet = false }) =>
  quiet || said === 'done' || !(needs || ['question', 'merge', 'reply'].includes(said)) ? '' : whyOf(label);
// A mark_turn needs that says only that nothing is needed ("nothing", "None.", "Nothing left for you", "n/a"), and no
// more: "None yet: pick one" still asks (#1519).
const NO_NEED = /^(?:nothing|none|no(?:thing)? (?:needed|left)|n\/a|-)(?:\s+(?:needed|left|now|yet|for now|for you|from you|from the user))*[\s.!]*$/i;
export const needsNothing = (t) => !!t && NO_NEED.test(String(t).trim());
const ONE = { signin: 'needs you to sign in', done: 'is done', later: 'is not done yet', question: 'has a question', waiting: 'is waiting on you', merge: 'wants to merge' };
const MANY = { signin: 'need you to sign in', done: 'are done', later: 'are not done yet', question: 'have a question', waiting: 'are waiting on you', merge: 'want to merge' };
const COUNT = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
// A turn you started (asked, #1672) that ended while Docket still waits for something for it (a wait_until) or sessions
// it started still work is not done (#1726): its line says "<title> is not done yet" (why 'later'), then what it waits
// for, never "is done". waits: the waits' what ("pull request #1725 checks to finish"); kids: its sessions still working
// or waiting on you. A summary you pressed is ready whatever else goes on.
export const notDoneYet = ({ why, asked = '', kidsWorking = 0 }) => !!asked && asked !== 'summary' && why === 'done' && kidsWorking > 0;
export const laterLine = ({ waits = [], kids = 0 } = {}) => outcomeLine(waits.length ? `Docket is waiting for ${waits[0]}`
  : kids === 1 ? 'A session it started is still working' : kids > 1 ? `${kids} sessions it started are still working` : '');
export const whoLine = ({ title, why, pr, site }) => `${String(title || 'A session').replace(/[.!?]+$/, '')} ${ONE[why] || ONE.done}${why === 'merge' && pr ? ` #${pr}` : ''}${why === 'signin' && site ? ` to ${site}` : ''}`;
// A session's line said again word for word, with nothing new in it (#1622): a permission prompt that asks again, or a
// spell that ends and starts again with nothing new. What makes a line, for comparing: why, title, and what it carries
// (a parent's news, a done outcome, a report, a site, a pull request). A daily scheduled run says its line each day.
export const SAY_AGAIN_MS = 12 * 3600e3;
export const lineKey = (it) => JSON.stringify([it.why || '', it.title || '', it.news || it.outcome || it.report || '', it.site || '', it.pr || '']);
// One session's line as the detail switches say it (#1645): whoLine, the site only with sign-in detail, then a done
// line's outcome or a merge ask's pull request title (tail, said after a pause, #1657). A question's words are a line of
// their own (spokenLines).
const oneLine = (it, d) => ({ head: whoLine({ ...it, site: d.signin ? it.site : '' }),
  tail: it.why === 'later' ? it.later || '' : it.why === 'done' && d.done && it.outcome ? it.outcome : it.why === 'merge' && d.merge && it.prTitle ? sayTitle(it.prTitle) : '' });
// What a line carries, after a pause and with an end mark: [pause, "Fixed the reconnect."] (#1657).
const detailParts = (t) => [pause(DETAIL_PAUSE_MS), /[.!?]$/.test(t) ? t : `${t}.`];
// A title said before a pause or an end mark, without its own end mark or an aside's closing comma.
const bareTitle = (t) => String(t || 'A session').replace(/[.!?,]+$/, '');
const firstSentence = (t) => { const s = speakable(t).head[0] || ''; const m = s.match(/^.*?[.!?](?=\s|$)/); return (m ? m[0] : s).trim(); };
// The parent speaks for its children (#1346). Why a line is not said, or '' to say it: a child's "done" line while its
// parent is open (not archived or closed), since the parent will report ('parent'); a "done" line for a turn woken by
// its children's reports that was not marked done ('status': "checker 3 of 8 back"); a merge ask for a pull request
// this session was already heard asking to merge ('merge once'); a "done" line for a turn that ended while sessions it
// started still work or wait on you, the row's "waiting on N" ('kids': it handed the work on, it is not finished). A
// question, a wait or a sign-in always goes. mergesSaid: the numbers this session's merge asks were spoken for.
// kidsWorking: how many sessions it started are still working or waiting on you. A "waiting" line is held back the
// same way when the turn's mark_turn needs said nothing (needsText, needsNothing) and it is not an error (label
// 'problem'): its row's "card" is Docket's own (Keep these sessions in a plan?), not the turn asking you (#1519).
// A line the same as the last one said for this session ('said before', lineKey) waits until you act on the session or
// SAY_AGAIN_MS goes by: key is this line's, lastSaid { key, at } the last one said (#1622). A turn the person started
// (asked: a Summary, a Deep summary or a message they sent, #1672) is never held back: they are waiting for it.
export function holdBack({ why, said = '', reportTurn = false, parentOpen = false, pr = null, mergesSaid = [], kidsWorking = 0, needsText = '', label = '', key = '', lastSaid = null, now = Date.now(), asked = '' }) {
  if (asked) return '';
  if (key && lastSaid?.key === key && now - (lastSaid.at || 0) < SAY_AGAIN_MS) return 'said before';
  if (!NEEDS_YOU.includes(why) && parentOpen) return 'parent';
  if (why === 'done' && kidsWorking > 0) return 'kids';
  if (why === 'waiting' && label !== 'problem' && kidsWorking > 0 && needsNothing(needsText)) return 'kids';
  if (why === 'done' && reportTurn && said !== 'done') return 'status';
  if (why === 'merge' && pr && mergesSaid.includes(pr)) return 'merge once';
  return '';
}
// What a session that has had children found (#1346): the first sentence of its reply, for a turn marked done, else
// ''. Its line then says it: "PR 115789 review is done: 1 Consider, 2 Nits, no blockers." A done turn's outcome (#1530)
// comes before that first sentence. A turn ending on a question says the question (#1627), never the reply, whose last
// text block may be a note about a child ("<child> is now building the page"): question is its first open question
// ({ q, text }, the page's asks), and with none the line says only "has a question".
export const newsOf = ({ why, said = '', hadKids = false, reply = '', outcome = '', question = null }) => (!hadKids ? ''
  : why === 'question' ? askLine(question) : said === 'done' ? outcome || firstSentence(reply) : '');
// An open question as a line says it (#1627): "Q1 does 8 channels mean the radio or the video?", its first sentence
// that asks (else its first), cleaned for speech as replies are; '' for no words.
export const askLine = (x) => {
  const q = Number(x?.q) > 0 ? Number(x.q) : 0;
  const words = String(x?.text || '').replace(/\s+/g, ' ').trim().replace(/^\**Q\d+\b\**[:.]?\**\s*/, '');
  const all = speakable(words).head.join(' ').split(/(?<=[.!?])\s+/).map((t) => t.trim()).filter(Boolean);
  const s = all.find((t) => t.endsWith('?')) || all[0] || '';
  return s ? `${q ? `Q${q} ` : ''}${s}` : '';
};
// The outcome a turn gave mark_turn (#1530), the line its Summary view card shows, as a done line says it: cleaned for
// speech as replies are (numbers, paths, markdown), with no end mark or the card's clip mark, '' for none. One the card
// clipped (it ends in …) ends at its last whole clause instead (#1689), cleanTail.
export const outcomeLine = (t) => speakable(cleanTail(String(t || '').replace(/\s+/g, ' ').trim())).head.join(' ').replace(/[\s.!?…:;,]+$/, '').trim();
// Words that leave a line hanging when they end it ("tests pass and").
const DANGLING = /\s+(?:and|or|but|so|the|a|an|to|of|in|on|at|for|with|from|by|into|than|then|as|its|their|is|are|was|were)$/i;
// A line clipped short (ending in …) as a sentence that ends cleanly (#1689): back to its last sentence or ; clause
// when that keeps at least min of it, else its last comma when that keeps most of it, else its whole words, with no
// "and" or "the" left hanging. "PR #335 merged; version 0.12.82 live; the guide now covers the…" says "PR #335
// merged; version 0.12.82 live". A line not clipped is left as it is.
export function cleanTail(t, min = 0.4) {
  let s = String(t || '').trim();
  if (!s.endsWith('…')) return s;
  s = s.replace(/[\s…]+$/, '');
  const at = (re) => { let i = -1; for (const m of s.matchAll(re)) i = m.index; return i; };
  const end = at(/[.!?;](?=\s)/g), comma = at(/,(?=\s)/g);
  if (end >= s.length * min) s = s.slice(0, end + 1);
  else if (comma >= s.length * 0.6) s = s.slice(0, comma);
  for (let was = ''; was !== s;) { was = s; s = s.replace(/[\s,;:–—-]+$/, '').replace(DANGLING, ''); }
  return s;
}
// Done lines with their outcomes said one after another (#1530): more than this many and the rest wait for "more".
export const OUTCOMES_SAID = 3;
// Spoken lines follow the chimes' waits (#1148), across every session (#1337): lines that come within a few seconds of
// each other merge into one ("Three sessions are done"), and after a "done" line the other "done" lines stay quiet for
// a minute; a question, a wait or a merge skips that. "Done" lines and reports come from level done up; the open
// session's own reply from level replies, always read. fixes (talk:lineFixes, on by default, #1177, #1258): the session
// being viewed gets no "is done" line, as it gets no chime, and its reply starts with its title alone; a question, a
// wait or a merge from it is still said (#1337). A done line with an outcome (#1530) says it: "Relay fix is done:
// fixed the reconnect."; several done at once are "Three sessions are done." and then each "Relay fix: fixed the
// reconnect.", up to OUTCOMES_SAID, the rest after "Say more for the rest." items: [{ id, title, why, pr, head, rest, report, outcome }], gathered over the
// merge wait; head/rest: the open session's reply (speakable), report: a report's text. desks (#1374): desk id -> name,
// given with 2+ desks (and 🎙▾ > Say the desk name on, #1466): each desk's lines then start with its name and the word
// desk as a piece of its own, then a pause (#1442, #1466, #1657), "Acme desk" (pause) "Quote form fix wants to merge #12.",
// and lines from several desks are grouped by desk. The open session's reply gets no name. detail (#1645): how much
// each kind says (detailOf); a question item's ask is its words, "Q12 Refresh or rotate? Options: …", said with it on as
// "Relay fix has a question" (pause) "Q12 …", a line of its own. What a line carries always comes after a pause
// (DETAIL_PAUSE_MS, #1657), and a line that carries something is never merged with others. Returns { parts, rest, doneAt, status } (rest: for "more"; status: some part is a
// status line, not only the open session's reply, so it is announced with the PA chime).
export const LINE_MERGE_MS = 4000, LINE_QUIET_MS = 60000;
// A Summary or Deep summary the person pressed, done (#1672): "Compare Docket with T3: summary ready."
export const readyLine = (title) => `${bareTitle(title)}: summary ready.`;
// "More" reads the rest a part at a time (#1672), never a whole long reply at once: at least one piece, then pieces while
// they come to max letters, a pause kept with the words on both sides of it. Returns { part, left }.
export const PART_CHARS = 700;
export function nextPart(rest = [], max = PART_CHARS) {
  let n = 0, len = 0;
  while (n < rest.length && (n === 0 || pauseMs(rest[n]) || pauseMs(rest[n - 1]) || len + String(rest[n]).length <= max)) { len += pauseMs(rest[n]) ? 0 : String(rest[n]).length; n++; }
  return { part: rest.slice(0, n), left: rest.slice(n) };
}
const URGENT = ['signin', 'question', 'merge', 'waiting', 'done'];
export function spokenLines(items, { level, now = Date.now(), doneAt = 0, fixes = false, desks = null, detail = null } = {}) {
  level = readLevelOf(level); const dt = detailOf(detail);
  if (level === 'off') return { parts: [], rest: [], doneAt, status: false };
  const byId = new Map();
  for (const it of items) { const was = byId.get(it.id) || {}; byId.set(it.id, { ...was, ...Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined)) }); }
  for (const it of byId.values()) if (it.title) it.title = sayTitle(it.title, { lead: true }); // said, not shown (#1421)
  const named = !!desks && Object.keys(desks).length > 1, byDesk = new Map();
  const deskOf = (it) => { const k = named && desks[it.desk] ? it.desk : ''; if (!byDesk.has(k)) byDesk.set(k, { groups: { signin: [], done: [], question: [], waiting: [], merge: [] }, told: [], asked: [], ready: [], reports: [], rank: URGENT.length }); return byDesk.get(k); };
  const parts = [];
  let rest = [], open = null;
  for (const it of byId.values()) {
    const needs = NEEDS_YOU.includes(it.why);
    if (it.head && levelAtLeast(level, 'replies')) { open = it; continue; }
    if (it.head && fixes && !needs && !it.asked) continue; // the session being viewed: no "is done" line (#1177), unless you asked for it (#1672)
    if (it.report && levelAtLeast(level, 'done')) { const f = firstSentence(it.report); deskOf(it).reports.push(...(f ? [bareTitle(it.title), ...detailParts(f)] : [whoLine(it)])); continue; }
    if (!needs && it.asked !== 'summary' && !levelAtLeast(level, 'done')) continue; // When something needs me: no "done" lines (#1337), but the summary you pressed (#1672)
    const d = deskOf(it);
    d.rank = Math.min(d.rank, URGENT.indexOf(it.why) < 0 ? URGENT.length - 1 : URGENT.indexOf(it.why));
    if (it.asked === 'summary' || (it.asked && !needs)) { d.ready.push(it); continue; } // what you asked for (#1672): its own line, never quieted
    if (it.why === 'question' && dt.question && it.ask) { d.asked.push(it); continue; } // the question word for word (#1645): its own line
    if (it.news) { d.told.push(it); continue; } // a parent's line with what it found (#1346): its own line, never quieted
    (d.groups[it.why] || d.groups.done).push(it);
  }
  const quiet = now - doneAt < LINE_QUIET_MS;
  const said = [], more = [];
  let told = 0;
  for (const [k, d] of [...byDesk].sort((a, b) => a[1].rank - b[1].rank)) { // the desk with the most urgent line first
    const lines = [];
    let plain = []; // lines that carry nothing, said as one: "Billing report has a question, and Quote form fix wants to merge #12."
    const flush = () => { if (plain.length) lines.push(plain.join(', and ') + '.'); plain = []; };
    for (const why of URGENT) {
      const g = why === 'done' && quiet ? [] : d.groups[why];
      if (g.length === 1) { const { head, tail } = oneLine(g[0], dt); if (tail) { flush(); lines.push(head, ...detailParts(tail)); } else plain.push(head); }
      else if (g.length > 1) plain.push(`${COUNT[g.length] || g.length} sessions ${MANY[why]}`);
    }
    flush();
    const outs = [];
    if (!quiet && dt.done && d.groups.done.length > 1) for (const it of d.groups.done) if (it.outcome) (told++ < OUTCOMES_SAID ? outs : more).push(bareTitle(it.title), ...detailParts(it.outcome));
    if ((d.groups.done.length && !quiet) || d.told.some((it) => it.why === 'done') || d.ready.length) doneAt = now;
    const ready = d.ready.flatMap((it) => { if (it.asked === 'summary') return [readyLine(it.title)]; const { head, tail } = oneLine(it, dt); return tail ? [head, ...detailParts(tail)] : [`${head}.`]; });
    const out = [...ready, ...d.asked.flatMap((it) => [whoLine(it), ...detailParts(it.ask)]), ...lines, ...d.told.flatMap((it) => [whoLine(it), ...detailParts(it.news)]), ...outs, ...d.reports];
    if (out.length) said.push([k, out]);
  }
  // The desk's name before its lines: the bare name ran into the title after it (#1442); "Front desk" stays one desk.
  // "Acme desk" as its own piece, then a real pause (#1466): Kokoro hardly pauses at a comma, period or colon. No period
  // (#1657): it made the voice end a sentence there, and the line sounded like two.
  for (const [k, out] of said) parts.push(...(!k ? out : [`${String(desks[k]).replace(/\s+desk$/i, '')} desk`, pause(DESK_PAUSE_MS), ...out]));
  const status = parts.length > 0;
  if (open) { parts.unshift(open.asked === 'summary' ? readyLine(open.title) : !NEEDS_YOU.includes(open.why) && (fixes || !open.why) ? `${bareTitle(open.title)}.` : `${whoLine({ ...open, site: dt.signin ? open.site : '' })}.`, ...open.head); rest = open.rest || []; if (open.why === 'done') doneAt = now; }
  rest = [...rest, ...more];
  if (rest.length) parts.push('Say more for the rest.');
  return { parts, rest, doneAt, status };
}

// The talk band's earlier announcements (#1337, #1576, #1612): the timing log's rows (talk-log.mjs), newest first, as
// { at, session, title, said, text, why }: what was said, or what would have been and why it was not, in plain words. A
// turn that needed nothing from you made no line, so it is left out. n: how many.
const SKIPPED = {
  rechecked: 'it had changed by the time it came up', 'you acted': 'you had already acted on it', viewed: 'you were already on it',
  locked: 'the screen was locked', off: 'Read aloud was off', quiet: 'a “done” line was said less than a minute before',
  stopped: 'you pressed Stop', replaced: 'a newer line about it took its place', folded: 'folded into “more updates”',
  'no voice': 'no voice could read it', 'another window': 'talk moved to another Docket window', muted: 'the session or its desk is muted', 'other computer': 'its desk is on another computer and was not open here', level: 'Read aloud was set to When something needs me',
  parent: 'its parent will report', status: 'status update', kids: 'its sessions are still working', 'said before': 'the same line was said before', // #1346, #1622; 'merge once' names its number (missed)
};
export function missed(rows, n = 20) {
  const out = [];
  for (const r of [...(rows || [])].reverse()) {
    if (out.length >= n) break;
    if (!r || r.event === 'listen' || r.dropped?.why === 'not waiting') continue; // listen: the interpreter's rows (#1365)
    const said = r.started != null, act = r.acts?.find((a) => a?.act)?.act, did = r.did?.find((d) => /^drop: /.test(d));
    const why = said ? '' : r.dropped?.why === 'you acted' && act ? `you ${act}` : r.dropped?.why === 'rechecked' && did ? did.slice(6)
      : r.dropped?.why === 'merge once' ? `already asked to merge${r.state?.pr ? ` #${r.state.pr}` : ''}` : SKIPPED[r.dropped?.why] || 'not said';
    out.push({ at: r.at, session: r.session || null, title: r.title || 'A session', said, text: r.text || whoLine({ title: r.title, why: r.why || 'done' }), why });
  }
  return out;
}
// What the talk band shows of a line read aloud (#1621): the desk's pill and the session's name show beside it already,
// so it goes without the "Acme desk." it starts with (spokenLines) and the title after that. The line has them as said
// (sayTitle, and in the timing log the sayAloud form: "50 50 lead monitor Ads + Search", "Retire old U-R-Ls check",
// "fix sixteen seventeen"), so each is looked for in those forms too, by letters and digits only. desks: the desks'
// names; say: what sayAloud does with this computer's list. Returns { titled, rest }: titled when the line started with
// the title.
export function shownLine(text, { title = '', desks = [], say = (t) => sayAloud(t) } = {}) {
  let s = String(text || '').trim();
  const forms = (t) => { const a = sayTitle(t), o = sayTitle(t.replace(/\(#/g, '#')); return [...new Set([o, say(o), t, a, say(a), say(t)])]; }; // o first: as said before issue numbers were left out (#1622), in older log rows, longer than a
  for (const d of desks) {
    const base = String(d || '').replace(/\s+desk$/i, '');
    const n = base ? leadOf(s, forms(`${base} desk`)) : -1;
    if (n >= 0 && /[.:]/.test(s[n] || '')) { s = s.slice(n + 1).trim(); break; } // "Acme desk:" since #1657 (plainText)
  }
  const n = title ? leadOf(s, forms(String(title))) : -1;
  return { titled: n >= 0, rest: n >= 0 ? s.slice(n).replace(/^[\s.:,;–—-]+/, '') : s };
}
// Where text stops starting with one of forms, compared by letters and digits only, ignoring case, and ending at a word's
// end; -1 when none of them leads it.
const ALNUM = /[\p{L}\p{N}]/u;
function leadOf(text, forms) {
  for (const f of forms) {
    const want = [...String(f || '').toLowerCase()].filter((c) => ALNUM.test(c));
    if (!want.length) continue;
    let k = 0, i = 0;
    for (const c of text) { if (k === want.length) break; i += c.length; if (!ALNUM.test(c)) continue; if (c.toLowerCase() !== want[k]) break; k++; }
    if (k === want.length && !ALNUM.test(text.slice(i, i + 2)[0] || '')) return i;
  }
  return -1;
}
// How long ago a line was read, for the band's calm line (#1621): "just now", "4 min ago", "2 h ago", "yesterday".
export function agoText(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 24 * 60 ? `${Math.floor(m / 60)} h ago` : m < 48 * 60 ? 'yesterday' : `${Math.floor(m / 1440)} days ago`;
}

// ---------- priming ----------
// The words the speech model is primed with: the command words, then desk names and session titles, newest first,
// cut to stay well inside the model's prompt (long prompts make it repeat them back on silence).
export const COMMAND_WORDS = 'Docket. Open, next waiting, scroll down, read it, read back, repeat, catch me up, more, stop, Q7 yes, tell it, send, cancel, merge, archive this one, interrupt, new session in, group, called, about.';
export function primeText(desks = [], titles = [], max = 400) {
  let out = COMMAND_WORDS;
  const add = (label, list) => {
    const names = [...new Set(list.map((x) => String(x || '').replace(/\s+/g, ' ').trim()).filter((x) => x && x.length <= 60))];
    let part = '';
    for (const n of names) { const next = part ? `${part}, ${n}` : n; if (out.length + label.length + next.length + 4 > max) break; part = next; }
    if (part) out += ` ${label}: ${part}.`;
  };
  add('Desks', desks); add('Sessions', titles);
  return out;
}

// What is heard when the model hears nothing: Whisper answers silence and noise with a few stock phrases.
export const isNoise = (t) => !normalize(t) || /^(?:\[?\s*(?:blank_audio|silence|music|inaudible|no speech)\s*\]?|thank you|thanks for watching|you|bye)\.?$/i.test(String(t).trim().replace(/[()[\]]/g, ''));

// A line is worked out when a session settles, and spoken a few seconds later, or later still behind other items. Just
// before it is spoken each session in it is looked at again (#1177): one the user has acted on since (merged, answered,
// sent a message, archived, stopped), or that is working again, no longer needs you, or is muted, is left out; one that
// needs you for another reason now says that one. The open session's reply goes once that session works again; a
// report stays unless its session is gone. A sign-in line (#1260) goes once the sign-in no longer waits; every other
// line goes by how the turn stands (turnWhy, needsTurn), since an open sign-in has a line of its own. now(id): { needs,
// working, gone, muted, why, pr, site, turnWhy, needsTurn }. Returns { items, changed, dropped: [{ item, why }],
// redone: [{ item, why }] }, the whys in words for the timing log (talk-log.mjs).
export function recheck(items, now) {
  const out = [], dropped = [], redone = [];
  for (const it of items) {
    const n = now(it.id) || { gone: true }, signin = it.why === 'signin';
    const nWhy = signin ? n.why : n.turnWhy ?? n.why, needs = signin ? n.needs : n.needsTurn ?? n.needs;
    const why = n.gone ? 'archived or closed' : signin && n.why !== 'signin' ? 'signed in' : it.report ? '' : n.working ? 'working again' : n.muted ? 'muted' : it.head ? '' : !needs ? 'no longer needs you' : '';
    if (why) { dropped.push({ item: it, why }); continue; }
    if (!it.head && !it.report && (nWhy !== it.why || (n.pr || null) !== (it.pr || null) || (signin && (n.site || null) !== (it.site || null)))) {
      const now2 = { ...it, why: nWhy, pr: n.pr, site: nWhy === 'signin' ? n.site : undefined };
      redone.push({ item: it, why: whoLine(now2) }); out.push(now2); continue;
    }
    out.push(it);
  }
  return { items: out, changed: dropped.length + redone.length > 0, dropped, redone };
}
// The sessions the user just acted on, from a request the page sends (#1177): a message (and so a merge or a Q answer),
// an Allow or a form's answer, Stop, or Archive, or (#1260) a sign-in card's Sign in or Done, which name their session
// in the body. Their waiting lines go at once.
const ACTS = /^\/api\/sessions\/([^/?]+)\/(send|permission|interrupt|archive)(?:[/?]|$)/;
const SIGNIN_ACTS = /^\/api\/clients\/[^/?]+\/browser-(open|done)(?:[/?]|$)/;
export const signinAct = (path, body) => (body?.session && String(path || '').match(SIGNIN_ACTS)?.[1]) || '';
// What the user did, in the past tense, for the timing log (talk-log.mjs).
export function actName(path, body) {
  const si = signinAct(path, body);
  if (si) return si === 'open' ? 'opened the sign-in' : 'signed in';
  const m = body && String(path || '').match(ACTS);
  if (!m) return '';
  if (m[2] === 'send') return /^merge\b/i.test(String(body.text || '').trim()) ? 'merged' : /^Q\d+/i.test(String(body.text || '').trim()) ? 'answered' : 'sent a message';
  if (m[2] === 'permission') return body.answers || body.answer ? 'answered' : body.allow === false ? 'denied' : 'allowed';
  return m[2] === 'interrupt' ? 'stopped' : body.archived === false ? 'restored' : 'archived';
}
export function actedOn(path, body) {
  if (signinAct(path, body)) return [String(body.session)];
  const m = body && String(path || '').match(ACTS);
  if (!m) return [];
  return [decodeURIComponent(m[1]), ...(m[2] === 'archive' && body.archived !== false && Array.isArray(body.alsoIds) ? body.alsoIds : [])];
}
