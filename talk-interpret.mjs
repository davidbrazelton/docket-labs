// The Listen interpreter (#1365): what Listen hears that is not one of its fixed phrases goes to a quick model, one
// call per utterance (no standing session: speed matters more for voice, and the packet is its memory), and comes back
// as a list of actions, one per thing asked for (#1470: "Q12 refresh in place, ship the bid one, close vendor cleanup"
// is answer, send, archive). Talk is the one way to tell Docket what to do: it took over the Dispatcher's job (#1423),
// so the packet carries the Summary's cards too. The pure parts, so the page (which gathers the packet and does the
// actions, talk.mjs), the app (which makes the call, server.mjs) and test/talk-interpret.test.mjs all use the same
// words: the packet, the prompt made from it, and the answer read back as actions. No imports: the page loads this
// file too (GET /talk-interpret.mjs).

export const INTERPRET_MODEL = 'claude-haiku-5-5';
export const ACTIONS = ['send', 'answer', 'merge', 'open', 'desk', 'archive', 'interrupt', 'new', 'ask', 'read', 'say', 'none'];
// What always waits for a yes, spoken or clicked, whatever "When I speak a message" says (#1470).
export const RISKY = new Set(['merge', 'interrupt', 'archive', 'new']);
const LIMITS = { lines: 5, waiting: 12, talk: 4, sessions: 80, desks: 20, groups: 20, cards: 20, questions: 4, options: 6, actions: 8 };
const cut = (t, n = 200) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// The packet, from what the page knows. Sessions get short names (S1, S2 ...), so the model never copies a long id;
// refs turns them back. heard: what was said. lines: the last few read aloud ({ session, text, at }), waiting: sessions
// waiting on the user ({ id, why, pr, site }), open: the open session's id, desk: the desk shown (its name), desks:
// [{ name, groups: [names] }], talk: the last few exchanges ({ said, did }), sessions: [{ id, title, desk (its name) }],
// this desk's first. cards: the Summary's cards on this desk ({ id, out, needs, label, questions: [{ q, text, options }],
// prs: [{ number, state, checks }] }), what the Dispatcher read (#1470). asks: the open questions on every shown desk
// ({ id, questions: [{ q?, text, options }] }), in Talk's order (questionOrder, #1497); a card's questions join them.
// Returns { packet, refs }.
export function buildPacket({ heard, lines = [], waiting = [], open = null, desk = '', desks = [], talk = [], sessions = [], cards = [], asks = [], now = Date.now() }) {
  const refs = {}, byId = {};
  const list = sessions.slice(0, LIMITS.sessions);
  asks = [...asks, ...cards.filter((c) => c.questions?.length && !asks.some((a) => a.id === c.id)).map((c) => ({ id: c.id, questions: c.questions }))];
  // the sessions the packet names elsewhere are kept even when the list is long
  for (const id of [open, ...lines.flatMap((l) => [l.session, ...(l.others || [])]), ...waiting.map((w) => w.id), ...cards.map((c) => c.id), ...asks.map((a) => a.id)]) {
    const s = id && sessions.find((x) => x.id === id);
    if (s && !list.includes(s)) list.push(s);
  }
  list.forEach((s, i) => { const ref = `S${i + 1}`; refs[ref] = s.id; byId[s.id] = { ref, title: cut(s.title || 'Untitled', 80), desk: cut(s.desk, 40) }; });
  const ref = (id) => byId[id]?.ref || null;
  const questions = asks.filter((a) => ref(a.id)).flatMap((a) => (a.questions || []).slice(0, LIMITS.questions).map((x) => ({ session: ref(a.id), ...(Number(x.q) > 0 ? { q: Number(x.q) } : {}), text: cut(x.text, 400),
    ...(x.options?.length ? { options: x.options.slice(0, LIMITS.options).map((o) => cut(o, 60)) } : {}) }))).slice(0, LIMITS.cards);
  const hasText = new Set(questions.map((x) => x.session));
  return {
    refs,
    packet: {
      heard: cut(heard, 500),
      open: ref(open),
      desk: cut(desk, 40),
      lines: lines.filter((l) => ref(l.session)).slice(-LIMITS.lines).map((l) => ({ session: ref(l.session), ...((l.others || []).some(ref) ? { others: l.others.map(ref).filter(Boolean) } : {}), text: cut(l.text, 240), ago: Math.max(0, Math.round((now - (l.at || now)) / 1000)) })),
      waiting: waiting.filter((w) => ref(w.id)).slice(0, LIMITS.waiting).map((w) => ({ session: ref(w.id), why: cut(w.why, 40), ...(w.pr ? { pr: Number(w.pr) } : {}), ...(w.site ? { site: cut(w.site, 60) } : {}),
        ...(w.why === 'question' && !hasText.has(ref(w.id)) ? { noText: true } : {}) })),
      questions,
      talk: talk.slice(-LIMITS.talk).map((x) => ({ said: cut(x.said, 160), did: cut(x.did, 160) })),
      cards: cards.filter((c) => ref(c.id)).slice(0, LIMITS.cards).map((c) => ({ session: ref(c.id), out: cut(c.out, 200), ...(c.needs ? { needs: cut(c.needs, 120) } : {}), ...(c.label ? { label: cut(c.label, 20) } : {}),
        ...(c.prs?.length ? { prs: c.prs.slice(0, 4).map((p) => ({ number: Number(p.number), state: cut(p.state, 20), ...(p.checks ? { checks: cut(p.checks, 20) } : {}) })) } : {}) })),
      desks: desks.slice(0, LIMITS.desks).map((d) => ({ name: cut(d.name, 40), groups: (d.groups || []).slice(0, LIMITS.groups).map((g) => cut(g, 40)) })),
      sessions: list.map((s) => ({ ref: byId[s.id].ref, title: byId[s.id].title, desk: byId[s.id].desk })),
    },
  };
}

// The model's instructions. alwaysYours: what is always the person's own, in words (pilot.mjs STOPS, which the app
// passes in: this file imports nothing). Talk never decides one of those for the person; their own words asking a
// session for one are passed on only after a yes (the action's "stop").
export const interpretSystem = (alwaysYours = []) => `You work out what a person meant by what they said to Docket, a page that runs many Claude Code work sessions on desks (one desk per company or person; sessions can sit in groups). Speech-to-text may mishear names. Answer with one JSON object and nothing else: {"actions":[...]}, one entry for each thing the person asked for, in the order they said them (most messages ask for one thing). Each entry is one of:
{"do":"send","session":"S3","text":"<the person's own words, copied exactly, with only the words that name or address the session taken off>"}
{"do":"answer","session":"S3","q":7,"text":"<the person's answer to question Q7, in their words>"}
{"do":"merge","session":"S3","pr":1357}
{"do":"open","session":"S3"}
{"do":"desk","desk":"<desk name>"}
{"do":"archive","session":"S3"}
{"do":"interrupt","session":"S3"}
{"do":"new","desk":"<desk name or empty for the desk shown>","group":"<group name or empty>","title":"<short title or empty>","text":"<its first message>"}
{"do":"ask","session":"S3","text":"<the person's question about that session, in their words>"}
{"do":"read","session":"S3"}
{"do":"say","text":"<a short answer said aloud, under 40 words (a question read word for word may be longer), from what is listed below>"}
{"do":"none","why":"<a short question back or reason, under 15 words, said aloud to the person>"}
Rules: "it", "that", "that one", "the last one" mean the session read aloud most recently, else the open session. "No, the other one" corrects your last exchange: pick the other session it could have meant. A reply to something read aloud goes to that session. Work for a session (anything to do, fix, check or answer) is "send" to the session it is about, else the session read aloud most recently, else the open one. "Q12 refresh in place" answers question 12 of the session whose card lists Q12; a question number belongs to one session, so when two list it, ask which. "Ship it", "keep going" or "go ahead" about a card is "send" to that card's session; "close" or "done with" a session is "archive". "What's waiting?" or another question about the cards is "say", from the cards and what waits. "What's the question?" is "say" with the open question of the session in the latest line read aloud (else the open session's, else the first listed), read word for word from Open questions with its options; "the first question", "the second" count down Open questions as numbered there. Only Open questions are open: a card's outcome or Needs line is never a question. A session waiting on a question whose words are not available: say that once and offer to open it. Use session names exactly as listed (S1, S2...), desk and group names exactly as listed; in words said to the person ("why", "say") name sessions by their titles, never S1, S2. Merge only a pull request a session is waiting on. A question about what a session said, found, did, decided or still has left, that its card line does not answer ("what did the T3 comparison say?", "is the inbox cleanup waiting on anything?", "what's left on it?"), is "ask" for that session, by name, else the session read aloud most recently, else the open one: Docket answers it from that session's latest reply without waking it. "Read <session>", "read me what <session> said" is "read" for that session. A question about all the sessions, the cards or what waits is still "say".
Never guess. Pass on only the person's own words: never make up an answer, pick an option they did not pick, or decide something they did not say. When a part is unclear (which session, which question, what to say), give "none" for that part with a short question back ("Which bid one?") and still list the parts that are clear. Never guess a session for archive, interrupt or merge.
Always the person's own, never decided by you: ${alwaysYours.join('; ') || 'merging, money, secrets, sign-ins, deleting, outside services'}. When the person's own words ask a session to do one of these, add "stop":"<a word for it>" to that send or answer, so it is read back for their yes; a merge is its own "merge" entry.`;

// The prompt for one message, from a packet (as the page sent it: every field is checked again here).
export function interpretPrompt(p = {}) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const s = (x, n) => cut(typeof x === 'string' ? x : '', n);
  const sessions = arr(p.sessions).slice(0, LIMITS.sessions + 20).map((x) => `${s(x?.ref, 6)} "${s(x?.title, 80)}"${x?.desk ? ` (${s(x.desk, 40)})` : ''}`);
  const name = (ref) => { const x = arr(p.sessions).find((y) => y?.ref === ref); return x ? `${s(ref, 6)} "${s(x.title, 80)}"` : s(ref, 6); };
  const out = [`Heard: "${s(p.heard, 500)}"`, `Desk shown: ${s(p.desk, 40) || '(none)'}`, `Open session: ${p.open ? name(p.open) : '(none)'}`];
  const lines = arr(p.lines).slice(-LIMITS.lines);
  out.push('Read aloud lately, oldest first (the last one is the latest):', ...(lines.length ? lines.map((l) => `- ${Number(l?.ago) || 0} s ago, ${name(l?.session)}${arr(l?.others).length ? ` (with ${arr(l.others).slice(0, 6).map(name).join(', ')})` : ''}: "${s(l?.text, 240)}"`) : ['- (nothing)']));
  const waiting = arr(p.waiting).slice(0, LIMITS.waiting);
  out.push('Waiting on the person:', ...(waiting.length ? waiting.map((w) => `- ${name(w?.session)}: ${s(w?.why, 40)}${Number.isInteger(w?.pr) ? ` (pull request #${w.pr})` : ''}${w?.site ? ` (sign in to ${s(w.site, 60)})` : ''}${w?.noText ? ' (its words are not available here)' : ''}`) : ['- (nothing)']));
  const qs = arr(p.questions).slice(0, LIMITS.cards);
  out.push('Open questions, in the order Talk counts them ("the first question" is 1):', ...(qs.length ? qs.map((x, i) => `${i + 1}. ${name(x?.session)} ${Number(x?.q) > 0 ? `Q${Number(x.q)}` : 'asks'}: ${s(x?.text, 400)}${arr(x?.options).length ? ` (options: ${arr(x.options).slice(0, LIMITS.options).map((o) => s(o, 60)).join(' | ')})` : ''}`) : ['- (none)']));
  const cards = arr(p.cards).slice(0, LIMITS.cards);
  if (cards.length) {
    out.push('Summary cards (what each session last did and needs), oldest first:');
    for (const c of cards) {
      out.push(`- ${name(c?.session)}: ${s(c?.out, 200) || '(no outcome)'}${c?.needs ? ` Needs: ${s(c.needs, 120)}` : ''}`);
      for (const pr of arr(c?.prs).slice(0, 4)) out.push(`  - pull request #${Number(pr?.number) || '?'}: ${s(pr?.state, 20)}${pr?.checks ? `, checks ${s(pr.checks, 20)}` : ''}`);
    }
  }
  const talk = arr(p.talk).slice(-LIMITS.talk);
  if (talk.length) out.push('Said to Docket just before, oldest first:', ...talk.map((x) => `- "${s(x?.said, 160)}" → ${s(x?.did, 160) || '(nothing done)'}`));
  out.push(`Desks: ${arr(p.desks).slice(0, LIMITS.desks).map((d) => `${s(d?.name, 40)}${arr(d?.groups).length ? ` (groups: ${arr(d.groups).slice(0, LIMITS.groups).map((g) => s(g, 40)).join(', ')})` : ''}`).join('; ') || '(none)'}`);
  out.push('Sessions:', ...(sessions.length ? sessions.map((x) => `- ${x}`) : ['- (none)']));
  return out.join('\n');
}

// "What did the T3 comparison say?" (#1672): a second quick call answers a spoken question about one session from its
// latest reply, fetched without opening or waking it. Short, for the ear: it is said aloud and nothing listens after.
export const ASK_WORDS = 40, ASK_REPLY_CHARS = 12000;
export const askSystem = () => `You answer a spoken question about one Claude Code work session, from that session's latest reply, given below. Your answer is read aloud to the person, so: plain words, no markdown, no lists, no file paths or links, at most ${ASK_WORDS} words, one or two sentences. Answer only from the reply; when it does not say, answer that it does not say. Never offer more, never end with a question.`;
// The prompt for one question (as the page sent it: every field is checked again here). A long reply keeps its start
// and its end, where a reply puts what it found and what is left.
export function askPrompt(p = {}) {
  let reply = typeof p.reply === 'string' ? p.reply.replace(/\r/g, '').trim() : '';
  if (reply.length > ASK_REPLY_CHARS) reply = `${reply.slice(0, ASK_REPLY_CHARS * 0.6)}\n[…]\n${reply.slice(-ASK_REPLY_CHARS * 0.4)}`;
  return [`Session: "${cut(p.title, 80) || 'Untitled'}"`, `Question: "${cut(p.question, 500)}"`, 'Its latest reply:', reply || '(no reply yet)'].join('\n');
}
// The answer as said: its words alone, no markdown, cut at ASK_WORDS words (at a sentence end when there is one).
export function askAnswer(text) {
  const t = String(text || '').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
  const words = t.split(' ');
  if (words.length <= ASK_WORDS + 5) return t;
  const short = words.slice(0, ASK_WORDS).join(' '), end = short.search(/[.!?][^.!?]*$/);
  return end > 20 ? short.slice(0, end + 1) : `${short.replace(/[,;:]$/, '')}.`;
}

// The open questions in Talk's order (#1497), so "the first question" means the same one each time it is asked: the
// order Talk last used (kept: session ids, while it lasts), then the sessions read aloud lately (latest first), then
// those waiting on the person, then the rest as given. asks: [{ id, questions }]; lines: st.readLines; waiting: ids.
export function questionOrder({ asks = [], lines = [], waiting = [], kept = [] }) {
  const rank = [...kept, ...[...lines].reverse().flatMap((l) => [l.session, ...(l.others || [])]), ...waiting];
  const at = (id) => { const i = rank.indexOf(id); return i < 0 ? rank.length : i; };
  return asks.filter((a) => a.questions?.length).map((a, i) => ({ a, i })).sort((x, y) => at(x.a.id) - at(y.a.id) || x.i - y.i).map((x) => x.a);
}
// A session's open questions as said aloud, word for word with their options: "Proxy timeouts asks Q12: Refresh in
// place, or rotate? Options: Refresh in place; Rotate."
export function questionWords(title, questions = []) {
  const t = String(title || 'A session').replace(/[.!?]+$/, '');
  return questions.map((x) => `${t} asks${Number(x.q) > 0 ? ` Q${Number(x.q)}` : ''}: ${questionText(x)}`);
}
// One question's words and options, with no number: "Refresh in place, or rotate? Options: Refresh in place; Rotate."
// A question line read with detail (#1645) says it after "Q12".
export function questionText(x) {
  const words = String(x.text || '').trim().replace(Number(x.q) > 0 ? new RegExp(`^\\**Q${Number(x.q)}\\b\\**[:.]?\\s*`) : /^$/, ''), opts = (x.options || []).filter(Boolean);
  return `${words}${/[.!?:]$/.test(words) ? '' : '.'}${opts.length ? ` Options: ${opts.join('; ')}.` : ''}`;
}
// What a line read aloud adds to st.readLines (the interpreter's context, #1365), or null: a line about one session is
// about it; a line about several (no one source) is about each, the one with a question last, so "the question" after
// it means that one (#1497). it: a speech queue item (talk.mjs speak), with from: the line's sessions ({ id, why }).
export function readLineOf(it, text, at = Date.now()) {
  if (it?.session) return { session: it.session, text, at };
  const from = it?.from || [], ids = [...new Set(from.map((x) => x.id).filter(Boolean))];
  if (!ids.length) return null;
  const asks = ids.filter((id) => from.some((x) => x.id === id && x.why === 'question'));
  const order = [...ids.filter((id) => !asks.includes(id)), ...asks], session = order.at(-1);
  return { session, others: order.filter((id) => id !== session), text, at };
}

// Words that would have the session merge (the Dispatcher's rule, #1423): "don't merge yet" and "after it merges" are
// not a merge.
const MERGE = /\b(?:squash[- ]?)?merg(?:e|ing)\b/i;
const NOT_MERGE = /\b(?:don'?t|do not|never|not|no|without|before|after|until|once|wait(?:ing)? (?:to|for|on))\b[^.!?\n]{0,20}\bmerg/i;
export const mergeWords = (text = '') => MERGE.test(text) && !NOT_MERGE.test(text);

// One of the model's actions as one the page can do: { do, id?, text?, q?, pr?, desk?, group?, title?, stop?, why? },
// the session as its real id (refs). Anything unreadable, or naming a session not in the packet, is "none" with why.
const NEEDS_SESSION = new Set(['send', 'answer', 'merge', 'open', 'archive', 'interrupt', 'ask', 'read']);
function readOne(j, refs) {
  const no = (why) => ({ do: 'none', why });
  if (!j || typeof j !== 'object' || !ACTIONS.includes(j.do)) return no("Didn't understand that.");
  const str = (x, n = 2000) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  const a = { do: j.do };
  if (NEEDS_SESSION.has(j.do)) {
    a.id = refs[str(j.session, 8).toUpperCase()] || null;
    if (!a.id) return no(j.session ? 'That session is not listed.' : 'Not sure which session you mean.');
  } else if (j.session && refs[str(j.session, 8).toUpperCase()]) a.id = refs[str(j.session, 8).toUpperCase()];
  switch (j.do) {
    case 'send': a.text = str(j.text); if (!a.text) return no('Nothing to send.'); break;
    case 'answer': a.q = Number(j.q); a.text = str(j.text); if (!Number.isInteger(a.q) || a.q < 1 || !a.text) return no('Not sure which question that answers.'); break;
    case 'merge': if (Number.isInteger(Number(j.pr)) && Number(j.pr) > 0) a.pr = Number(j.pr); break;
    case 'desk': a.desk = str(j.desk, 60); if (!a.desk) return no('Not sure which desk you mean.'); break;
    case 'new': a.desk = str(j.desk, 60); a.group = str(j.group, 60); a.title = str(j.title, 80); a.text = str(j.text); break;
    case 'ask': a.text = str(j.text, 500); if (!a.text) return no('What do you want to know about it?'); break;
    case 'say': a.text = str(j.text, 900); if (!a.text) return no("Didn't understand that."); break;
    case 'none': a.why = str(j.why, 120) || "Didn't understand that."; break;
    default: break;
  }
  // words that would have the session merge, or do another thing always the person's, wait for a yes (#1470)
  if (a.do === 'send' || a.do === 'answer') { const stop = str(j.stop, 30) || (mergeWords(a.text) ? 'merge' : ''); if (stop) a.stop = stop; }
  return a;
}
// The model's answer as the actions to do, in order: {"actions":[...]}, a bare list, or one action alone (as before
// #1470). The same action twice is done once. Never empty: nothing readable is one "none".
export function readActions(text, refs = {}) {
  let j = null;
  try { j = JSON.parse((String(text || '').match(/[[{][\s\S]*[\]}]/) || [])[0] || 'null'); } catch { j = null; }
  const list = Array.isArray(j) ? j : Array.isArray(j?.actions) ? j.actions : [j];
  const out = [], seen = new Set();
  for (const x of list.slice(0, LIMITS.actions)) {
    const a = readOne(x, refs), key = JSON.stringify(a);
    if (!seen.has(key)) { seen.add(key); out.push(a); }
  }
  return out.length ? out : [readOne(null, refs)];
}
// The first action alone.
export const readAction = (text, refs = {}) => readActions(text, refs)[0];
// Whether an action waits for a yes whatever "When I speak a message" says: merge, stop, archive, a new session, and
// the person's words asking a session for something always theirs (#1470).
export const risky = (a) => RISKY.has(a?.do) || !!a?.stop;

// One line for the talk log and its menu: what Listen made of a sentence, and how long the model took.
export function actionWords(a, title = '') {
  const to = title ? ` ${title}` : '';
  switch (a?.do) {
    case 'send': return `send to${to}`;
    case 'answer': return `answer Q${a.q} in${to}`;
    case 'merge': return `merge${a.pr ? ` #${a.pr}` : ''} in${to}`;
    case 'open': case 'archive': case 'interrupt': return `${a.do}${to}`;
    case 'desk': return `go to the ${a.desk} desk`;
    case 'new': return `new session${a.desk ? ` in ${a.desk}` : ''}${a.group ? `, group ${a.group}` : ''}`;
    case 'ask': return `ask about${to}`;
    case 'read': return `read${to}`;
    case 'say': return 'said an answer';
    default: return `didn't understand${a?.why ? `: ${a.why}` : ''}`;
  }
}
