// Talk mode (#1105): hold a key (or the 🎙 button), say a command or a message, and Docket does it; replies in the open
// session are read aloud. Speech-to-text runs on this computer (talk-worker.mjs), screen commands are matched here
// (talk-grammar.mjs), and the voice runs on this computer too (Kokoro in talk-voice-worker.mjs, #1147). Anything that is not a screen command goes to the
// open session as text, as if typed, and the session does the work with its own tools (#1148). Audio never leaves
// the page.
// Only one Docket tab listens and speaks: the one holding the 'docket-talk' lock. Pop-outs never load this file.
// index.html passes in `page`, the few things talk mode does to the page (open a session, send, scroll...), so this
// file has no other reach into it.
import { parse, route, bestMatch, mergeTarget, mergeFirst,sessionTarget, speakable, sentences, sayAloud, sayTitle, SAY_AS, sayAsText, parseSayAs, primeText, isNoise, READ_LEVELS, readLevelOf, READBACKS, readbackOf, readback, PAUSE_MS, READBACK_TIP, READBACK_NOTE, unreadReplies, levelAtLeast, NEEDS_YOU, DETAILS, detailOf, elsewhere, missed, whyOf, turnWhy, holdBack, lineKey, newsOf, outcomeLine, spokenLines, pauseMs, plainText, shownLine, agoText, LINE_MERGE_MS, recheck, actedOn, actName, signinAct, nextPart } from './talk-grammar.mjs';
import { newRecord, stamp, actOn, dropRec, logRow, rowWords, fixDo, listenRow } from './talk-log.mjs';
import { buildPacket, readActions, actionWords, risky, questionOrder, questionWords, questionText, readLineOf } from './talk-interpret.mjs';
import { newQueue, add, next, clear, skip, waiting, upcoming, lock, drop } from './talk-queue.mjs';
import { micAudio, micKind, micLine, micChecks, micSteps } from './talk-mic.mjs';
import { sinkFor, soundChecks, soundSteps, virtualDevice, WAKE, wakeNoise, leadLeft, PA, paMs, pieceMaxMs } from './talk-sound.mjs';
import { start as handsInit, handsStart, handsOn, handsBusy, handsState, handsLeft, handsRestart, wakeWord } from './talk-hands.mjs';
import { chooseTarget, recentAsked, ASKED_MS, talkingAbout, unwake, compareReadback, fromComputer, cleanWakeName, METHODS, MODES, OWW_MODELS, WAKE_DEFAULT, methodOf, modeOf } from './talk-wake.mjs';
import { statWords, wakeWords } from './talk-wake-log.mjs';

const keys = () => [['ControlRight', 'Right Ctrl'], ['AltRight', page.talkKey[0] === 'AltRight' ? 'Right Option' : 'Right Alt'], ['ShiftRight', 'Right Shift'], ['F8', 'F8'], ['F9', 'F9']];
// MB downloaded once, from the model files talk-worker.mjs picks (on the processor alone it takes one size down)
const SIZES = { base: { webgpu: 165, wasm: 41 }, small: { webgpu: 410, wasm: 77 } };
// Kokoro's English voices graded C or better by its makers, best first (the rest sound flat). VOICE_MB: its download.
const KOKORO = [['af_heart', 'Heart', 'US', 'female'], ['af_bella', 'Bella', 'US', 'female'], ['af_nicole', 'Nicole', 'US', 'female'],
  ['bf_emma', 'Emma', 'UK', 'female'], ['am_michael', 'Michael', 'US', 'male'], ['am_fenrir', 'Fenrir', 'US', 'male'], ['am_puck', 'Puck', 'US', 'male'],
  ['af_aoede', 'Aoede', 'US', 'female'], ['af_kore', 'Kore', 'US', 'female'], ['af_sarah', 'Sarah', 'US', 'female'], ['bm_george', 'George', 'UK', 'male'],
  ['bm_fable', 'Fable', 'UK', 'male'], ['af_alloy', 'Alloy', 'US', 'female'], ['af_nova', 'Nova', 'US', 'female'], ['bf_isabella', 'Isabella', 'UK', 'female'], ['af_sky', 'Sky', 'US', 'female']];
const VOICE_MB = { webgpu: 326, wasm: 92 };
const isKokoro = (v) => KOKORO.some(([id]) => id === v);

let page, $;
const st = {
  listen: false, level: 'off', locked: false, lockAsked: false, releaseLock: null, lockTicket: 0, lockHeld: 0, micAt: 0, said: [],
  worker: null, model: null, loadP: null, ready: false, device: '', loadMs: 0, bytes: 0,
  speaking: null, speakRun: 0, testCopy: false, // what is talking now (#1148)
  screenLocked: false, // the computer's screen is locked: Read aloud is silent and the microphone stays shut (#1173)
  q: newQueue(), playing: null, played: [], // the speech queue and the piece being said (#1161)
  turn: { held: false, renew: 0, waitFor: '' }, // the turn to speak among connected computers (#1681)
  rec: null, pending: null, lastHeard: '', reading: null, seq: 0, wants: new Map(),
  lines: { items: [], timer: null, doneAt: 0 }, // spoken lines waiting to merge (#1148)
  lastNews: null, // the last status announcement said, { parts, source }, for "repeat" (#1374)
  recs: new Set(), // Read aloud's timing records not finished yet (#1177, talk-log.mjs)
  stats: [],
  // the natural voice (#1147): its worker, how far its download is, and what is playing
  tts: { worker: null, loadP: null, ready: false, failed: '', device: '', pace: 0, ms: 0, bytes: 0, loaded: 0, total: 0, seq: 0, wants: new Map(), ahead: null, ctx: null, node: null, ended: null, awake: null, sysCtx: null, sysAwake: null, sleepT: 0, dlAt: 0, ring: false },
  voiceStats: [],
  micErr: null, micRun: 0, micTest: null, // the last microphone failure, and Microphone help's test recording (#1224)
  sndAudio: null, sndPlayed: undefined, // the help's voice sample playing, and how its last test tone or sample went (#1226)
  lastAsked: null, // what we're talking about: { id, at }, the session the last line read aloud was about, where a message goes and whose reply is read (#1228, #1364, #1645)
  wake: null, partials: 0, // the hands-free wake being handled (#1371), and live-word passes running
  readLines: [], talks: [], // the last lines read aloud and the last things said to Listen: the interpreter's context (#1365)
  qOrder: null, // { ids, at }: the order Talk last counted the open questions in, kept for "the first question" (#1497)
  thread: [], cur: null, bandT: 0, earlier: false, // the back-and-forth, the exchange under way, and the talk band's timer (#1470, #1612)
  subOpen: null, recentOpen: false, recent: [], readKept: false, // 🎙▾'s open submenu, and the band's Read aloud line (#1576)
};
const set = (k, v) => page.store.set('talk:' + k, v);
const get = (k, d) => page.store.get('talk:' + k, d);
// The three fixes for stale lines (#1177): look again just before speaking, the user's action cancels, no status line
// for the session being viewed. On by default since the timing log showed they help (#1258): talk:lineFixes, no menu
// item; to troubleshoot, talk.setLineFixes(false) from the console. The log records what each did, or with them off,
// what each would have done.
export const fixesOn = (g = get) => g('lineFixes', true) !== false;
// Say the desk name (#1466, 🎙▾): with 2+ desks each desk's status lines start "Acme desk." and a short pause. On by
// default (talk:deskName); off, lines from every desk are said together, with no name.
export const deskNameOn = (g = get) => g('deskName', true) !== false;
// How much each kind of line says (#1645, 🎙▾ > Read aloud > Detail): talk:detail, talk-grammar's detailOf.
export const detailNow = (g = get) => detailOf(g('detail', null));
// The say-as list (#1421, 🎙▾ > Say it as…): talk:sayAs once edited, else the defaults; read for each piece, so an edit
// is heard from the next thing said.
export const sayAsList = (g = get) => { const v = g('sayAs', null); return Array.isArray(v) ? v : SAY_AS; };
const sayIt = (p) => (pauseMs(p) ? p : sayAloud(p, sayAsList()));
// A line's pieces as written (shownParts: the band and the chat's highlight show these) and as said (parts), one for one,
// so the screen never shows the spoken form ("fourteen eighty-two" for #1482) (#1729).
const pieces = (parts) => { const shownParts = sentences(parts, undefined, undefined, sayIt).filter((p) => sayIt(p)); return { parts: shownParts.map(sayIt), shownParts }; };
// The key's default is the page's for this computer (platform part of index.html): Right Ctrl, or Right Option on a Mac.
export const settings = () => ({ key: get('key', page.talkKey[0]), model: get('model', 'base'), device: get('device', 'auto'), voice: get('voice', '') || 'af_heart', rate: get('rate', 1.1), readback: readbackOf(get('readback', 'all')) });
const keyName = () => (keys().find(([k]) => k === settings().key) || [, page.talkKey[1]])[1];

// ---------- the engine: transcribe(audio) → text ----------
// One function, so another engine (the Web Speech API, or #1081's server-side Whisper) can stand in for this one.
function worker() {
  if (st.worker) return st.worker;
  st.worker = new Worker(new URL('./talk-worker.mjs', import.meta.url), { type: 'module' });
  st.worker.onmessage = ({ data }) => {
    if (data.t === 'progress') showLoading(data.loaded, data.total);
    else if (data.t === 'ready') { st.ready = true; st.device = data.device; st.gpuFailed = data.gpuFailed || ''; st.loadMs = data.ms; st.bytes = data.bytes; st.loadDone?.(); showIdle(); }
    else if (data.t === 'text' || data.t === 'error') {
      const w = st.wants.get(data.id);
      if (data.t === 'error' && !w) { st.loadFail?.(new Error(data.error)); return; }
      st.wants.delete(data.id);
      if (data.t === 'text') w?.ok(data); else w?.no(new Error(data.error));
    }
  };
  return st.worker;
}
export function loadModel() {
  const { model, device } = settings();
  if (st.loadP && st.model === model + device) return st.loadP;
  st.model = model + device; st.ready = false;
  st.loadP = new Promise((ok, no) => { st.loadDone = ok; st.loadFail = (e) => { st.loadP = null; no(e); }; });
  st.loadP.catch((e) => line({ about: `The speech model did not load: ${e.message}`, kind: 'bad' }));
  worker().postMessage({ t: 'load', model, device });
  return st.loadP;
}
// partial: a live-words pass (#1371), which nothing waits on (working() leaves it out).
export async function transcribe(audio, { partial = false } = {}) {
  await loadModel();
  const id = ++st.seq;
  const prompt = primeText(page.desks().map((d) => d.name), page.sessions().map((s) => s.title));
  if (partial) st.partials++;
  const p = new Promise((ok, no) => { st.wants.set(id, { ok, no }); worker().postMessage({ t: 'transcribe', id, audio, prompt }, [audio.buffer]); });
  return partial ? p.finally(() => { st.partials--; }) : p;
}
// Words being worked out that a read-back's send waits for (they may be "cancel").
const working = () => st.wants.size > st.partials;

// ---------- live words (#1371) ----------
// While the key is held, or after a wake, the speech model runs about once a second on what was said so far and the
// talk line shows it; the pass on release (or at the end of speech) replaces it. A pass is skipped while the last one
// still runs, and runs only on the graphics card: on the processor one takes seconds and would hold up the one that
// counts (the worker takes one at a time).
export const PARTIAL_MS = 1000;
export const liveWords = () => st.ready && st.device === 'webgpu';
function showPartial(text) {
  const t = String(text || '').trim();
  if (t && !isNoise(t)) line({ heard: `${t}…`, about: '' });
}
async function partial(rec) {
  rec.partialBusy = true;
  const n = rec.chunks.reduce((a, c) => a + c.length, 0), audio = new Float32Array(n);
  let o = 0; for (const c of rec.chunks) { audio.set(c, o); o += c.length; }
  try { const r = await transcribe(audio, { partial: true }); if (st.rec === rec) showPartial(unwake(r.text, wakeWord())); } catch {}
  rec.partialBusy = false; rec.partialAt = performance.now();
}

// ---------- the microphone: open only while the key or button is held ----------
const WORKLET = `registerProcessor('talk-tap', class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});`;
async function startRec() {
  if (st.rec || st.screenLocked) return;
  if (cutShort(st.pending)) st.pending.cut = true; // a read-back cut off by the key (#1190)
  stopSpeaking(); // the key cuts Docket off
  const rec = st.rec = { chunks: [], at: performance.now(), firstAt: 0, stopped: false, peak: 0 };
  st.cur = null; // a new exchange: what is shown next is not the last one's outcome
  showListening(0);
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no mediaDevices');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: micAudio(get('mic', '')) });
    rec.stream = stream;
    if (rec.stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    const ctx = rec.ctx = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
    const src = ctx.createMediaStreamSource(stream), tap = new AudioWorkletNode(ctx, 'talk-tap');
    tap.port.onmessage = ({ data }) => {
      if (rec.stopped) return;
      if (!rec.firstAt) rec.firstAt = performance.now();
      rec.chunks.push(data);
      let sum = 0; for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const level = Math.min(1, Math.sqrt(sum / data.length) * 6); rec.peak = Math.max(rec.peak, level);
      showListening(level);
      if (!rec.partialBusy && rec.peak >= 0.02 && liveWords() && performance.now() - (rec.partialAt || rec.firstAt) >= PARTIAL_MS) partial(rec);
    };
    src.connect(tap);
  } catch (err) {
    st.rec = null; closeRec(rec); showIdle();
    micFailed(err);
  }
}
// A microphone that would not open (#1224): the cause in plain words, with the Microphone help link beside it.
const micPage = () => ({ secure: window.isSecureContext !== false, hasMedia: !!navigator.mediaDevices?.getUserMedia });
function micFailed(err) {
  const kind = micKind(err, micPage());
  st.micErr = { kind, name: err?.name || '', message: err?.message || '', at: Date.now() };
  line({ about: micLine(kind, err), kind: 'bad', help: true });
}
// Asks for the microphone once and lets it go: Turn on in the setup wizard, while the press still counts as the
// person's own. A failure shows in the talk line like a held key's would.
export async function askMic() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('no mediaDevices');
    (await navigator.mediaDevices.getUserMedia({ audio: micAudio(get('mic', '')) })).getTracks().forEach((t) => t.stop());
    return true;
  } catch (err) { micFailed(err); return false; }
}
function closeRec(rec) {
  rec.stopped = true;
  rec.stream?.getTracks().forEach((t) => t.stop());
  rec.ctx?.close().catch(() => {});
}
const TAP_MS = 350; // a press shorter than this is a tap, not speech
async function stopRec(keep = true) {
  const rec = st.rec; if (!rec) return;
  st.rec = null;
  await new Promise((r) => setTimeout(r, 120)); // the last words still in the pipe
  closeRec(rec); showIdle();
  const releasedAt = performance.now() - 120;
  const n = rec.chunks.reduce((a, c) => a + c.length, 0);
  // a tap (#1470) only opens Earlier in the talk band (#1612), to read the thread
  if (keep && releasedAt - rec.at < TAP_MS) { showIdle(); showRecent(true); return; }
  if (!keep || n < 16000 * 0.3 || rec.peak < 0.02) { showIdle(keep && n ? 'Heard nothing. Hold the key while you speak.' : ''); return; }
  const audio = new Float32Array(n); let o = 0; for (const c of rec.chunks) { audio.set(c, o); o += c.length; }
  line({ heard: '…', about: st.ready ? 'Working out the words…' : 'Getting the speech model ready…' });
  try {
    const r = await transcribe(audio);
    st.micAt = Date.now(); // heard through this tab's microphone: its prompts may be spoken
    const textAt = performance.now();
    const stat = { device: st.device, seconds: +(n / 16000).toFixed(2), pressToAudio: Math.round((rec.firstAt || releasedAt) - rec.at), releaseToText: Math.round(textAt - releasedAt), transcribe: r.ms, text: r.text };
    await heard(r.text, stat);
    stat.textToAction = Math.round(performance.now() - textAt);
    st.stats.push(stat); if (st.stats.length > 50) st.stats.shift();
  } catch (err) { line({ about: `Could not work out the words: ${err.message}`, kind: 'bad' }); }
}

// ---------- what was heard, and doing it: one Listen pipeline (#1371) ----------
// Push-to-talk and hands-free hear alike. The wake name comes off the front (hands-free has taken it off already); a
// sentence that is one screen command, whole, is done here at once (talk-grammar.mjs says which, a desk's name first
// included); anything else goes to the session it names, else the one just read aloud, else the open one, read back as
// "When I speak a message" says (#1190), or starts a new session with it, and the session does the work (#1148).
// wake: hands-free's ({ compare, method, many, computer, done(outcome, target) }, talk-hands.mjs), null for the key.
export async function heard(raw, stat = {}, wake = null) {
  if (wake) st.micAt = Date.now(); // heard through this tab's microphone: its prompts may be spoken
  const text = unwake(raw, wakeWord());
  if (isNoise(text)) { st.lastHeard = raw; if (wake) wake.done('empty'); else showIdle('Heard nothing. Hold the key while you speak.'); return; }
  exchange(text);
  const c = parse(text, { pending: !!st.pending, desks: page.desks() });
  if (c.kind !== 'readBack') st.lastHeard = text; // "read back" says the sentence before it
  const r = route(text, c, { known });
  stat.kind = r.via === 'local' ? c.kind : 'message';
  if (wake?.compare) return compareOnly(c, r, text, wake);
  const was = st.pending;
  st.wake = wake;
  try {
    // "Q12 ..." goes to the interpreter too (#1470): the cards say which session has Q12, and more may follow it
    if (c.kind === 'answer' && interpretOn()) await interpret(text, `Q${c.n} ${c.text}`);
    else if (r.via !== 'message') { if (!(await actOrAsk(c, text))) await interpret(text, '', st.missed); }
    else if (interpreting(c)) await interpret(text, r.text);
    else await message(r.text, text);
  } finally { st.wake = null; }
  if (wake) wakeOver(wake, was, c.kind);
  remember(text);
}
// What was said and what came of it (the talk line's words), the interpreter's "no, the other one" (#1365).
function remember(said) {
  const did = $('talkAbout')?.textContent;
  st.talks.push({ said, did: typeof did === 'string' ? did : '' }); if (st.talks.length > 4) st.talks.shift();
}

// ---------- the Listen interpreter (#1365) ----------
// A sentence that is none of the fixed phrases goes to a quick model with what was read aloud lately, what waits on
// the user, the open session and desk, the last few things said to Listen and the session titles (talk-interpret.mjs),
// and its one action is done here as the fixed phrases' would be: risky ones read back for yes or cancel, messages as
// "When I speak a message" says. "Tell it ..." and the like stay plain messages. Off (talk:interpret), or when the call
// fails, a sentence goes to the session as before. Each decision goes in the talk log.
export const interpretOn = (g = get) => g('interpret', true) !== false;
const interpreting = (c) => interpretOn() && c.kind !== 'dictate';
// A fixed phrase whose name fits nothing ("merge the read-aloud one", "open the costs thing") goes to the interpreter
// instead of saying no match. Returns false when it should; whatever else it did, true.
const NAMED_KINDS = new Set(['merge', 'archive', 'interrupt', 'open', 'desk', 'new', 'read']);
async function actOrAsk(c, text) {
  if (!interpretOn() || !NAMED_KINDS.has(c.kind) || !(c.name || c.desk || c.group)) { await act(c, text); return true; }
  st.missed = null; st.quietMiss = true;
  try { await act(c, text); } finally { st.quietMiss = false; }
  return st.missed === null;
}
const waitingNow = () => page.sessions(true).map((s) => ({ s, n: page.needOf(s.id) })).filter(({ n }) => n?.needs && !n.muted)
  .map(({ s, n }) => ({ id: s.id, why: n.label || 'waiting', pr: n.pr, site: n.site }));
// The open questions on the shown desks, word for word, in Talk's order (talk-interpret's questionOrder, #1497).
const Q_KEEP_MS = 10 * 60e3;
function questionsNow(waiting = waitingNow()) {
  const kept = st.qOrder && Date.now() - st.qOrder.at < Q_KEEP_MS ? st.qOrder.ids : [];
  return questionOrder({ asks: page.asks?.() || [], lines: st.readLines, waiting: waiting.map((w) => w.id), kept });
}
function listenPacket(heard) {
  const all = sessionList(), cur = page.current(), names = Object.fromEntries(page.desks().map((d) => [d.id, d.name])), waiting = waitingNow(), asks = questionsNow(waiting);
  return { asks, ...buildPacket({ heard, lines: st.readLines, waiting, open: cur?.id || null, desk: page.deskName(), asks,
    desks: page.desks().map((d) => ({ name: d.name, groups: (d.groups || []).map((g) => g.name) })), talk: st.talks,
    sessions: all.map((s) => ({ ...s, desk: names[s.desk] || s.desk || '' })), cards: page.cards?.() || [] }) };
}
// msg: what goes to the session if the call fails; why: a fixed phrase's own "no match", said instead (never sent).
async function interpret(text, msg, why = '') {
  line({ heard: text, about: 'Working out what you meant…' });
  const { packet, refs, asks } = listenPacket(text), t0 = performance.now();
  let list;
  try { list = readActions((await page.interpret(packet)).text, refs); }
  catch (err) {
    page.logTalk?.(listenRow({ heard: text, action: why ? 'no match (as before)' : 'message (as before)', why: 'interpreter failed: ' + err.message }));
    return why ? miss(text, why) : message(msg, text);
  }
  const ms = performance.now() - t0, find = (a) => (a.id ? sessionList().find((x) => x.id === a.id) : null);
  // what is said names sessions by title, never by the packet's S1, S2
  const named = (t) => t.replace(/\bS(\d{1,3})\b/g, (m) => { const id = refs[m]; return id ? `"${sessionList().find((x) => x.id === id)?.title || m}"` : m; });
  for (const a of list) { if (a.why) a.why = named(a.why); if (a.do === 'say' || a.do === 'ask') a.text = named(a.text); }
  if (list.some((a) => a.do === 'say') && asks.length) st.qOrder = { ids: asks.map((a) => a.id), at: Date.now() }; // the order it may have counted in
  page.logTalk?.(listenRow({ heard: text, action: list.map((a) => actionWords(a)).join(' · '), target: list.map((a) => find(a)?.title || a.desk || '').filter(Boolean).join(' · '), ms, why: list.map((a) => a.why).filter(Boolean).join(' ') }));
  return list.length === 1 ? doAction(list[0], find(list[0]), text) : doList(list, text);
}
// The interpreter's action (talk-interpret.mjs readActions), done the way its fixed phrase does it. Words asking a
// session for something always the person's (a.stop) are read back whole and wait for send, whatever the setting.
async function doAction(a, s, text) {
  switch (a.do) {
    case 'send': return deliver(text, a.text, s, a.stop ? 'all' : '');
    case 'answer': return deliver(text, `Q${a.q} ${a.text}`, s, a.stop ? 'all' : '');
    case 'say': line({ heard: text, about: a.text }); speak([a.text]); return;
    case 'ask': return askAbout(s, a.text, text);
    case 'read': return readSession(s, text);
    case 'merge': {
      const n = a.pr || page.needOf(s.id)?.pr;
      return n ? act({ kind: 'merge', n }, text) : miss(text, `${s.title} is not waiting on a merge.`, true);
    }
    case 'open': await page.open(s.id, s.desk); line({ heard: text, about: `Opened ${s.title}.` }); speak([sayTitle(s.title)]); return;
    case 'archive': case 'interrupt': return act({ kind: a.do, id: s.id }, text);
    case 'desk': return act({ kind: 'desk', name: a.desk }, text);
    case 'new': return act({ kind: 'new', desk: a.desk, group: a.group, title: a.title, ...(a.text ? { text: a.text } : {}) }, text);
    default: return miss(text, a.why, true);
  }
}
// Several actions from one message (#1470): read back as one list and done in order after one yes ("Do all 3"). A list
// of messages and opens goes the way "When I speak a message" says; one with a merge, stop, archive, new session or
// words for something always the person's waits for a yes, and so does one with a part it could not make out, which it
// asks about instead of guessing. What changes the view (open, desk, new) is done last.
async function doList(list, text) {
  // asking about or reading a session changes nothing (#1672): done first, as they come
  const looks = list.filter((a) => a.do === 'ask' || a.do === 'read');
  for (const a of looks) await doAction(a, sessionList().find((x) => x.id === a.id), text);
  list = list.filter((a) => !looks.includes(a));
  if (!list.length) return;
  const steps = [], back = [];
  for (const a of list) {
    if (a.do === 'none' || a.do === 'say') { back.push(a.do === 'say' ? a.text : a.why); continue; }
    const x = step(a);
    if (x.why) back.push(x.why); else steps.push(x);
  }
  steps.sort((x, y) => (x.last ? 1 : 0) - (y.last ? 1 : 0));
  const more = back.join(' ');
  if (!steps.length) return list.every((a) => a.do === 'say') ? doAction({ do: 'say', text: more }, null, text) : miss(text, more, true);
  const n = steps.length, words = steps.map((x) => x.words).join(' · ');
  const run = async () => {
    const said = [];
    let bad = false;
    for (const x of steps) { try { await x.run(); said.push(x.done); } catch (err) { bad = true; said.push(`not done: ${x.words} (${err.message})`); } }
    line({ about: `${said.join(' · ')}.`, kind: bad ? 'bad' : '' });
  };
  const wait = !!more || steps.some((x) => x.risky), mode = wait ? 'all' : readbackOf(settings().readback);
  if (st.wake) st.wake.to = steps.map((x) => x.title).filter(Boolean).join(', ');
  if (mode === 'now') { if (st.wake) st.wake.outcome = 'sent'; await run(); speak([`Done: ${n} things.`]); return; }
  const what = n === 1 ? words : `${n} things: ${words}`;
  if (mode === 'pause') {
    confirm(text, `Doing ${what} in ${PAUSE_MS / 1000} s. Say cancel to stop it, or yes.`, run, `Doing ${n} things.`, { yes: `Do all ${n}`, doing: `Doing ${what}` });
    return pauseThen(st.pending);
  }
  confirm(text, `${what}?${more ? ` ${more}` : ''} Say yes or cancel.`, run, `${n === 1 ? '' : `${n} things. `}${steps.map((x) => x.say).join('. ')}?${more ? ` ${more}` : ''}`,
    { yes: n > 1 ? `Do all ${n}` : 'Yes', doing: `Doing ${what}` });
}
// One action of a list as a step: { words, say, title, risky, last, run, done }, or { why } when it cannot be done.
function step(a) {
  const s = a.id ? sessionList().find((x) => x.id === a.id) : null, title = s?.title || '';
  const put = (msg) => (s.id === page.current()?.id ? page.send(msg) : page.sendTo(s, msg));
  switch (a.do) {
    case 'send': return { words: `send ${title} "${a.text}"`, say: `send ${sayTitle(title)}: ${a.text}`, title, risky: !!a.stop, run: () => put(a.text), done: `sent to ${title}` };
    case 'answer': return { words: `answer Q${a.q} in ${title} "${a.text}"`, say: `answer question ${a.q} in ${sayTitle(title)}: ${a.text}`, title, risky: !!a.stop, run: () => put(`Q${a.q} ${a.text}`), done: `answered Q${a.q} in ${title}` };
    case 'merge': {
      const n = a.pr || page.needOf(s.id)?.pr;
      if (!n) return { why: `${title} is not waiting on a merge.` };
      const how = page.mergeState(s.id, n), first = mergeFirst(how);
      if (first) return { words: `send merge to ${title} (${first})`, say: `send merge to ${sayTitle(title)}: ${first}`, title, risky: true, run: () => put('merge'), done: `sent merge to ${title}: ${first}` };
      if (how !== 'ok' && how !== 'pending') return { why: mergeWhy(how, n) };
      return { words: `merge #${n} in ${title}`, say: `merge pull request ${n} in ${sayTitle(title)}`, title, risky: true, run: () => page.mergeIn(s, n), done: `sent merge to ${title}` };
    }
    case 'archive': return { words: `archive ${title}`, say: `archive ${sayTitle(title)}`, title, risky: true, run: () => page.archive(s.id), done: `archived ${title}` };
    case 'interrupt':
      if (!page.isWorking(s.id)) return { why: `${title} is not working.` };
      return { words: `stop ${title}`, say: `stop ${sayTitle(title)}`, title, risky: true, run: () => page.interrupt(s.id, s.desk), done: `stopped ${title}` };
    case 'open': return { words: `open ${title}`, say: `open ${sayTitle(title)}`, title, last: true, run: () => page.open(s.id, s.desk), done: `opened ${title}` };
    case 'desk': {
      const m = bestMatch(a.desk, deskItems());
      if (!m) return { why: `No desk called "${a.desk}".` };
      return { words: `go to the ${m.label} desk`, say: `go to the ${m.label} desk`, last: true, run: () => page.selectDesk(m.id), done: `went to the ${m.label} desk` };
    }
    case 'new': {
      const w = newWhere(a.desk, a.group);
      if (w.why) return { why: w.why };
      const where = `${w.desk?.label || page.deskName()}${w.group ? `, group ${w.group.label}` : ''}`;
      return { words: `new session in ${where}${a.text ? ` "${a.text}"` : ''}`, say: `a new session in ${where}`, risky: true, last: true,
        run: async () => { const why = await startNew(w, a.title, a.text); if (why) throw new Error(why); }, done: `started a new session in ${where}` };
    }
    default: return { why: "Didn't understand that." };
  }
}
const mergeWhy = (how, n) => ({ gone: `#${n} is not open any more.`, conflict: `#${n} has a conflict with its base branch, so it cannot merge.`, checks: `#${n} has failing checks, so it cannot merge.` }[how] || `#${n} cannot merge.`);
// What came of a wake, for its log (talk-hands.mjs done): once a yes, cancel or the pause answers what it left waiting,
// else now. A wake's read-back is said at any Read aloud level (speak's force).
function wakeOver(wake, was, kind) {
  const p = st.pending;
  if (p && p !== was) {
    const run = p.run, cancel = p.onCancel;
    p.hands = true;
    p.run = async (how) => { await run(how); wake.done(how === 'wait' ? 'sent' : 'confirmed', p.to || ''); };
    p.onCancel = () => { cancel?.(); wake.done('cancelled'); };
    return;
  }
  wake.done(wake.outcome || (kind === 'stop' ? 'stopped' : 'confirmed'), wake.to || '');
}
// Compare only (#1228): what the wake would have done is read back and logged, and never done.
function compareOnly(c, r, text, wake) {
  const local = r.via === 'local' && c.kind !== 'answer' && c.kind !== 'deskSay';
  const t = local ? { target: null, text } : whereTo(c.kind === 'answer' ? `Q${c.n} ${c.text}` : c.kind === 'deskSay' ? c.text : r.text || text);
  if (!t.text) { wake.done('empty'); return; }
  const rb = compareReadback({ title: t.target?.title, text: t.text, local, computer: wake.computer, many: wake.many, method: wake.method });
  dropPending()?.onCancel?.();
  const p = st.pending = { about: rb.about, hands: true, at: Date.now() };
  let over = false;
  const fin = (out) => { if (!over) { over = true; wake.done(out); } };
  p.run = () => { fin('confirmed'); line({ about: 'Noted: that was you. Nothing was sent (compare only).' }); speak(['Noted.'], { force: true }); };
  p.onCancel = () => fin('cancelled');
  line({ heard: text, about: rb.about, confirm: true });
  speak([rb.say], { tag: p, force: true });
  // Once it is said, and after a pause no one speaks in, it is over; held for more than 20 s, it gives up.
  const due = () => {
    if (st.pending !== p) return;
    if (stillSaying(p) || st.rec || working() || handsBusy()) {
      if (Date.now() - p.at > HOLD_MAX_MS) { dropPending(); fin('none'); return; }
      p.timer = setTimeout(due, 300); return;
    }
    if (!p.said) { p.said = true; p.timer = setTimeout(due, PAUSE_MS); return; }
    dropPending(); fin('none'); line({ about: 'Compare only: nothing was sent.' });
  };
  p.timer = setTimeout(due, 300);
}
const titleOf = (s) => s?.title || 'Untitled';
const deskItems = () => page.desks().map((d) => ({ id: d.id, label: d.name, groups: d.groups || [] }));
function findSession(name) {
  const here = page.sessions(), all = page.sessions(true);
  return bestMatch(name, here.map((s) => ({ id: s.id, label: titleOf(s), desk: s.client })))
    || bestMatch(name, all.map((s) => ({ id: s.id, label: titleOf(s), desk: s.client })));
}
// Where a new session goes: { desk, group } matched from spoken names, or { why } when one is not found.
function newWhere(deskName, groupName) {
  const desks = deskItems();
  let desk = deskName ? bestMatch(deskName, desks) : desks.find((d) => d.id === page.deskId()) || null;
  // a group named with no desk (#1371): this desk's, else the desk that has a group by that name
  if (!deskName && groupName && !bestMatch(groupName, (desk?.groups || []).map((g) => ({ id: g.id, label: g.name })))) {
    const other = desks.map((d) => ({ d, g: bestMatch(groupName, d.groups.map((g) => ({ id: g.id, label: g.name })), SURE) })).filter((x) => x.g).sort((a, b) => b.g.score - a.g.score)[0];
    if (other) desk = other.d;
  }
  if (deskName && !desk) return { why: `No desk called "${deskName}".` };
  const groups = (desk?.groups || []).map((g) => ({ id: g.id, label: g.name }));
  const group = groupName ? bestMatch(groupName, groups) : null;
  if (groupName && !group) return { why: `No group called "${groupName}" on the ${desk?.label || page.deskName()} desk.` };
  return { desk, group };
}
async function startNew({ desk, group }, title, message) {
  await page.startDraft({ desk: desk?.id, group: group?.id, title });
  if (!message) return '';
  await page.send(message);
  return page.current() ? '' : 'The new session did not start.';
}
// A spoken name that fits this well keeps "open X" or "go to the X desk" a command even when it is long.
const SURE = 0.8;
function known(c) {
  if (c.kind === 'open') return (findSession(c.name)?.score || 0) >= SURE;
  if (c.kind === 'desk') return (bestMatch(c.name, deskItems())?.score || 0) >= SURE;
  if (c.kind === 'archive') return (findSession(c.name)?.score || 0) >= SURE; // "close <a session's name>"
  if (c.kind === 'new') { // the desk and group it names fit well (#1371)
    const d = c.desk ? bestMatch(c.desk, deskItems()) : deskItems().find((x) => x.id === page.deskId());
    return (!c.desk || d?.score >= SURE) && (!c.group || (bestMatch(c.group, (d?.groups || []).map((g) => ({ id: g.id, label: g.name })))?.score || 0) >= SURE);
  }
  return false;
}
// Something that waits on a spoken yes (or send) or cancel, shown in the talk line and read back.
// yes: its button's words ("Do all 3", #1470); doing: what the talk line says once it is done.
function confirm(text, about, run, say, { yes = 'Yes', doing = '' } = {}) { dropPending()?.onCancel?.(); const p = st.pending = { about, run, at: Date.now(), yes, doing }; line({ heard: text, about, confirm: true, yes }); speak([say || about], { tag: p }); }
// A message's read-back still being said, or waiting to be (the tag speak() put on it), or cut off by the key.
const stillSaying = (p) => st.playing?.item?.tag === p || (st.q.cur?.tag === p && st.q.cur.i < st.q.cur.parts.length) || st.q.waiting.some((w) => w.tag === p);
const cutShort = (p) => !!p?.readBack && (p.cut || stillSaying(p));
function showTip() { if (st.listen) { $('talkTip').hidden = false; $('talkLine').hidden = false; } speak([READBACK_TIP]); }
// What waits is dropped: its pause (#1190) ends with it.
function dropPending() { const p = st.pending; st.pending = null; if (p?.timer) clearTimeout(p.timer); return p; }
// A message for a session (t: { id, title, desk }), read back as "When I speak a message" says (#1190): sent at once;
// sent after a pause unless cancelled; or waiting on send or cancel, read back not at all, its start, or whole. For the
// open session it waits in the typing box; for another (the one just read aloud, #1364) it waits in the talk line only.
const HOLD_MAX_MS = 20000; // a pause held this long (a television that never pauses) gives up rather than send
// mode: a read-back other than the setting's ('all' for words asking for something always the person's, #1470).
async function deliver(text, msg, t, mode = '') {
  const here = t.id === page.current()?.id, title = t.title || 'Untitled';
  const r = readback(mode || settings().readback, title, msg);
  // a wake says this computer's name first when another Docket listens in the room (#1228), and logs where it went
  if (st.wake) { r.say = fromComputer(r.say, st.wake); st.wake.to = title; if (r.send) st.wake.outcome = 'sent'; }
  const put = () => { talkAbout({ id: t.id, at: Date.now() }); return here ? page.send(msg) : page.sendTo(t, msg); }; // its reply is read next (#1645)
  const run = async () => {
    if (here && page.box() === msg) page.box('');
    try { await put(); line({ about: `Sent to ${title}.` }); } catch (err) { line({ about: `Not sent: ${err.message}`, kind: 'bad' }); }
  };
  if (r.send) { try { await put(); } catch (err) { line({ heard: text, about: `Not sent: ${err.message}`, kind: 'bad' }); return; } line({ heard: text, about: r.about }); speak([r.say]); return; }
  if (here) page.box(msg);
  confirm(text, r.about, run, r.say);
  const p = st.pending; p.filled = msg; p.readBack = true; p.boxed = here; p.to = title;
  if (r.pause) pauseThen(p);
}
// Held while the read-back is said, the user is speaking or what they said is still being worked out: it may be
// "cancel". Then it is done. A box changed by hand in the meantime is left alone.
function pauseThen(p) {
  const due = () => {
    if (st.pending !== p) return;
    if (stillSaying(p) || st.rec || working() || handsBusy()) {
      if (Date.now() - p.at > HOLD_MAX_MS) { dropPending()?.onCancel?.(); line({ about: 'Not sent: could not hear a pause to send it in.', kind: 'bad' }); return; }
      p.timer = setTimeout(due, 300); return;
    }
    dropPending();
    if (p.boxed && page.box() !== p.filled) { p.onCancel?.(); line({ about: 'Not sent: the typing box changed.' }); return; }
    p.run('wait');
  };
  p.due = due; p.timer = setTimeout(due, PAUSE_MS);
}
// Where a spoken message goes (#1364): a session it names ("tell relay fix ..."), else the session we're talking about
// (the last line read aloud, for a few minutes, whichever session is open since: #1645), else the open one.
// talk-wake.mjs chooseTarget.
function whereTo(msg) {
  const cur = page.current(), sessions = page.sessions(true).map((s) => ({ id: s.id, title: titleOf(s), desk: s.client }));
  return chooseTarget(msg, { lastAsked: recentAsked(st.lastAsked), current: cur && { id: cur.id, title: titleOf(cur), desk: cur.client || page.deskId() }, sessions });
}
// What was said, for the session whereTo picks (deliver). With none it starts a new session on this desk, in the group
// the draft has picked, after a yes.
async function message(msg, text) {
  const t = whereTo(msg), said = msg.replace(/[.!?]+$/, '');
  if (!t.target) {
    const g = page.draftGroup(), where = `${page.deskName()}${g ? `, group ${g.name}` : ''}`;
    return confirm(text, `New session in ${where}: "${msg}"? Say yes or cancel.`, async () => {
      const why = await startNew({ desk: null, group: g }, '', msg);
      line({ about: why || `Started a new session in ${where}.`, kind: why ? 'bad' : '' });
    }, `New session in ${where}: ${said}?`);
  }
  if (!t.text) return miss(text, `Nothing to send to ${t.target.title}.`);
  return deliver(text, t.text, t.target);
}
// The sessions a spoken name may mean, this desk's first (so they win a tie), as { id, title, desk }.
function sessionList() {
  const here = page.sessions(), ids = new Set(here.map((s) => s.id));
  return [...here, ...page.sessions(true).filter((s) => !ids.has(s.id))].map((s) => ({ id: s.id, title: titleOf(s), desk: s.client }));
}
// "What's the question?" (#1497): the open question of the session in the latest line read aloud, word for word with
// its options (else the one just asked about, else the open session's, else the only one); "the second question"
// counts in Talk's order, which is kept for the next answer. A session waiting on a question Docket has no words for
// is said once, with an offer to open it. Answered questions are not open (the page's asks, index.html talkAsks).
function readQuestion(c, text) {
  const waiting = waitingNow(), list = questionsNow(waiting), all = sessionList(), cur = page.current();
  const title = (id) => all.find((s) => s.id === id)?.title || 'Untitled', of = (id) => list.find((a) => a.id === id);
  const say = (words) => { words = words.filter(Boolean); line({ heard: text, about: words.join(' ') }); speak(words); };
  st.qOrder = { ids: list.map((a) => a.id), at: Date.now() };
  const read = (a) => { talkAbout({ id: a.id, at: Date.now() }); say(questionWords(title(a.id), a.questions)); };
  const noWords = (id) => {
    const t = title(id).replace(/[.!?]+$/, '');
    return confirm(text, `Docket doesn't have the words of ${t}'s question here. Open it? Say yes or cancel.`, async () => { const s = all.find((x) => x.id === id); await page.open(id, s?.desk); line({ about: `Opened ${t}.` }); },
      `Docket doesn't have the words of ${sayTitle(t)}'s question here. Open it?`);
  };
  if (c.nth) {
    const a = list[c.nth - 1];
    if (a) return read(a);
    return say([list.length ? `There ${list.length === 1 ? 'is one open question' : `are ${list.length} open questions`}.` : 'No open questions.']);
  }
  const asksQ = (id) => waiting.some((w) => w.id === id && w.why === 'question');
  const last = st.readLines.at(-1), recent = last && Date.now() - (last.at || 0) < Q_KEEP_MS ? last : null;
  for (const id of [recent?.session, ...(recent?.others || []), askedId(), cur?.id].filter(Boolean)) {
    if (of(id)) return read(of(id));
    if (asksQ(id)) return noWords(id);
  }
  if (list.length === 1) return read(list[0]);
  const blind = waiting.filter((w) => w.why === 'question' && !of(w.id));
  if (!list.length) return blind.length === 1 ? noWords(blind[0].id) : say([blind.length ? `${blind.length} sessions wait on questions Docket has no words for here: ${blind.map((w) => title(w.id).replace(/[.!?]+$/, '')).join(', ')}. Open one to read it.` : 'No open questions.']);
  const n = ['first', 'second', 'third', 'fourth', 'fifth'];
  say([`${list.length} sessions have questions: ${list.slice(0, 5).map((a, i) => `the ${n[i]}, ${title(a.id).replace(/[.!?]+$/, '')}`).join('; ')}.`,
    'Say the first question, or the second.', blind.length ? `Docket doesn't have the words of ${blind.length === 1 ? `${title(blind[0].id).replace(/[.!?]+$/, '')}'s question` : `${blind.length} more`} here.` : '']);
}
const askedId = () => recentAsked(st.lastAsked)?.id || null;
// What we're talking about changes (#1645): the band shows it ("Talking about: Relay fix") until it ends. null: none.
function talkAbout(a) {
  st.lastAsked = a;
  drawAbout();
}
function drawAbout() {
  clearTimeout(st.aboutT);
  const a = recentAsked(st.lastAsked), s = a && page.sessions(true).find((x) => x.id === a.id);
  const t = s ? `Talking about: ${titleOf(s)}` : '';
  for (const el of document.querySelectorAll?.('.tb-about') || []) { el.textContent = t; el.hidden = !t; }
  if (a) { st.aboutT = setTimeout(drawAbout, Math.max(1000, a.at + ASKED_MS - Date.now() + 50)); st.aboutT?.unref?.(); } // gone once it ends
}

async function act(c, text) {
  const cur = page.current();
  const ask = (about, run, say) => confirm(text, about, run, say);
  switch (c.kind) {
    case 'yes': {
      const cut = cutShort(st.pending), p = dropPending(); if (!p) return; line({ heard: text, about: p.doing ? `${p.doing}.` : `Doing it: ${p.about.replace(/\? Say .*$|\. Say cancel .*$/, '').replace(/ in \d+ s:/, ':')}` }); await p.run();
      if (cut) showTip(); return;
    }
    case 'cancel': {
      const cut = cutShort(st.pending), p = dropPending();
      p?.onCancel?.(); // a hands-free read-back (#1228): logged as cancelled
      if (p?.boxed && page.box() === p.filled) page.box('');
      line({ heard: text, about: p ? 'Cancelled.' : 'Nothing to cancel.', tip: cut }); speak([p ? 'Cancelled.' : 'Nothing to cancel.', cut && READBACK_TIP], { force: !!p?.hands }); return;
    }
    case 'stop': stopSpeaking(); line({ heard: text, about: 'Stopped reading.' }); return;
    case 'readBack': { // what was heard, or the message waiting on send (#1190); a pause starts again so it can be cancelled
      const p = st.pending;
      if (p?.filled) {
        if (p.timer) { clearTimeout(p.timer); p.timer = setTimeout(p.due, PAUSE_MS); }
        line({ heard: text, about: `Waiting to send: "${p.filled}". Say send or cancel.`, confirm: true }); speak([p.filled], { tag: p }); return;
      }
      const was = st.lastHeard && !isNoise(st.lastHeard) ? st.lastHeard : '';
      line({ heard: text, about: was ? `Heard: "${was}"` : 'Nothing heard yet.' }); speak([was ? `I heard: ${was}` : 'Nothing heard yet.']); return;
    }
    case 'unread': return readUnread(text);
    case 'question': return readQuestion(c, text);
    case 'desk': {
      const m = bestMatch(c.name, deskItems());
      if (!m) return miss(text, `No desk called "${c.name}".`);
      page.selectDesk(m.id); line({ heard: text, about: `Went to the ${m.label} desk.` }); return;
    }
    case 'open': {
      const m = findSession(c.name);
      if (!m) return miss(text, `No session matches "${c.name}".`);
      await page.open(m.id, m.desk);
      line({ heard: text, about: `Opened ${m.label}.${m.close ? ` (${m.close.label} was close too.)` : ''}` });
      speak([sayTitle(m.label)]); return;
    }
    case 'next': {
      const { session: s } = page.nextWaiting();
      if (!s) { const say = 'Nothing is waiting on you.'; line({ heard: text, about: say }); speak([say]); return; }
      await page.open(s.id, s.client); line({ heard: text, about: `Opened ${titleOf(s)}, waiting on you.` }); speak([`${sayTitle(titleOf(s))}.`]); return;
    }
    case 'scroll': page.scrollPages(c.dir); line({ heard: text, about: `Scrolled ${c.dir}.` }); return;
    case 'read': { // "read relay fix" (#1672): that session's reply, open or not
      if (!c.name) return readReply(true);
      const m = findSession(c.name);
      if (!m) return miss(text, `No session matches "${c.name}".`);
      return readSession({ id: m.id, title: m.label, desk: m.desk }, text);
    }
    case 'repeat': { // the last status announcement again, chime included (#1374)
      if (st.level === 'off') { line({ heard: text, about: OFF_HINT }); return; }
      const n = st.lastNews;
      if (!n) { line({ heard: text, about: 'Nothing to repeat.' }); speak(['Nothing to repeat.']); return; }
      line({ heard: text, about: `Again: "${plainText(n.parts)}"` }); speak(n.parts, { source: n.source, pa: true }); return;
    }
    case 'more': { // the updates a fold held (#1161), or the rest of what was read
      if (st.level === 'off') { line({ heard: text, about: OFF_HINT }); return; } // a reply needs Read aloud up
      const folded = st.reading?.folded || [];
      if (folded.length) { st.reading = null; line({ heard: text, about: `Reading ${folded.length} updates.` }); for (const it of folded) speak(it.shownParts || it.parts, { source: it.source }); return; }
      const rest = st.reading?.rest || [];
      if (!rest.length) { line({ heard: text, about: 'Nothing more to read.' }); speak(['That is all.']); return; }
      const { part, left } = nextPart(rest); // a part at a time, never a whole long reply (#1672)
      st.reading.rest = left; line({ heard: text, about: left.length ? 'Reading more.' : 'Reading the rest.' }); speak([...part, left.length ? 'Say more for the rest.' : ''], { source: st.reading.source }); return;
    }
    case 'answer': { // to the session just read aloud, as a message is (#1364)
      const t = whereTo(`Q${c.n} ${c.text}`);
      if (!t.target) return miss(text, 'Open a session first.');
      return deliver(text, t.text, t.target);
    }
    case 'send': {
      const box = page.box().trim();
      if (!cur || !box) { line({ heard: text, about: 'Nothing to send.' }); speak(['Nothing to send.']); return; }
      page.box(''); await page.send(box); line({ heard: text, about: `Sent to ${titleOf(cur)}.` }); return; // "send" is the yes
    }
    case 'merge': { // any session waiting on a merge, not just the open one (#1364): talk-grammar's mergeTarget says which
      const all = page.sessions(true), row = (s, pr) => ({ id: s.id, title: titleOf(s), desk: s.client, pr });
      const waiting = all.map((s) => row(s, page.needOf(s.id).pr)).filter((s) => s.pr);
      const owners = c.n ? all.filter((s) => page.ownsPr?.(s.id, c.n)).map((s) => row(s, c.n)) : []; // whatever its turn said (#1493)
      const m = mergeTarget(c, { waiting, owners, asked: askedId(), open: cur?.id });
      if (!m.target) return miss(text, m.why);
      const t = m.target, how = page.mergeState(t.id, t.pr), title = t.title.replace(/[.!?]+$/, ''), first = mergeFirst(how);
      if (first) {
        const has = how === 'conflict' ? 'has a conflict' : 'has failing checks';
        return ask(`#${t.pr} ${has}. Send merge to ${title}? ${first[0].toUpperCase()}${first.slice(1)}. Say yes or cancel.`, async () => {
          try { await page.sendTo(t, 'merge'); line({ about: `Sent merge to ${title}: ${first}.` }); speak([`Sent merge to ${sayTitle(title)}: ${first}.`]); }
          catch (err) { line({ about: `Not sent: ${err.message}`, kind: 'bad' }); speak([`Not sent: ${err.message}`]); }
        }, `Pull request ${t.pr} ${has}. Send merge to ${title}? ${first}.`);
      }
      if (how !== 'ok' && how !== 'pending') return miss(text, mergeWhy(how, t.pr));
      const wait = how === 'pending' ? ' Its checks are still running: it merges once they pass.' : '';
      return ask(`Merge #${t.pr} in ${title}?${wait} Say yes or cancel.`, async () => {
        try { await page.mergeIn(t, t.pr); line({ about: `Sent merge to ${title}.` }); }
        catch (err) { line({ about: `Not merged: ${err.message}`, kind: 'bad' }); speak([`Not merged: ${err.message}`]); }
      }, `Merge pull request ${t.pr} in ${title}?${wait}`);
    }
    case 'interrupt': { // the session named (#1371), else the one just read aloud if it is working, else the open one
      const asked = askedId(), works = (id) => !!id && page.isWorking(id);
      const m = c.name || c.id ? sessionTarget(c, { sessions: sessionList(), asked, open: cur?.id })
        : sessionTarget({}, { sessions: sessionList(), asked: works(asked) ? asked : null, open: cur?.id });
      if (!m.target) return miss(text, m.why);
      const t = m.target;
      if (!works(t.id)) return miss(text, `${t.title} is not working.`);
      return ask(`Stop ${t.title}? Say yes or cancel.`, async () => { await page.interrupt(t.id, t.desk); line({ about: `Stopped ${t.title}.` }); }, `Stop ${t.title}?`);
    }
    case 'archive': { // the session named (#1371), else the one just read aloud, else the open one; never sent as text
      const m = sessionTarget(c, { sessions: sessionList(), asked: askedId(), open: cur?.id });
      if (!m.target) return miss(text, m.why);
      const t = m.target;
      return ask(`Archive ${t.title}? Say yes or cancel.`, async () => { await page.archive(t.id); line({ about: `Archived ${t.title}.` }); }, `Archive ${t.title}?`);
    }
    case 'deskSay': { // "Contoso, <message>" (#1371): the session just read aloud on that desk, else a new session there
      const d = bestMatch(c.desk, deskItems());
      if (!d) return miss(text, `No desk called "${c.desk}".`);
      const a = askedId() && page.sessions(true).find((s) => s.id === askedId() && s.client === d.id);
      if (a) return deliver(text, c.text, { id: a.id, title: titleOf(a), desk: a.client });
      await page.startDraft({ desk: d.id, text: c.text });
      confirm(text, `New session in ${d.label}: "${c.text}"? Say yes or cancel.`, async () => {
        const msg = page.box().trim() || c.text;
        page.box(''); await page.send(msg);
        line({ about: page.current() ? `Started a new session in ${d.label}.` : 'The new session did not start.', kind: page.current() ? '' : 'bad' });
      }, `New session in ${d.label}: ${c.text.replace(/[.!?]+$/, '')}?`);
      Object.assign(st.pending, { filled: c.text, boxed: true });
      return;
    }
    case 'new': { // with its first message when one was said (#1371)
      const w = newWhere(c.desk, c.group);
      if (w.why) return miss(text, w.why);
      const where = `${w.desk?.label || page.deskName()}${w.group ? `, group ${w.group.label}` : ''}`;
      const called = c.title ? ` called "${c.title}"` : '', first = c.text ? `: "${c.text}"` : '';
      return ask(`New session in ${where}${called}${first}? Say yes or cancel.`, async () => {
        const why = await startNew(w, c.title, c.text);
        line({ about: why || (c.text ? `Started a new session in ${where}.` : 'New session ready: say "tell it" and what to do, or type it.'), kind: why ? 'bad' : '' });
      }, `New session in ${where}${called}${c.text ? `: ${c.text.replace(/[.!?]+$/, '')}` : ''}?`);
    }
    default: return miss(text);
  }
}
// sendAs: offer "Send as message" even with a reason (the interpreter's "didn't understand", #1365).
function miss(text, why = '', sendAs = false) {
  if (st.quietMiss) { st.missed = why || 'no match'; return; } // the interpreter tries it next (actOrAsk)
  if (st.wake) st.wake.outcome = 'none';
  line({ heard: text, about: why || "Didn't catch a command.", sendAs: (sendAs || !why) && !!page.current() });
  if (why) speak([why]);
}

// ---------- reading aloud ----------
// Read aloud (talk:read) reads the open session's replies when a turn ends, and talk's own prompts. A prompt is spoken
// only in answer to words heard through this tab's microphone in the last few seconds: never for text given to heard()
// by code or a test, and never on its own. Everything said, or that would have been, is kept in st.said to check.
const MIC_WINDOW = 10000;

// The natural voice (#1147): Kokoro in its own worker, loaded only while Read aloud is above Off (or a sample asks
// for it) and dropped when it is not wanted. Until it is ready, or when it fails, this computer's own voice reads.
function voiceWorker() {
  const t = st.tts;
  if (t.worker) return t.worker;
  t.worker = new Worker(new URL('./talk-voice-worker.mjs', import.meta.url), { type: 'module' });
  t.worker.onmessage = ({ data }) => {
    if (data.t === 'progress') { t.loaded = data.loaded; t.total = data.total; ringSoon(); drawVoiceNote(); drawRing(); }
    else if (data.t === 'ready') { Object.assign(t, { ready: true, device: data.device, gpuFailed: data.gpuFailed || '', pace: data.pace, ms: data.ms, bytes: data.bytes }); t.loadDone?.(); drawVoiceNote(); drawRing(); }
    else if (data.t === 'audio') { t.wants.get(data.id)?.ok(data); t.wants.delete(data.id); }
    else if (data.t === 'error') {
      if (data.id == null) { t.loadFail?.(new Error(data.error)); return; }
      t.wants.get(data.id)?.no(new Error(data.error)); t.wants.delete(data.id);
    }
  };
  // An error the worker did not catch (#1411): what it was making fails, so the queue goes on, and the next load
  // starts a new worker; this computer's own voice reads meanwhile.
  t.worker.onerror = (e) => {
    const err = new Error(e.message || 'the natural voice stopped');
    try { t.worker?.terminate(); } catch {}
    for (const w of t.wants.values()) w.no(err);
    t.wants.clear(); t.ahead = null;
    Object.assign(t, { worker: null, loadP: null, ready: false });
    t.loadFail?.(err);
  };
  return t.worker;
}
// Loading it on purpose (wanted, a sample, Resume) ends a pause (talk:voicePaused, below).
export function loadVoice() {
  const t = st.tts;
  if (get('voicePaused', false) !== false) set('voicePaused', false);
  if (t.loadP && !t.failed) return t.loadP; // a failed load is tried again the next time it is wanted
  Object.assign(t, { ready: false, failed: '', loaded: 0, total: 0, dlAt: 0, ring: false });
  t.loadP = new Promise((ok, no) => { t.loadDone = ok; t.loadFail = (e) => { t.failed = e.message; drawVoiceNote(); drawRing(); no(e); }; });
  t.loadP.catch(() => {});
  voiceWorker().postMessage({ t: 'load', device: settings().device });
  drawVoiceNote();
  return t.loadP;
}
// A worker that stopped answering (#1411): dropped without stopping the queue, and loaded again if still wanted.
function restartVoice() {
  const t = st.tts;
  try { t.worker?.terminate(); } catch {}
  Object.assign(t, { worker: null, loadP: null, ready: false, ahead: null });
  wantVoice();
}
function unloadVoice() {
  const t = st.tts;
  if (!t.worker) return;
  stopSpeaking(); t.worker.terminate();
  Object.assign(t, { worker: null, loadP: null, ready: false, failed: '', loaded: 0, total: 0, dlAt: 0, ring: false });
  drawVoiceNote(); drawRing();
}
// Wanted while Read aloud is above Off here with a natural voice picked, and its download not paused; the menu's
// samples also load it while it is open. At Off nothing is spoken but the samples.
function wantVoice() {
  if (st.level !== 'off' && st.locked && isKokoro(settings().voice) && get('voicePaused', false) === false) loadVoice();
  else if ($('talkMenu')?.hidden !== false) unloadVoice();
}
// The voice, picked on the setup card (#1164): the natural voice (the one picked before, or the first), or this
// computer's own: the one it would read with, or 'system' when the browser lists none (any name that is not a natural
// voice's reads with this computer's own).
// kind: 'natural', 'system', or the name of an online voice (#1817).
const systemVoiceId = () => (window.speechSynthesis && voice('')?.name) || 'system';
export function chooseVoice(kind) {
  set('voice', kind === 'natural' ? (isKokoro(get('voice', '')) ? get('voice', '') : KOKORO[0][0]) : kind === 'system' ? systemVoiceId() : kind);
  wantVoice(); drawMenu();
}
// ▶ on the card's This computer's voice, or its online voice (name): a live sample, through the queue like the menu's.
export function hearSystem(name) {
  stopSpeaking(); enqueue({ kind: 'asked', parts: [`This is ${name ? 'the online voice' : "this computer's voice"}. Replies will sound like this.`], source: {}, voice: name || systemVoiceId() });
}
// ▶ in Help > Key's Sounds (#1177): a line as Who and why says it, after its PA chime (#1374), in the voice picked (this
// computer's own until the natural one is ready; nothing downloads for it), and the tone between two items. Both play
// at any level, whatever ☰ > Sound says.
export function hearLine() {
  stopSpeaking(); enqueue({ kind: 'asked', parts: ['Relay fix is done.'], source: {}, voice: settings().voice, pa: true, paAsked: true });
}
export const hearTone = () => tone(true);

// ---------- the natural voice's download in the top bar (#1164) ----------
// While it downloads, a ring in the main color with its percent stands in for 🎙▾, in the same place and size, and says
// how far it is when pointed at; pressed, the menu offers Pause and Cancel above its usual rows. Done, it turns back into
// 🎙▾ with one soft pulse; failed, 🎙▾ comes back and the menu's voice line says why. This computer's voice reads
// meanwhile. A load that finishes within RING_WAIT (the browser kept the files) never shows it. Pause stops the
// download and keeps the share done in talk:voicePaused (false when not paused), so the ring stays, paused, after a
// reload; Resume picks up again (files finished before are not fetched again). Cancel stops it and reads with this
// computer's voice.
const RING_WAIT = 600;
const expectBytes = () => VOICE_MB[settings().device === 'wasm' || !navigator.gpu ? 'wasm' : 'webgpu'] * 1e6;
function ringSoon() {
  const t = st.tts, p = t.loadP;
  if (t.dlAt || t.loaded >= t.total) return;
  t.dlAt = Date.now();
  setTimeout(() => { if (t.loadP === p && !t.ready && !t.failed && t.loaded < t.total) { t.ring = true; drawRing(); } }, RING_WAIT);
}
function ringText() {
  const t = st.tts, paused = get('voicePaused', false), all = Math.max(t.total, expectBytes()), mb = (b) => Math.round(b / 1e6);
  const pct = Math.min(99, Math.floor((paused !== false ? paused : t.loaded / all) * 100));
  if (paused !== false) return { pct, paused: true, text: `Natural voice paused at ${pct}% of ${mb(all)} MB. This computer's voice reads meanwhile. Press for Resume or Cancel` };
  return { pct, paused: false, text: t.loaded < t.total ? `Natural voice: ${mb(t.loaded)} of ${mb(all)} MB. This computer's voice reads until it's ready. Press for Pause or Cancel` : "Natural voice: getting it ready. This computer's voice reads until it is. Press for Pause or Cancel" };
}
const ringOn = () => get('voicePaused', false) !== false || (st.tts.ring && !!st.tts.loadP && !st.tts.ready && !st.tts.failed);
const noPress = (text) => text.replace(/ Press for .*$/, '');
function drawRing() {
  const b = $('talkBtn'); if (!b) return;
  const was = b.classList.contains('dl');
  if (!ringOn()) {
    st.tts.ring = false;
    if (!was) return;
    b.classList.remove('dl'); b.style.width = ''; b.setAttribute('aria-label', 'Talk mode'); showButton();
    if (st.tts.ready) { b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse'); b.addEventListener('animationend', () => b.classList.remove('pulse'), { once: true }); }
    drawMenu();
    return;
  }
  const r = ringText(), ring = b.querySelector('.talk-ring');
  if (!was) { if (b.offsetWidth) b.style.width = b.offsetWidth + 'px'; b.classList.add('dl'); drawMenu(); }
  ring.style.setProperty('--p', r.pct); ring.classList.toggle('paused', r.paused); ring.firstElementChild.textContent = r.pct;
  b.title = r.text; b.setAttribute('aria-label', `Natural voice download, ${r.pct}%${r.paused ? ', paused' : ''}`);
  const n = $('tmDlNote'); if (n) n.textContent = noPress(r.text);
}
function pauseVoice() {
  const t = st.tts, f = Math.min(0.99, t.loaded / Math.max(t.total, expectBytes()));
  set('voicePaused', f); unloadVoice(); drawMenu();
}
function resumeVoice() { loadVoice(); st.tts.ring = true; drawRing(); drawMenu(); }
function cancelVoice() { set('voicePaused', false); set('voice', systemVoiceId()); unloadVoice(); drawRing(); drawMenu(); }
// One piece made in the worker: { key, id, p } (p: its { audio, rate, ms }). While a piece plays, the next one of the
// same item is made ahead (t.ahead), so it starts right after; one the queue no longer wants is dropped unmade.
const keyOf = (text, voice) => `${voice}|${settings().rate}|${text}`;
function make(text, voice) {
  const t = st.tts, a = { key: keyOf(text, voice), id: ++t.seq };
  a.p = new Promise((ok, no) => t.wants.set(a.id, { ok, no }));
  a.p.catch(() => {});
  voiceWorker().postMessage({ t: 'say', id: a.id, text, voice, speed: settings().rate });
  return a;
}
function dropAhead() {
  const t = st.tts, a = t.ahead;
  if (!a) return;
  t.ahead = null; t.worker?.postMessage({ t: 'drop', upto: a.id });
  t.wants.get(a.id)?.no(new Error('dropped')); t.wants.delete(a.id);
}
function made(text, voice) {
  const t = st.tts;
  if (t.ahead?.key === keyOf(text, voice)) { const a = t.ahead; t.ahead = null; return a.p; }
  dropAhead();
  return make(text, voice).p;
}
// 'playback': bigger buffers, so the sound does not break up while the next sentence is made on the same processor.
const audioCtx = () => { const t = st.tts; if (!t.ctx) { t.ctx = new AudioContext({ latencyHint: 'playback' }); toSpeaker(t.ctx); } t.ctx.resume?.(); return t.ctx; };
// The hiss that keeps the output awake while reading (#1250, talk-sound.mjs's WAKE): wake() as an item is about to
// be said (it starts the hiss, or keeps it going), sleepSoon() once quiet, and awoke() before each piece's sound waits
// out what is left of the lead-in. Started while the natural voice makes its first piece, it usually costs no time.
// This computer's own voice plays on the default output whatever is picked (#1675), so with a speaker picked, wake(true)
// before it plays a second hiss there, on an AudioContext of its own.
function wake(system = false) {
  const t = st.tts;
  clearTimeout(t.sleepT); t.sleepT = 0;
  t.awake ||= hiss(audioCtx);
  if (system && get('speaker', '')) t.sysAwake ||= hiss(() => (t.sysCtx ||= new AudioContext()));
}
// One output's hiss, on the AudioContext ctxOf() gives: { src, asked, at, ready }. at: when that ran, so the lead-in
// counts from the sound starting, not from asking for it (a new AudioContext can take a few hundred ms); 0 until then.
function hiss(ctxOf) {
  const h = { src: null, asked: performance.now(), at: 0, ready: null };
  let ctx;
  try {
    ctx = ctxOf();
    const src = ctx.createBufferSource(), buf = ctx.createBuffer(1, Math.round(ctx.sampleRate), ctx.sampleRate);
    buf.copyToChannel(wakeNoise(ctx.sampleRate), 0);
    src.buffer = buf; src.loop = true; src.connect(ctx.destination); src.start();
    h.src = src; h.asked = performance.now();
  } catch {}
  if (!h.src || ctx.state === 'running') h.at = h.asked;
  else h.ready = Promise.resolve(ctx.resume?.()).then(() => { if (ctx.state === 'running') h.at ||= performance.now(); }, () => {});
  return h;
}
function sleepSoon() {
  const t = st.tts;
  if (!t.awake || t.sleepT) return;
  t.sleepT = setTimeout(() => {
    t.sleepT = 0;
    for (const h of [t.awake, t.sysAwake]) try { h?.src?.stop(); } catch {}
    t.awake = t.sysAwake = null;
  }, WAKE.tailMs);
}
// system: the piece is this computer's own voice, which also waits for the default output's hiss when one plays.
async function awoke(run, rec, system = false) {
  const t = st.tts, hs = [t.awake, system && t.sysAwake].filter(Boolean);
  const not = hs.filter((h) => !h.at && h.ready); // still starting: up to a second for it, then the lead-in as before
  if (not.length) await Promise.race([Promise.all(not.map((h) => h.ready)), new Promise((ok) => setTimeout(ok, 1000))]);
  const ms = hs.length ? Math.max(...hs.map((h) => leadLeft(h.at || h.asked, performance.now()))) : leadLeft(0, 0);
  if (rec) rec.lead = ms;
  if (ms) await new Promise((ok) => setTimeout(ok, ms));
  return run === st.speakRun;
}
// The output picked in Sound and microphone help (#1226), kept in this browser (talk:speaker): the natural voice's
// AudioContext and the voice sample's Audio element play there, where the browser can (setSinkId); one that is gone
// falls back to the default. This computer's own voice (speechSynthesis) has no such choice: the default output only.
const canPickSpeaker = () => !!(window.AudioContext?.prototype.setSinkId || window.HTMLMediaElement?.prototype.setSinkId);
const speakerOutputs = () => (navigator.mediaDevices?.enumerateDevices ? navigator.mediaDevices.enumerateDevices().then((ds) => ds.filter((d) => d.kind === 'audiooutput'), () => null) : Promise.resolve(null));
export async function toSpeaker(target) {
  if (!target?.setSinkId) return;
  const want = get('speaker', ''), id = want ? sinkFor(want, await speakerOutputs()) : '';
  if ((typeof target.sinkId === 'string' ? target.sinkId : '') === id) return;
  try { await target.setSinkId(id); } catch { if (id) try { await target.setSinkId(''); } catch {} }
}
function playAudio({ audio, rate }, started) {
  const t = st.tts, ctx = audioCtx();
  const buf = ctx.createBuffer(1, audio.length, rate); buf.copyToChannel(audio, 0);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
  return new Promise((ok) => { t.node = src; t.ended = ok; src.onended = () => { t.node = null; t.ended = null; ok(); }; src.start(); started(); });
}
// The page's sound, asked to run (#1411): a browser keeps a page's AudioContext suspended until something on it is
// pressed (a page Docket reloaded for an update, say), and a sound started then never plays or ends. false: still
// silent after a second; the next press on the page lets it play.
async function soundRuns() {
  const t = st.tts, ctx = audioCtx();
  if (ctx.state !== 'running') await Promise.race([ctx.resume?.().catch(() => {}), new Promise((ok) => setTimeout(ok, 1000))]);
  if (ctx.state === 'running') { t.silenced = false; return true; }
  if (!t.silenced) {
    t.silenced = true;
    const wake = () => { removeEventListener('pointerdown', wake, true); removeEventListener('keydown', wake, true); t.ctx?.resume?.().catch(() => {}); };
    addEventListener('pointerdown', wake, true); addEventListener('keydown', wake, true);
    console.warn('Read aloud: the browser is keeping this page silent until something on it is pressed');
    line({ about: 'The browser is keeping Read aloud silent: click anywhere on this page once to let it play sound.', kind: 'bad' });
  }
  return false;
}
// An online voice (#1817) only when it is the one picked and the computer is online; this computer's own otherwise.
function voice(want = settings().voice) {
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => v.name === want && (v.localService || navigator.onLine !== false)) || vs.find((v) => v.localService && v.default && /^en/i.test(v.lang)) || vs.find((v) => v.localService && /^en/i.test(v.lang)) || vs.find((v) => v.localService) || null;
}
function saySystem(text, want, started) {
  const v = voice(want), u = new SpeechSynthesisUtterance(text);
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = settings().rate;
  // An online voice that fails (the service out of reach) says it again in this computer's own.
  const retry = (e) => v && !v.localService && !/interrupted|canceled/.test(e?.error || '');
  return new Promise((ok) => { u.onstart = started; u.onend = () => ok(); u.onerror = (e) => (retry(e) ? saySystem(text, '', started).then(ok) : ok()); speechSynthesis.speak(u); });
}
// Too slow to keep up (the processor alone, where the page gets one thread: ~5 s for each second of speech on a 2026
// laptop), the natural voice would leave long gaps, so this computer's own reads instead. Only there: on the graphics
// card the warm-up's timing still includes compiling (1.1 s measured once, against ~0.45 s for every sentence after).
const tooSlow = () => st.tts.device === 'wasm' && st.tts.pace > 1;
const natural = (want) => isKokoro(want) && st.tts.ready && !tooSlow();
// The engine: one piece, said to its end (the promise settles then). The natural voice when it is ready and quick
// enough, this computer's own otherwise (one utterance a piece, since long ones get cut off in some browsers). One
// function, so another engine can stand in for this one. started(): the piece's sound has begun.
async function sayPiece(text, want, started, first, rec) {
  const run = st.speakRun;
  if (natural(want)) {
    const t0 = performance.now(), a = await made(text, want);
    if (run !== st.speakRun || !await awoke(run, rec)) return;
    if (!await soundRuns()) return 'silent';
    if (first) { st.voiceStats.push({ firstSound: Math.round(performance.now() - t0), make: a.ms, seconds: +(a.audio.length / a.rate).toFixed(2), device: st.tts.device }); if (st.voiceStats.length > 20) st.voiceStats.shift(); }
    const p = playAudio(a, started), up = upcoming(st.q, pauseMs);
    if (up) st.tts.ahead = make(up, want);
    return p;
  }
  if (!window.speechSynthesis) return;
  wake(true);
  if (await awoke(run, rec, true)) return saySystem(text, want, started);
}
// The tone between two items (#1161): two soft notes going up, under 300 ms, made here; none with Sound off in ☰.
// asked: ▶ in Help > Key (#1177), played whatever ☰ > Sound says.
const TONE_MS = 260;
function tone(asked = false) {
  if (!asked && !page.soundOn?.()) return Promise.resolve();
  played({ tone: true, ...(asked && { asked }) });
  try {
    const ctx = audioCtx();
    [587.33, 783.99].forEach((freq, i) => {
      const at = ctx.currentTime + 0.01 + i * 0.11, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.06, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.13);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at); osc.stop(at + 0.14);
    });
  } catch {}
  return new Promise((ok) => setTimeout(ok, TONE_MS));
}
// The PA lead-in before a status announcement (#1374, talk-sound.mjs's PA): "ding-dong", each note ringing out, then a
// pause before the words. On the voice's own AudioContext, so it plays on the output picked and under the wake hiss.
function paChime(asked = false) {
  played({ pa: true, ...(asked && { asked }) });
  try {
    const ctx = audioCtx();
    PA.notes.forEach((freq, i) => {
      const at = ctx.currentTime + 0.02 + i * PA.stepS, gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(PA.level, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + PA.ringS);
      gain.connect(ctx.destination);
      [[1, 1], [2, 0.25], [3, 0.08]].forEach(([h, v]) => { // a bell: the note and two quieter overtones
        const osc = ctx.createOscillator(), g = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq * h; g.gain.value = v;
        osc.connect(g).connect(gain); osc.start(at); osc.stop(at + PA.ringS + 0.02);
      });
    });
  } catch {}
  return new Promise((ok) => setTimeout(ok, paMs()));
}
// What was played, piece by piece, and each tone, for checks (the last 50).
function played(x) { const r = { at: Date.now(), ...x }; st.played.push(r); if (st.played.length > 50) st.played.shift(); return r; }

// The speech queue (#1161, talk-queue.mjs): every item goes in through speak(), and pump() says it a piece at a time,
// asking the queue for the next piece each time one ends, so nothing new cuts off a piece being said. Only Stop and the
// push-to-talk key (stopSpeaking) cut the sound at once.
const openId = () => page.current()?.id || null;
function enqueue(item) {
  const it = add(st.q, item, { openId: openId() });
  for (const r of item.recs || []) { stamp(r, 'queued'); r.text = plainText(item.parts); if (!it) r.dropWhy = 'locked'; }
  sweep();
  showNow();
  pump();
}
// One computer speaks at a time (#1681, voice-turn.mjs): with computers connected through Remote Desks (page.voiceTurn,
// Docket Labs), each line waits for the turn, which the app asks of the others, and is dropped when another computer
// said it (or is about to: the one used last says a line both have). The turn is renewed while the line is said and
// given back once quiet. An app that does not answer counts as a yes: Read aloud never stalls on it.
const TURN_RENEW_MS = 4000;
const aboutOf = (it) => { if (it.kind === 'asked' || !it.session) return ''; const r = it.recs?.[0]; return `${it.session}:${r?.lineKey || r?.why || it.kind}`; };
async function takeTurn(it, run) {
  const about = aboutOf(it);
  for (;;) {
    let a; try { a = await page.voiceTurn({ about }); } catch { a = null; }
    if (run !== st.speakRun) return null;
    if (a?.drop) { played({ turn: 'drop', who: a.who, about }); return `said on ${a.who}`; }
    if (!a?.wait) break;
    if (st.turn.held) { st.turn.held = false; clearInterval(st.turn.renew); } // handed to a computer waiting since the last line
    if (st.turn.waitFor !== a.who) { st.turn.waitFor = a.who; played({ turn: 'wait', who: a.who, about }); console.info(`Read aloud: waiting for ${a.who} to finish speaking`); }
    await new Promise((ok) => setTimeout(ok, Math.min(Number(a.wait) || 800, 1500) + Math.random() * 300)); // a little apart, so two computers do not ask in step
    if (run !== st.speakRun) return null;
  }
  st.turn.waitFor = '';
  played({ turn: 'go', about });
  if (!st.turn.held) { st.turn.held = true; st.turn.renew = setInterval(() => page.voiceTurn({ renew: true }).catch(() => {}), TURN_RENEW_MS); }
  return '';
}
function giveTurn() {
  if (!st.turn.held) return;
  st.turn.held = false; clearInterval(st.turn.renew);
  page.voiceTurn({ release: true }).catch(() => {});
}
async function pump() {
  if (st.playing) return;
  let n = next(st.q, { openId: openId() });
  if (n && n.item.i === 1 && page.voiceTurn) { // a new line: the turn first
    const run = st.speakRun;
    st.playing = n;
    const no = await takeTurn(n.item, run);
    if (no === null) return; // stopped or skipped meanwhile
    st.playing = null;
    if (no) { for (const r of n.item.recs || []) r.dropWhy ||= no; skip(st.q); sweep(); pump(); return; }
  }
  n = fresh(n);
  if (n?.item.folded) for (const f of n.item.folded) for (const r of f.recs || []) r.dropWhy = 'folded';
  sweep();
  if (!n) { sleepSoon(); giveTurn(); if (st.speaking) speaking(null); return; }
  const run = st.speakRun, it = n.item, want = it.voice || settings().voice;
  const src = { ...it.source, line: it.shown || plainText(it.parts) }; // the whole line as written, for the talk band (#1576, #1612)
  st.playing = n;
  wake(!natural(want));
  if (it.folded) st.reading = { folded: it.folded };
  try {
    if (it.pa && it.i === 1 && (it.paAsked || page.soundOn?.())) { // a status announcement: the PA chime in place of the tone (#1374)
      speaking(src);
      if (!await awoke(run)) return;
      await paChime(!!it.paAsked);
    } else if (n.tone) { speaking(src); await tone(); }
    if (run !== st.speakRun) return;
    if (it.pa && it.i === 1 && !it.paAsked) st.lastNews = { parts: it.shownParts || it.parts, source: it.source }; // for "repeat" (#1374)
    const gap = pauseMs(n.text);
    if (gap) { // a pause in the line (#1466), the same silence for either voice
      played({ pause: gap, kind: it.kind });
      await new Promise((ok) => setTimeout(ok, gap));
      if (run === st.speakRun) { st.playing = null; pump(); }
      return;
    }
    const text = n.lead ? `${n.lead} ${n.text}` : n.text;
    const rec = played({ text, kind: it.kind, engine: natural(want) ? 'natural' : 'system' });
    if (it.i === 1 && (it.kind !== 'asked' || it.source?.reply)) talkAbout(talkingAbout(it)); // every line read aloud, done lines too, and a reply read: where a message goes and whose reply is read (#1228, #1364, #1645)
    const read = it.i === 1 && readLineOf(it, plainText(it.parts)); // the interpreter's context (#1365), a line about several sessions too (#1497)
    if (read) { st.readLines.push(read); if (st.readLines.length > 5) st.readLines.shift(); }
    let timer, began = false;
    const end = await Promise.race([
      sayPiece(text, want, () => { if (run !== st.speakRun) return; began = true; speaking({ ...src, sentence: it.shownParts?.[it.i - 1] ?? n.text }); for (const r of it.recs || []) stamp(r, 'started'); }, it.i === 1, rec),
      new Promise((ok) => { timer = setTimeout(ok, pieceMaxMs(text, settings().rate), 'stuck'); }),
    ]);
    clearTimeout(timer);
    if (run === st.speakRun && (end === 'silent' || end === 'stuck')) { // never held for good (#1411): this item goes, the next comes
      const why = end === 'silent' ? 'sound blocked' : 'never finished';
      for (const r of it.recs || []) r.dropWhy ||= why;
      if (end === 'stuck') console.warn(`Read aloud: a piece never finished, going on: ${text}`);
      cutSound(); skip(st.q); sweep();
      if (end === 'stuck' && !began && natural(want)) restartVoice(); // the natural voice never answered: a new worker, this computer's voice meanwhile
      pump();
      return;
    }
  } catch (err) {
    if (run === st.speakRun) { stopSpeaking(); line({ about: `The natural voice failed: ${err.message}`, kind: 'bad' }); }
    return;
  }
  if (run !== st.speakRun) return; // stopped or skipped meanwhile, which reset it
  st.playing = null;
  pump();
}
// A line's sessions looked at again as it comes to the front, before its first piece (#1177, talk-grammar's recheck):
// unchanged, it plays as it was; changed, it is made again from how they are now, or skipped when none is left.
const nowOf = (id) => { const n = page.needOf(id); return { ...n, why: whyOf(n.label), turnWhy: n.turnLabel ? whyOf(n.turnLabel) : undefined }; };
function fresh(n) {
  while (n && n.item.from && n.item.i === 1 && !n.item.checked) {
    const it = n.item, r = recheck(it.from, nowOf);
    it.checked = true;
    const fixes = fixesOn() || it.from.some((x) => x.why === 'signin'); // a sign-in line (#1260) is always looked at again: one signed in to meanwhile is not said late
    for (const d of r.dropped) if (d.item.rec) fixDo(d.item.rec, `drop: ${d.why}`, fixes);
    for (const d of r.redone) if (d.item.rec) fixDo(d.item.rec, `say instead: ${d.why}`, fixes);
    if (!fixes || (!r.changed && !it.stale)) break;
    const parts = r.items.length ? spokenLines(r.items, { level: st.level, detail: detailNow(), ...it.built }).parts : [];
    for (const x of it.from) if (x.rec && !r.items.some((y) => y.rec === x.rec)) x.rec.dropWhy = 'rechecked';
    it.recs = r.items.map((x) => x.rec).filter(Boolean);
    if (!parts.length) { skip(st.q); st.q.talking = n.tone; n = next(st.q, { openId: openId() }); continue; }
    const ids = [...new Set(r.items.map((x) => x.id))], one = r.items[0];
    if (!it.source?.reply) { it.source = ids.length === 1 ? { id: one.id, title: one.title, desk: one.desk } : { title: `${ids.length} sessions` }; it.session = ids.length === 1 ? one.id : null; }
    it.from = r.items; Object.assign(it, pieces(parts)); it.shown = plainText(parts); it.i = 1;
    n = { ...n, text: it.parts[0] };
  }
  return n;
}
// The user acted on these sessions (#1177; the page sees each request, talk-grammar's actedOn): their lines waiting to
// merge and in the queue go at once, and one being said stops after its sentence. act: what they did, for the log.
// signin: they pressed a sign-in card's Sign in or Done (#1260), which drops the lines with the line fixes off too.
export function acted(ids, act = '', signin = false) {
  if (!ids.length) return;
  const said = get('lineSaid', {}) || {};
  if (ids.some((id) => said[id])) { for (const id of ids) delete said[id]; set('lineSaid', said); } // its next line is new (#1622)
  const fixes = fixesOn() || signin;
  for (const r of st.recs) if (ids.includes(r.session)) {
    if (act) actOn(r, act);
    if (r.started == null) { fixDo(r, 'drop: you acted', fixes); if (fixes) r.dropWhy = 'you acted'; } else if (r.ended == null) fixDo(r, 'stop after this sentence: you acted', fixes);
  }
  if (!fixes) return;
  for (const x of st.lines.items) if (ids.includes(x.id) && x.rec) endRec(x.rec, 'you acted');
  st.lines.items = st.lines.items.filter((x) => !ids.includes(x.id));
  for (const id of ids) drop(st.q, id);
  for (const w of st.q.waiting) if (w.recs) w.recs = w.recs.filter((r) => !ids.includes(r.session));
  sweep();
  showNow();
}
// ---------- Read aloud's timing log (#1177, talk-log.mjs) ----------
// A record for each line or reply an event makes, finished when it has been said or is dropped, and then sent to the
// app (data/talk-log.jsonl). One being said when it is cut short counts as said.
function track(item, event) {
  const n = page.needOf(item.id), state = { ...n, viewed: item.id === openId(), ...(item.asked && { asked: item.asked }) };
  const rec = newRecord({ event, session: item.id, title: item.title, why: item.why, state });
  st.recs.add(rec);
  return { ...item, rec };
}
function endRec(rec, dropWhy) {
  if (!rec || !st.recs.has(rec)) return;
  if (dropWhy && rec.started == null) dropRec(rec, dropWhy); else stamp(rec, 'ended');
  if (rec.started != null && rec.why === 'merge' && rec.state?.pr) mergeSaid(rec.session, rec.state.pr);
  if (rec.started != null && rec.lineKey) lineSaid(rec.session, rec.lineKey);
  st.recs.delete(rec);
  page.logTalk?.(logRow(rec));
}
// Records whose item has left the queue: said to the end (or cut after a sentence), or gone without a sound, for the
// reason set when it went (dropWhy), else a newer line about the same session or the session opened (the queue's rules).
function sweep() {
  const inQ = new Set([st.q.cur, st.playing?.item, ...st.q.waiting].flatMap((it) => it?.recs || []));
  for (const r of st.recs) if (r.queued != null && !inQ.has(r)) endRec(r, r.dropWhy || 'replaced');
}
const dropAll = (why) => { for (const r of st.recs) if (r.queued != null && r.started == null) r.dropWhy = why; };
// What is talking, the one place speech starts and ends (#1148): { id, title, desk, reply, sentence } while a session's
// line or reply is spoken (reply: the open session's reply is being read, and sentence is the one being spoken), {}
// for talk mode's own words, null once quiet. The page shows it in the top bar, the session's row and the chat, with
// how many items wait (#1161). The queue calls this as it speaks.
export function speaking(source) {
  const was = st.speaking;
  st.speaking = source && !st.screenLocked ? { ...source, test: !!st.testCopy } : null;
  showNow();
  if (!was && st.speaking) openBand();
  else if (was && !st.speaking) { st.readKept = !$('talkBand').hidden && !!(was.id || was.title); if (st.readKept) st.readAt = Date.now(); drawParts(); drawAgo(); closeSoon(); if (st.recentOpen) setTimeout(drawRecent, 800); }
}
function showNow() { page.speaking?.(st.speaking && { ...st.speaking, waiting: waiting(st.q, { openId: openId() }) }); }
// Whether speak() voices something: this tab holds talk mode, the screen is unlocked (#1173), Read aloud is above Off
// (#1177), a voice can read, and a prompt answers the microphone within MIC_WINDOW.
// force: hands-free's own words (#1228), its read-back above all, said at any level and while the screen is locked.
export const mayVoice = ({ level, prompt, micAgo, locked, screenLocked, canSpeak, force = false }) =>
  locked && canSpeak && (force || (!screenLocked && level !== 'off' && (!prompt || micAgo < MIC_WINDOW)));
// prompt: talk's own words (a confirmation, a reply asked for), held to the microphone rule, and asked for in the
// queue; false for what Read aloud's level says on its own, as kind (need or news). At Off nothing is spoken, prompts
// included (#1177): talk's answers show only in the talk line, and the samples (▶) go to the queue on their own. Label
// numbers are said the way people say them (#1157), a sentence a piece (talk-grammar's sentences(), the first kept
// short so it starts quickly). from, built, recs: a line's sessions, how it was made, and its timing records (#1177).
// pa: a status announcement, which the PA chime starts (#1374).
export function speak(parts, { prompt = true, source = null, kind = 'news', from = null, built = null, recs = null, tag = null, force = false, pa = false } = {}) {
  parts = parts.filter(Boolean);
  if (!parts.length) { for (const r of recs || []) endRec(r, 'quiet'); return; }
  force ||= prompt && !!st.wake; // talk's answers to a hands-free wake (#1371), as its read-back is
  const off = st.level === 'off';
  const ok = mayVoice({ level: st.level, prompt, micAgo: Date.now() - st.micAt, locked: st.locked, screenLocked: st.screenLocked, canSpeak: natural(settings().voice) || !!window.speechSynthesis, force });
  st.said.push({ at: Date.now(), text: plainText(parts), spoken: ok, ...(!ok && (st.screenLocked ? { dropped: 'screen locked' } : off && { dropped: 'read aloud off' })) }); if (st.said.length > 50) st.said.shift();
  if (st.screenLocked && !ok) console.info('Read aloud: dropped while the screen is locked:', plainText(parts));
  if (ok) enqueue({ kind: prompt ? 'asked' : kind, ...pieces(parts), shown: plainText(parts), source, session: source?.id || null, ...(from && { from, built }), ...(recs && { recs }), ...(tag && { tag }), ...(force && { force }), ...(pa && { pa }) });
  else for (const r of recs || []) endRec(r, st.screenLocked ? 'locked' : off ? 'off' : 'no voice');
}
export const said = () => st.said; // what was spoken, or would have been (spoken: false), for checks
// The sound stops at once; what waits is the caller's to keep or empty.
function cutSound() {
  st.speakRun++; st.playing = null;
  if (window.speechSynthesis?.speaking || window.speechSynthesis?.pending) speechSynthesis.cancel();
  const t = st.tts;
  dropAhead();
  if (t.seq) t.worker?.postMessage({ t: 'drop', upto: t.seq });
  for (const w of t.wants.values()) w.no(new Error('dropped'));
  t.wants.clear();
  if (t.node) { t.node.onended = null; try { t.node.stop(); } catch {} t.node = null; t.ended?.(); t.ended = null; }
  sleepSoon();
}
// Stop (the pill or "stop") and the push-to-talk key: everything goes.
export function stopSpeaking(why = 'stopped') {
  dropAll(why); clear(st.q); cutSound(); sweep(); giveTurn();
  if (st.speaking) speaking(null);
}
// The screen locked or unlocked (#1173; the app watches it and tells the page). Locking stops the reading at once and
// empties the queue as Stop does, lines gathering to merge go too, and the queue drops whatever comes in until unlock,
// so nothing is said afterwards. Chimes follow their own rules and are not touched here.
export function setScreenLocked(on) {
  on = !!on;
  if (on === st.screenLocked) return;
  st.screenLocked = on;
  if (on) dropAll('locked');
  lock(st.q, on);
  if (on) {
    if (st.rec) stopRec(false);
    for (const x of st.lines.items) endRec(x.rec, 'locked');
    clearTimeout(st.lines.timer); st.lines = { items: [], timer: null, doneAt: st.lines.doneAt };
    cutSound(); sweep(); speaking(null);
  }
  console.info(on ? 'Read aloud: the screen locked; reading stopped and the queue emptied' : 'Read aloud: the screen unlocked');
}
// The pill's "+N waiting", pressed: on to the next item now.
export function skipSpeaking() {
  cutSound(); skip(st.q); sweep(); pump();
}
const sourceOf = (s, more = {}) => (s ? { id: s.id, title: titleOf(s), desk: s.client || page.deskId(), ...more } : null);
const OFF_HINT = 'Read aloud is off. Turn it up in 🎙▾ to hear replies.';
// How many of a session's replies were read aloud, kept per computer for "catch me up" (#1190): the latest 200 sessions.
function markRead(id, n = page.replies().length) {
  if (!id) return;
  const all = get('readTo', {}) || {}; delete all[id]; all[id] = n;
  const ids = Object.keys(all); for (const k of ids.slice(0, Math.max(0, ids.length - 200))) delete all[k];
  set('readTo', all);
}
// "read unread" / "catch me up": the open session's replies from the first not read aloud through the latest, each cut
// down as a read reply is; "more" carries on.
function readUnread(text) {
  if (st.level === 'off') { line({ heard: text, about: OFF_HINT }); return; }
  const cur = page.current();
  if (!cur) return miss(text, 'Open a session first.');
  const replies = page.replies(), list = unreadReplies(replies, (get('readTo', {}) || {})[cur.id]);
  if (!list.length) { line({ heard: text, about: 'Everything here has been read.' }); speak(['Everything here has been read.']); return; }
  const parts = [`${sayTitle(titleOf(cur)).replace(/[.!?]+$/, '')}. ${list.length === 1 ? 'One reply.' : `${list.length} replies.`}`], rest = [];
  list.forEach((t, i) => {
    const s = speakable(t), label = list.length > 1 ? [`Reply ${i + 1}.`] : [];
    if (!rest.length) { parts.push(...label, ...s.head); rest.push(...s.rest); } else rest.push(...label, ...s.head, ...s.rest);
  });
  const source = sourceOf(cur, { reply: true });
  st.reading = { rest, source };
  markRead(cur.id, replies.length);
  speak([...parts, rest.length ? 'Say more for the rest.' : ''], { source });
  line({ heard: text, about: `Reading ${list.length === 1 ? 'one reply' : `${list.length} replies`} from ${titleOf(cur)}.` });
}
// A session's latest reply, open or not (#1672): the open one's from the page, another's fetched without opening it.
const replyText = async (s) => (s.id === page.current()?.id ? page.lastReply() : (await page.replyOf?.(s.id, s.desk).catch(() => '')) || '');
const noReply = (s, text) => { const say = `${sayTitle(s.title).replace(/[.!?]+$/, '')} has no reply yet.`; line({ heard: text, about: say }); speak([say]); };
// "Read relay fix" (#1672): that session's reply as a read reply is, its first paragraph and questions, then "more"
// a part at a time. s: { id, title, desk }.
async function readSession(s, text) {
  if (st.level === 'off') { line({ heard: text, about: OFF_HINT }); return; }
  if (s.id === page.current()?.id) return readReply(true);
  const reply = await replyText(s);
  if (!reply) return noReply(s, text);
  const { head, rest } = speakable(reply), source = { id: s.id, title: s.title, desk: s.desk, reply: true };
  st.reading = { rest, source };
  speak([`${sayTitle(s.title).replace(/[.!?]+$/, '')}.`, ...head, rest.length ? 'Say more for the rest.' : ''], { source });
  line({ heard: text, about: `Reading ${s.title}.` });
}
// "What did the T3 comparison say?" (#1672): a quick model answers from the session's latest reply (talk-interpret's
// askPrompt), in a sentence or two said aloud. The session is never opened, woken or sent anything.
async function askAbout(s, question, text) {
  line({ heard: text, about: `Asking about ${s.title}…` });
  const reply = await replyText(s);
  if (!reply) return noReply(s, text);
  let r;
  try { r = await page.askAbout({ title: s.title, question, reply }); }
  catch (err) { page.logTalk?.(listenRow({ heard: text, action: 'ask failed', target: s.title, why: err.message })); return miss(text, `Could not ask about ${s.title}: ${err.message}`); }
  const say = String(r?.text || '').trim() || 'It does not say.';
  page.logTalk?.(listenRow({ heard: text, action: `answered: ${say}`, target: s.title, ms: r?.ms }));
  line({ heard: text, about: say });
  speak([say], { source: { id: s.id, title: s.title, desk: s.desk, reply: true } });
}
function readReply(asked) {
  if (asked && st.level === 'off') { line({ about: OFF_HINT }); return; }
  const cur = page.current(), text = page.lastReply();
  if (!text) { if (asked) { line({ about: 'No reply to read yet.' }); speak(['No reply to read yet.']); } return; }
  const { head, rest } = speakable(text);
  const source = sourceOf(cur, { reply: true });
  st.reading = { rest, source }; markRead(cur?.id);
  speak([`${sayTitle(titleOf(cur)).replace(/[.!?]+$/, '')}.`, ...head, rest.length ? 'Say more for the rest.' : ''], { prompt: asked, source });
  if (asked) line({ about: `Reading ${titleOf(cur)}.` });
}
// ---------- Read aloud's level: lines when a session finishes or needs you (#1148) ----------
// Any unmuted session gets lines (#1337; before, only the open session and the sessions under it). Lines gather for
// the chimes' merge wait and are spoken as one (talk-grammar.mjs spokenLines). A sign-in (#1260) goes at once, with
// what has gathered: the user may sign in within seconds, and the line would then come after it. At level needs a
// "done" line is logged as skipped (level) and goes no further. A session on a remote desk is said only while this page
// shows that desk (#1351): its own computer reads it there. Returns true when the line is gathered to be said with
// Sound on, so its PA chime stands in for the page's attention chime (#1374).
function announce(item) {
  if (!st.locked) { st.recs.delete(item.rec); return; } // another tab speaks, and logs
  if (elsewhere(item.desk, { shown: page.deskId(), remote: (id) => page.remoteDesk?.(id) })) { endRec(item.rec, 'other computer'); return; }
  if (st.level === 'off') { endRec(item.rec, 'off'); return; }
  if (!NEEDS_YOU.includes(item.why) && item.asked !== 'summary' && !(item.head && levelAtLeast(st.level, 'replies')) && !levelAtLeast(st.level, 'done')) { endRec(item.rec, 'level'); return; }
  const hold = item.head ? '' : heldBack(item);
  if (hold) { endRec(item.rec, hold); return; }
  st.lines.items.push(item);
  if (item.why === 'signin') { clearTimeout(st.lines.timer); flushLines(); } else st.lines.timer ||= setTimeout(flushLines, LINE_MERGE_MS);
  return !st.screenLocked && !!page.soundOn?.();
}
// The parent speaks for its children (#1346, talk-grammar's holdBack): the open session's reply is never held back.
function heldBack(item) {
  const n = page.needOf(item.id), p = page.parentOf?.(item.id);
  const key = lineKey(item);
  if (item.rec) item.rec.lineKey = key; // kept once said (endRec)
  return holdBack({ why: item.why, said: n.said, reportTurn: n.reportTurn, kidsWorking: n.kidsWorking, needsText: n.turnNeeds, label: n.turnLabel ?? n.label, parentOpen: !!p && !page.needOf(p).gone, pr: item.pr, mergesSaid: (get('mergeSaid', {}) || {})[item.id] || [], key, lastSaid: (get('lineSaid', {}) || {})[item.id], asked: item.asked });
}
// The last line said for each session (#1622), so the same words are not said again (holdBack's 'said before'); acting
// on the session forgets it. Kept per computer: the latest 200 sessions.
function lineSaid(id, key) {
  const all = get('lineSaid', {}) || {};
  delete all[id]; if (key) all[id] = { key, at: Date.now() };
  const ids = Object.keys(all); for (const k of ids.slice(0, Math.max(0, ids.length - 200))) delete all[k];
  set('lineSaid', all);
}
// A merge ask heard for this pull request: later asks for it are not said again. Kept per computer: the latest 200 sessions.
function mergeSaid(id, pr) {
  const all = get('mergeSaid', {}) || {}, was = all[id] || [];
  if (was.includes(pr)) return;
  delete all[id]; all[id] = [...was, pr].slice(-20);
  const ids = Object.keys(all); for (const k of ids.slice(0, Math.max(0, ids.length - 200))) delete all[k];
  set('mergeSaid', all);
}
// The desks' names for their lines (#1374): with one desk none, so nothing changes.
const deskNames = () => { if (!deskNameOn()) return null; const ds = page.desks?.() || []; return ds.length > 1 ? Object.fromEntries(ds.map((d) => [d.id, d.name])) : null; };
// In the speech queue (#1161) the sessions that need you (a question, a wait, a merge) are one item that cuts in after
// the sentence being said, and the rest (done, reports) another that waits its turn.
function flushLines() {
  if (st.lines.items.some((x) => x.replyP)) { clearTimeout(st.lines.timer); st.lines.timer = setTimeout(flushLines, 300); return; } // a reply still on its way (readsReply)
  const all = st.lines.items, why = new Map();
  for (const x of all) if (x.why) why.set(x.id, x.report ? 'report' : x.why);
  const needs = all.filter((x) => ['signin', 'question', 'merge', 'waiting'].includes(why.get(x.id)));
  let doneAt = st.lines.doneAt;
  st.lines = { items: [], timer: null, doneAt };
  for (const [kind, items] of [['need', needs], ['news', all.filter((x) => !needs.includes(x))]]) {
    if (!items.length) continue;
    const built = { now: Date.now(), doneAt, fixes: fixesOn(), desks: deskNames() }, r = spokenLines(items, { level: st.level, detail: detailNow(), ...built });
    doneAt = st.lines.doneAt = r.doneAt;
    // what is talking: the session whose reply is read, the one session a line is about, or "N sessions"
    const ids = [...new Set(items.map((x) => x.id))], open = levelAtLeast(st.level, 'replies') ? items.find((x) => x.head) : null;
    const one = items.find((x) => x.id === ids[0]);
    const source = open ? { id: open.id, title: open.title, desk: open.desk, reply: true } : ids.length === 1 ? { id: one.id, title: one.title, desk: one.desk } : { title: `${ids.length} sessions` };
    if (r.rest.length) st.reading = { rest: r.rest, source };
    const recs = items.map((x) => x.rec).filter(Boolean);
    for (const x of recs) stamp(x, 'announced');
    speak(r.parts, { prompt: false, source, kind, from: items, built, recs, pa: r.status });
  }
}
// Turns the person started (#1672): a Summary or Deep summary they pressed, a message they sent, typed or spoken. When
// the turn ends its line is never held back (holdBack's asked: not for its sessions still working, not for being the
// session viewed), and a summary says "<title>: summary ready" at any Read aloud level but Off. Kept per computer, so
// the tab that speaks knows: the latest 50, each forgotten when its turn ends or after USER_TURN_MS.
const USER_TURN_MS = 6 * 3600e3;
export function userTurn(id, kind = 'message') {
  if (!id) return;
  const all = get('userTurns', {}) || {}; delete all[id]; all[id] = { kind, at: Date.now() };
  const ids = Object.keys(all); for (const k of ids.slice(0, Math.max(0, ids.length - 50))) delete all[k];
  set('userTurns', all);
}
function takeUserTurn(id) {
  const all = get('userTurns', {}) || {}, t = all[id];
  if (!t) return '';
  delete all[id]; set('userTurns', all);
  return Date.now() - (t.at || 0) < USER_TURN_MS ? t.kind || 'message' : '';
}
// The open session's turn ended: its line when it needs you (turnWhy, #1181: a turn marked done or quiet, or one that
// does not need you, gets none, and "wants to merge" only when it asked to), and from level replies its reply (as Read
// aloud read it before). quiet: the turn ended with report_quiet. A question, a wait or a merge is said though the
// user is looking at it (#1337); with the line fixes on (#1177) a "done" line is not: it gets no chime either (logged as
// dropped: viewed). A turn with nothing to say is logged as dropped (not waiting), with the label the turn declared in
// its state; a muted one as muted.
export function turnEnded(id, { quiet = false } = {}) {
  const cur = page.current();
  if (!st.locked || cur?.id !== id) return;
  const asked = takeUserTurn(id);
  if (st.level === 'off') return;
  const n = page.needOf(id), text = page.lastReply(), reads = readsReply(id) && !!text, fixes = fixesOn();
  let why = turnWhy({ ...n, label: n.turnLabel ?? n.label, needs: n.needsTurn ?? n.needs, quiet }) || (asked ? 'done' : ''), needs = NEEDS_YOU.includes(why); // an open sign-in has its own line (#1260); a turn you started always has one (#1672)
  const status = holdBack({ why, said: n.said, reportTurn: n.reportTurn, kidsWorking: n.kidsWorking, needsText: n.turnNeeds, label: n.turnLabel ?? n.label, asked }); // woken by its children's reports, or its sessions still work: no line, the reply still read (#1346, #1519)
  if (status) why = '';
  const item = track({ id, title: titleOf(cur), desk: cur.client || page.deskId(), why: why || undefined, pr: why === 'merge' ? n.pr : null, prTitle: n.prTitle || undefined, ask: askOf(id), asked: asked || undefined, outcome: (asked && why === 'done' && outcomeLine(n.outcome)) || undefined, ...(reads ? speakable(text) : { head: [], rest: [] }) }, 'turnEnded');
  if (!why && !reads) { endRec(item.rec, status || 'not waiting'); return; }
  if (n.muted) { endRec(item.rec, 'muted'); return; }
  if (why && !needs && !asked) fixDo(item.rec, reads ? 'no status line: session being viewed' : 'skip: session being viewed', fixes);
  if (fixes && !reads && !needs && !asked) { endRec(item.rec, 'viewed'); return; }
  announce(item);
}
// A session's dot settled orange (finished, or needs you): a line for any session but the open one (turnEnded has
// that), by how its turn stands (an open sign-in has its own line, signinNeeded). A muted session or desk is logged as
// skipped (muted), by the tab that speaks only. A session that has had children adds what it found (#1346, newsOf);
// a done line says the outcome its turn gave mark_turn (#1530), the line its Summary view card shows.
export function settled(s) {
  const cur = page.current(), n = page.needOf(s.id);
  if (!st.locked || s.id === cur?.id) return;
  const asked = takeUserTurn(s.id) || undefined; // a turn you started (#1672): its line is never held back
  const why = whyOf(n.turnLabel ?? n.label); // its sessions still working: held back as kids in announce, asked or not (#1853)
  const outcome = why === 'done' ? outcomeLine(n.outcome) : '';
  const question = why === 'question' ? (page.asks?.() || []).find((a) => a.id === s.id)?.questions?.[0] : null; // a parent's question line says it (#1627)
  const news = newsOf({ why, said: n.said, hadKids: !!page.hadKids?.(s.id), reply: s.said || '', outcome, question }) || undefined; // what a parent found (#1346)
  const item = track({ id: s.id, title: titleOf(s), desk: s.client, why, pr: n.pr, prTitle: n.prTitle || undefined, news, outcome: (!news && outcome) || undefined, ask: askOf(s.id), asked }, 'settled');
  if (n.muted) { endRec(item.rec, 'muted'); return false; }
  if (readsReply(s.id) && page.replyOf) { // the session we're talking about: its reply, though it is not open (#1645)
    item.head = []; item.rest = [];
    item.replyP = Promise.race([page.replyOf(s.id, s.client), new Promise((ok) => setTimeout(ok, REPLY_WAIT_MS, ''))])
      .then((t) => t && Object.assign(item, speakable(t)), () => {}).then((ok) => { if (!ok) { delete item.head; delete item.rest; } }) // none: its line alone
      .finally(() => { delete item.replyP; });
  }
  return announce(item);
}
// Whose reply Read replies too reads when its turn ends (#1645): the session we're talking about (the last line read
// aloud, or the last one a message went to), whether or not it is open; with no talk under way, the open session.
const REPLY_WAIT_MS = 5000; // a reply fetched for a session not open: its line waits this long at most
const readsReply = (id) => levelAtLeast(st.level, 'replies') && (askedId() ? askedId() === id : id === page.current()?.id);
// A question line's words (#1645), for Detail > Questions: "Q12 Refresh or rotate? Options: …", '' for none known.
function askOf(id) {
  const qs = (page.asks?.() || []).find((a) => a.id === id)?.questions || [];
  return qs.map((x) => `${Number(x.q) > 0 ? `Q${Number(x.q)} ` : ''}${questionText(x)}`).join(' ') || undefined;
}
// A session asked for a sign-in (#1253): said at once for any session, the open one too, since it may time out:
// "<title> needs you to sign in to <site>."
export function signinNeeded(s) {
  const n = page.needOf(s.id);
  if (whyOf(n.label) !== 'signin' || n.muted) return false;
  return announce(track({ id: s.id, title: titleOf(s), desk: s.client, why: 'signin', pr: n.pr, site: n.site }, 'signin'));
}
// A report in the open session's chat from a session under it: a waiting one's line from level needs. A finished one's
// is held back while the open session, its parent, is open (#1346): the parent reports for it.
export function childReport(ev) {
  if (!page.current() || ev.news || page.needOf(ev.childId).muted) return; // a muted session or desk is not read (#1269)
  announce(track({ id: ev.childId, title: ev.title, desk: ev.desk || page.deskId(), why: ev.waiting ? 'waiting' : 'done', report: ev.text || '' }, 'childReport'));
}

// ---------- the talk band (#1612), and the 🎙 hold button in the typing box's bar (#1145) ----------
// While Listen is on the box's edge is tinted and its status takes the place of "Enter sends". Talk is global, so what
// it says and asks shows in a band of its own under the top bar, the full width of Docket (index.html .talk-band),
// never inside a session: Listening with the voice's level while the key is held, what Docket heard and makes of it
// with the read-back's buttons, and the line being read aloud. Bright while something is happening, calm once it is
// done. While Talk or Read aloud is on in this window it stays (#1621): about 10 s after the last exchange (or with Esc)
// it settles into one calm line, the last line read with how long ago, Replay and Earlier. With both off it folds away
// then, and nothing happening, no band. Popout windows never show it (index.html).
// Clicking the read line (or More, tapping the key, or 🎙▾ > Earlier announcements) opens under it the lines read earlier and
// today's back-and-forth ("Earlier days" for past days), which is also what the interpreter remembers. The thread is
// kept in this browser (talk:thread), the last two weeks.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const BAND_MS = 10000;
const THREAD_MAX = 300, THREAD_DAYS = 14;
function line({ heard, about, confirm = false, sendAs = false, kind = '', tip = false, help = false, allow = false, yes = 'Yes' } = {}) {
  if (!st.listen) return;
  if (heard !== undefined) $('talkHeard').textContent = heard || '';
  $('talkHeard').hidden = !$('talkHeard').textContent;
  $('talkAbout').textContent = about || '';
  $('talkAbout').className = 'tb-n talk-about' + (kind ? ' ' + kind : '');
  $('talkWho').hidden = !about;
  $('talkYes').hidden = !confirm; $('talkCancel').hidden = !confirm; $('talkYes').textContent = yes;
  $('talkSendAs').hidden = !sendAs; $('talkTip').hidden = !tip; $('talkMicHelp').hidden = !help; $('talkAllowMic').hidden = !allow;
  $('talkLine').hidden = !about && $('talkHeard').hidden;
  // what came of the exchange under way, for the thread (not the passing "Working out…" ones)
  if (st.cur && about && !about.endsWith('…')) { st.cur.did = about; st.cur.kind = kind; keepThread(); }
  if (!$('talkLine').hidden) openBand(); else drawParts();
  hint();
}
// The back-and-forth: one exchange per thing heard ({ at, said, did, kind }).
function exchange(said) {
  st.cur = { at: Date.now(), said, did: '', kind: '' };
  st.thread.push(st.cur);
  keepThread(); drawThread();
}
function keepThread() {
  const since = Date.now() - THREAD_DAYS * 864e5;
  st.thread = st.thread.filter((x) => x && x.at > since).slice(-THREAD_MAX);
  set('thread', st.thread);
}
const dayOf = (at) => new Date(at).toDateString();
const dayName = (at) => (dayOf(at) === dayOf(Date.now()) ? 'Today' : dayOf(at) === dayOf(Date.now() - 864e5) ? 'Yesterday' : new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }));
// Under Earlier, after the announcements: today's exchanges, or with Earlier days every day kept, each under its day.
function drawThread() {
  const today = dayOf(Date.now()), past = st.thread.filter((x) => x !== st.cur);
  const shown = st.earlier ? past : past.filter((x) => dayOf(x.at) === today);
  let day = '', html = '';
  for (const x of shown) {
    if (st.earlier && dayOf(x.at) !== day) { day = dayOf(x.at); html += `<div class="tb-day">${esc(dayName(x.at))}</div>`; }
    html += `<div class="tb-you">${esc(x.said)}</div>${x.did ? `<div class="tb-dk${x.kind ? ' ' + esc(x.kind) : ''}"><span class="pill">Docket</span>${esc(x.did)}</div>` : ''}`;
  }
  const el = $('talkThread'), days = st.listen && past.some((x) => dayOf(x.at) !== today);
  el.innerHTML = html; el.hidden = !html || !st.listen;
  $('talkEarlier').hidden = !days;
  $('talkEarlier').setAttribute('aria-pressed', String(st.earlier));
  $('talkThreadHd').hidden = el.hidden && !days;
}
// What the band has to show: Listening, Docket's line, or the Read aloud line (being read, just read, or Earlier); and
// while either switch is on in the window holding talk mode, always its calm line (#1621).
const bandStays = () => wantsLock() && st.locked;
const bandWanted = () => !!st.rec || !$('talkLine').hidden || readShown();
function openBand() {
  const b = $('talkBand');
  if (!bandWanted()) return;
  if (b.hidden || b.classList.contains('leaving')) { b.classList.remove('leaving'); b.hidden = false; drawThread(); }
  drawParts(); closeSoon();
}
// Which parts show, and the band's look: bright while it listens, asks or reads aloud; calm once that is done. A line
// that is talk mode's own words is not shown twice: its line is there already.
function drawParts() {
  const b = $('talkBand'), ask = !$('talkLine').hidden, own = st.speaking && !st.speaking.id && !st.speaking.title;
  $('talkLiveRow').hidden = !st.rec;
  $('talkRead').hidden = !readShown() || (ask && own && !st.recentOpen);
  $('talkMore').hidden = !st.recentOpen;
  b.classList.toggle('calm', !st.rec && !st.pending && !st.speaking);
  b.classList.toggle('idle', !st.rec && !st.pending && !st.speaking && !ask && !st.recentOpen); // the one calm line
  $('talkQuiet').textContent = st.level === 'off' ? `Read aloud is off. Hold ${keyName()} to talk to Docket` : 'Nothing read aloud yet';
  if (b.hidden && bandStays()) { b.classList.remove('leaving'); b.hidden = false; drawThread(); lastRead(); }
  if (!b.hidden && !b.classList.contains('leaving') && !bandWanted()) closeBand();
}
// About 10 s after the last exchange or line read aloud, unless something still waits: a read-back, the key, words being
// worked out, a line being said, Earlier open, the pointer or the focus in it.
function closeSoon() {
  clearTimeout(st.bandT);
  if ($('talkBand').hidden) return;
  st.bandT = setTimeout(() => {
    const b = $('talkBand');
    if (b.hidden) return;
    if (st.rec || st.pending || working() || st.speaking || st.recentOpen || b.matches(':hover') || b.contains(document.activeElement)) { closeSoon(); return; }
    closeBand();
  }, BAND_MS);
}
function closeBand(now = false) {
  const b = $('talkBand');
  clearTimeout(st.bandT);
  if (b.hidden) return;
  if (bandStays()) { settle(); return; }
  const gone = () => {
    b.hidden = true; st.recentOpen = false; st.readKept = false; st.readAt = 0; // Earlier opens again only when asked
    if (!st.speaking) $('talkNow').hidden = true;
    if (!st.pending && !st.rec) { $('talkLine').hidden = true; $('talkHeard').textContent = ''; } // the next exchange starts clean
    drawRecent();
  };
  if (now || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { gone(); return; }
  b.classList.add('leaving');
  setTimeout(() => { if (b.classList.contains('leaving')) { b.classList.remove('leaving'); gone(); } }, 200);
}

// The band staying (#1621): what the last exchange left goes, the line read last stays.
function settle() {
  if (!st.pending && !st.rec) { $('talkLine').hidden = true; $('talkHeard').textContent = ''; }
  drawParts();
}

// ---------- the Read aloud line in the band (#1576, #1612) ----------
// What is being said shows in the band (the page fills it in, page.speaking): Reading, the desk's pill, the session (it
// opens it) and what is said, with Skip and Stop. Once said it turns calm (✓ Read, with Replay) until the band folds
// away. More (clicking the line, and 🎙▾ > Earlier announcements) lists the last 5 lines said, from the timing log the
// app keeps, so it holds what whichever window talks said (#1678): each like the line above, its time, the desk's pill,
// the session (it opens it) and what was said, with Replay. Lines it skipped are left out: a parent's report covers them.
const readShown = () => !!st.speaking || st.recentOpen || st.readKept || bandStays(); // readKept: the line said last stays until the band goes
// How long ago the line read last was, beside ✓ Read.
function drawAgo() { $('talkNowAgo').textContent = st.readAt ? agoText(Date.now() - st.readAt) : ''; }
// The band shown on its own (a reload, Read aloud turned on) with no line read in this window yet: the newest line said,
// from the timing log, so the calm line has it.
async function lastRead() {
  if (st.readAt || st.speaking) return;
  const log = await Promise.resolve(page.talkLog?.(50)).catch(() => null) || { rows: [] };
  const x = saidLines(log.rows)[0];
  if (!x || st.readAt || st.speaking) return;
  const s = x.session && page.sessions(true).find((y) => y.id === x.session);
  st.readAt = Date.parse(x.at) || Date.now();
  page.lastRead?.({ ...(s ? sourceOf(s) : { title: x.title, desk: deskOf(x)?.id }), line: x.text });
  drawAgo();
}
// What the band shows of a line read (#1621): without the "Acme desk." and the title it starts with.
export const bandLine = (text, title = '') => shownLine(text, { title, desks: (page?.desks?.() || []).map((d) => d.name), say: (t) => sayAloud(t, page ? sayAsList() : SAY_AS) });
const RECENT_N = 5;
// The lines Read aloud said, newest first (missed, without the ones it skipped).
const saidLines = (rows, n = RECENT_N) => missed(rows, (rows || []).length).filter((x) => x.said).slice(0, n);
// The desk a line was about: its session's, or the "Acme desk:" it starts with when the session is gone.
function deskOf(x) {
  const desks = page.desks(), s = x.session && page.sessions(true).find((y) => y.id === x.session);
  if (s) return desks.find((d) => d.id === s.client) || null;
  const t = String(x.text || '').toLowerCase();
  return desks.find((d) => { const n = `${String(d.name).replace(/\s+desk$/i, '')} desk`.toLowerCase(); return t.startsWith(n) && /[.:]/.test(t[n.length] || ''); }) || null;
}
export function showRecent(on = !st.recentOpen) {
  st.recentOpen = on;
  if (on) openBand(); else { drawParts(); closeSoon(); }
  drawRecent();
}
async function drawRecent() {
  const el = $('talkRecent');
  for (const b of $('talkBand').querySelectorAll('.tb-fold')) { b.setAttribute('aria-expanded', String(st.recentOpen)); b.textContent = st.recentOpen ? 'Less' : 'More'; }
  if (!st.recentOpen) return;
  const log = await Promise.resolve(page.talkLog?.(50)).catch(() => null) || { rows: [] };
  if (!st.recentOpen) return;
  st.recent = saidLines(log.rows);
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const can = st.level !== 'off' && st.locked, many = page.desks().length > 1;
  const note = st.level === 'off' ? 'Read aloud is off, so nothing new is said or listed.' : !st.locked ? 'Talk is in another Docket window. These are the lines it said.' : '';
  // as the line above shows one: the session (a link to it), then what was said after its title
  const what = (x, i) => {
    const rest = bandLine(x.text, x.title).rest;
    return (x.session ? `<button class="tn-t" data-recent-open="${i}"${page.tip('talk-now')}>${esc(x.title)}</button>` : `<b>${esc(x.title)}</b>`)
      + (rest ? ` <small>· ${esc(rest)}</small>` : '');
  };
  el.classList.toggle('one-desk', !many);
  el.innerHTML = (note ? `<li class="tm-note">${esc(note)}</li>` : '')
    + (st.recent.length ? st.recent.map((x, i) => `<li><span class="tm-at">${esc(time(x.at))}</span>`
      + (many ? `<span class="tm-desk">${(() => { const d = deskOf(x); return d ? `<span class="pill">${esc(d.name)}</span>` : ''; })()}</span>` : '')
      + `<span class="tm-what">${what(x, i)}</span><span class="tm-acts">`
      + (can ? `<button data-recent-again="${i}"${page.tip('talk-again')}>↻ Replay</button>` : '') + '</span></li>').join('')
    : `<li class="tm-note">Nothing yet. Lines show here once a session needs you or finishes.</li>`);
}
function recentAct(e) {
  const b = e.target.closest('button'), x = b && st.recent[Number(b.dataset.recentAgain ?? b.dataset.recentOpen)]; if (!x) return;
  const s = x.session && page.sessions(true).find((y) => y.id === x.session);
  if (b.dataset.recentAgain != null) sayAgain(x, s); else page.open(x.session, s?.client);
}
const sayAgain = (x, s) => speak([x.text], { prompt: false, kind: 'asked', source: s ? sourceOf(s) : { title: x.title } });
// Replay on the line just read: the newest line said, from the timing log.
async function replay() {
  const log = await Promise.resolve(page.talkLog?.(50)).catch(() => null) || { rows: [] };
  const x = saidLines(log.rows)[0];
  if (x) sayAgain(x, x.session && page.sessions(true).find((y) => y.id === x.session));
}
// The status in the box's bar: Ready / Listening with its meter / Say yes or cancel; and Listening in the band.
function hint() {
  const on = st.listen;
  $('chint').hidden = on; $('talkState').hidden = !on; $('talkMic').hidden = !on;
  $('composeRow').classList.toggle('talk-on', on);
  if (!on) { $('talkLine').hidden = true; drawThread(); drawParts(); return; }
  if (st.rec) return;
  $('talkState').classList.remove('on');
  $('talkState').textContent = (!st.locked ? 'Talk is in another Docket window: 🎙▾ > Talk here'
    : st.pending ? 'Say yes or cancel'
    : !st.ready && st.loadP ? $('talkState').dataset.loading || 'Getting the speech model…'
    : handsOn() ? handsHint()
    : `Hold ${keyName()} to talk`);
}
function showListening(level) {
  $('talkState').textContent = 'Listening…'; $('talkState').classList.add('on');
  $('talkMic').classList.add('listening');
  $('talkLive').textContent = 'Let go to send to Docket';
  const w = Math.round(level * 100) + '%';
  $('talkLevel').hidden = false; $('talkLevel').firstElementChild.style.width = w; $('talkBandLevel').style.width = w;
  if ($('talkLiveRow').hidden) openBand();
}
function showIdle(note = '') {
  $('talkMic').classList.remove('listening');
  $('talkLevel').hidden = true;
  drawParts();
  hint();
  if (note) line({ about: note });
}
function showLoading(loaded, total) {
  if (!total || st.ready) return;
  $('talkState').dataset.loading = `Getting the speech model (once): ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`;
  hint();
}
// The top bar's 🎙▾ looks on while either switch is on.
function showButton() {
  const on = st.listen || st.level !== 'off';
  $('talkBtn').classList.toggle('on', on);
  if (!$('talkBtn').classList.contains('dl')) $('talkBtn').title = page.tipText('talk-btn', on); // the ring keeps its own
  if (!on && !$('talkBand').hidden) closeBand(); else drawParts(); // the band stays while a switch is on, and goes with both off (#1621)
}

// ---------- the two switches: Listen (speech to text) and Read aloud (text to speech) ----------
// One tab at a time listens and speaks: the one holding the 'docket-talk' lock, held while either switch is on here
// and handed on when this tab closes. Only Listen loads the speech model or opens the microphone. steal: 🎙▾ > Talk here
// (#1337) takes the lock from the window holding it, which goes quiet and waits in line for it again (lostLock). Each
// request has a ticket: one granted after this tab has moved on (turned off, or stolen it meanwhile) lets go at once.
const wantsLock = () => st.listen || st.level !== 'off';
function holdLock(steal = false) {
  if (!wantsLock()) { st.releaseLock?.(); st.releaseLock = null; st.locked = false; st.lockAsked = false; st.lockTicket++; return; }
  if (st.locked || (st.lockAsked && !steal)) return;
  if (!navigator.locks) { st.locked = true; afterLock(); return; }
  const ticket = ++st.lockTicket;
  st.lockAsked = true;
  navigator.locks.request('docket-talk', steal ? { steal: true } : {}, () => new Promise((release) => {
    if (ticket !== st.lockTicket || st.locked || !wantsLock()) { release(); return; }
    st.lockAsked = false; st.locked = true; st.lockHeld = ticket; st.releaseLock = release; afterLock(); drawMenu();
  })).catch(() => { if (st.locked && st.lockHeld === ticket) lostLock(); }); // AbortError: another window took it
}
function lostLock() {
  st.locked = false; st.releaseLock = null; st.lockHeld = 0;
  stopSpeaking('another window');
  for (const x of st.lines.items) endRec(x.rec, 'another window');
  clearTimeout(st.lines.timer); st.lines = { items: [], timer: null, doneAt: st.lines.doneAt };
  if (st.rec) stopRec(false);
  handsStart(false);
  console.info('Read aloud: another Docket window took talk mode');
  holdLock(); showIdle(); drawMenu();
}
export const talkHere = () => holdLock(true);
function afterLock() { if (st.listen) loadModel(); if (st.listen && get('handsFree', false)) handsStart(true); wantVoice(); showIdle(); }
// mic (#1364): 'ask' asks for the microphone now if the browser has not been asked yet (turned on by hand), 'offer'
// shows a one-click Allow in the talk line instead (page load, with no click to ask on), 'none' leaves it (the setup
// wizard asks itself).
export function setListen(on, { mic = 'ask' } = {}) {
  if (on === st.listen) return;
  st.listen = on; set('listen', on);
  if (!on) { if (handsOn()) setHands(false); dropPending(); stopRec(false); }
  holdLock();
  if (on && interpretOn()) page.interpretWarm?.(); // the interpreter's next call started ahead (#1365)
  if (on) { const first = !get('toldReadback', false); if (first) set('toldReadback', true); line({ heard: '', about: first ? READBACK_NOTE : '' }); if (st.locked) loadModel(); }
  showButton(); showIdle(); drawMenu();
  if (on && mic !== 'none') micUpFront(mic === 'ask');
}
// The browser's microphone prompt comes when Listen is turned on (#1364), not on the first key press, whose try it
// would spend. Only while the browser has not been asked ('prompt'); one without the Permissions API is left alone.
async function micUpFront(ask) {
  let state = '';
  try { state = (await navigator.permissions?.query({ name: 'microphone' }))?.state || ''; } catch { return; }
  if (state !== 'prompt' || !st.listen) return;
  if (ask) { await askMic(); return; }
  line({ about: `Allow the microphone now, so the first press of ${keyName()} records.`, allow: true });
}
export function setLevel(level) {
  level = readLevelOf(level);
  if (level === st.level) return;
  st.level = level; set('readLevel', level);
  if (level === 'off') { stopSpeaking('off'); for (const x of st.lines.items) endRec(x.rec, 'off'); clearTimeout(st.lines.timer); st.lines = { items: [], timer: null, doneAt: 0 }; }
  holdLock(); wantVoice(); showButton(); drawMenu();
}

// ---------- hands-free (#1228, experimental): the wake name, then the message (talk-hands.mjs listens) ----------
// On only with Listen on, in the tab holding talk mode; kept in this browser (talk:handsFree). The wake name, the
// method and the mode are this computer's (the app keeps them, GET /api/hands-free), since two computers side by side
// may share one microphone.
export function setHands(on) {
  set('handsFree', !!on);
  if (!on && st.pending?.hands) dropPending()?.onCancel?.();
  if (on && !st.listen) setListen(true);
  if (st.locked || !on) handsStart(!!on);
  drawHands();
}
// Compare only (#1371) says so wherever hands-free shows, since in it a wake never does anything.
const comparing = () => modeOf(handsState().cfg?.mode) === 'compare';
function handsHint() {
  const s = handsState(), cmp = comparing() ? ' (compare only: never sends)' : '';
  if (s.err) return 'Hands-free stopped';
  if (!s.ready) return 'Hands-free: getting its listening ready…';
  if (s.state === 'woke') return `Heard you${cmp}: go on…`;
  if (s.state === 'busy') return 'Working out the words…';
  return `Listening for "${wakeWord()}"${cmp}, or hold ${keyName()}`;
}
// The badge in the top bar while it listens (an indicator in the main color: it shows only while on), and the rest.
function drawHands() {
  const b = $('handsBadge');
  if (b) {
    const s = handsState();
    b.hidden = !s.on;
    if (s.on) {
      const cmp = comparing();
      $('handsWord').textContent = (s.state === 'idle' ? wakeWord() : s.state === 'pending' ? (cmp ? 'checking…' : 'sending…') : 'listening…') + (cmp ? ' · compare only' : '');
      b.title = `${page.tipText('talk-hands-badge')}\n\nListening for "${wakeWord()}"${cmp ? '. Compare only: each wake is read back and logged, never sent or done (Hands-free settings > When it hears you)' : ''}. It turns itself off after ${Math.max(1, Math.ceil(handsLeft() / 60e3))} more minutes without it.`;
      b.classList.toggle('woke', s.state !== 'idle');
    }
  }
  showIdle(); drawMenu();
}
// Hands-free turned itself off (after 30 minutes without the wake name).
function handsOff(why) {
  set('handsFree', false);
  if (st.pending?.hands) dropPending()?.onCancel?.();
  const say = why === 'idle' ? `Hands-free is off: 30 minutes without hearing ${wakeWord()}.` : 'Hands-free is off.';
  line({ about: say }); speak([say], { force: true });
  drawHands();
}
// Hands-free settings and log: the wake name and this computer's name (kept by the app on this computer), the method,
// openWakeWord's model, the mode, and the comparison numbers from <data>/talk-wake.jsonl.
async function handsSettings() {
  let cfg, log;
  try { [cfg, log] = await Promise.all([page.handsConfig(), page.wakeLog()]); } catch (err) { line({ about: `Could not read the hands-free settings: ${err.message}`, kind: 'bad' }); return; }
  const others = page.remoteComputers?.() || [], same = cleanWakeName(cfg.wake) === WAKE_DEFAULT;
  const models = cfg.models?.length ? cfg.models : OWW_MODELS.map(([id, label]) => ({ id, label }));
  const body = `<div class="talk-set hands-set">
    <label>Wake name <input id="hfWake" value="${esc(cfg.wake)}" maxlength="24" spellcheck="false"${page.tip('hands-wake')}></label>
    ${others.length && same ? `<div class="talk-note">Docket on ${esc(others.join(', '))} is connected here. If it listens in the same room, give each computer its own wake name, so one sentence wakes only one.</div>` : ''}
    <label>This computer in the read-back <input id="hfComputer" value="${esc(cfg.computer)}" placeholder="${esc(cfg.hostname || '')}" maxlength="24"${page.tip('hands-computer')}></label>
    <label class="hands-chk"><input type="checkbox" id="hfOthers"${cfg.others ? ' checked' : ''}${page.tip('hands-others')}> Another Docket listens in this room: say this computer's name in the read-back</label>
    <label>Hear the wake name with <select id="hfMethod"${page.tip('hands-method')}>${METHODS.map(([k, n]) => opt(k, n, methodOf(cfg.method))).join('')}</select></label>
    <label>Wake-word model (B) <select id="hfModel"${page.tip('hands-model')}>${models.map((m) => opt(m.id, m.label + (m.custom ? ' (yours)' : ''), cfg.modelB)).join('')}</select></label>
    <label>When it hears you <select id="hfMode"${page.tip('hands-mode')}>${MODES.map(([k, n]) => opt(k, n, modeOf(cfg.mode))).join('')}</select></label>
    <div class="talk-note">A works with any name: the speech model checks the first two seconds of each thing said. B listens for its model's phrase only (${esc(models.map((m) => m.label).join(', '))}); a name of your own uses A until it has a model: put its .onnx file in ${esc(cfg.modelDir || 'the wake-models folder')} and it shows here. openWakeWord's pre-trained models are licensed for non-commercial use only.</div>
    <div class="talk-note">Compare only never sends: each wake is read back and logged with the words heard (never the sound). Say yes when it was you, cancel when it was not.</div>
    <div class="talk-note">Comparison so far:</div><ul class="talk-log"><li>${esc(statWords('a', log.stats?.a))}</li><li>${esc(statWords('b', log.stats?.b))}</li></ul>
    ${log.rows?.length ? `<div class="talk-note">Last wakes:</div><ol class="talk-log">${log.rows.slice().reverse().map((x) => `<li>${esc(wakeWords(x))}</li>`).join('')}</ol>` : ''}
    ${log.file ? `<div class="talk-note">The full log (the last 2000): ${esc(log.file)}</div>` : ''}
    <div class="talk-note">It keeps listening while the screen is locked, and turns itself off after 30 minutes without the wake name. Many Bluetooth headsets and speakerphones give their microphone to one connected computer at a time, so a second computer may hear nothing: Microphone help says which one is picked.</div>
  </div>`;
  if (await page.dialog({ title: 'Hands-free (experimental)', body, buttons: [{ label: 'Cancel', value: null }, { label: 'Save', value: 'save', primary: true }] }) !== 'save') return;
  const v = { wake: cleanWakeName($('hfWake').value), computer: $('hfComputer').value, others: $('hfOthers').checked, method: $('hfMethod').value, modelB: $('hfModel').value, mode: $('hfMode').value };
  try { await page.handsConfig(v); } catch (err) { line({ about: `Could not save the hands-free settings: ${err.message}`, kind: 'bad' }); return; }
  await handsRestart(); drawHands();
}

// The key: held, it listens; any other key while it is held means it was a shortcut, so nothing is kept.
function onKeyDown(e) {
  if (!st.listen || !st.locked) return;
  if (e.code === settings().key) {
    if (e.repeat) return;
    if (!page.canListen()) { line({ about: 'Close the open window first, then hold the key again.' }); return; }
    startRec(); return;
  }
  if (st.rec) stopRec(false);
}
function onKeyUp(e) { if (st.rec && e.code === settings().key) stopRec(true); }

// 🎙 in the box: hold it while you speak (it shows only while Listen is on).
function wireMic(b) {
  let holding = false;
  const down = () => { if (!st.listen || !st.locked || holding) return; holding = true; startRec(); };
  const up = (keep) => { if (!holding) return; holding = false; stopRec(keep); };
  b.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; try { b.setPointerCapture(e.pointerId); } catch {} down(); });
  b.addEventListener('pointerup', () => up(true)); b.addEventListener('pointercancel', () => up(false));
  b.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); down(); } });
  b.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') up(true); });
}

// ---------- 🎙▾ in the top bar: the two switches and the voice ----------
// The menu is made of the parts Docket's other menus use (.ctx items with a ✓ tick, rules, a muted heading and note).
// Two sections (#1576), Speak to Docket and Docket speaks, each with its switch on top and its details in a submenu that
// opens beside the menu as ☰'s groups do (st.subOpen: listen, level, voice or help); a row that cannot apply now is
// greyed and says why.
const opt = (v, label, cur) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(label)}</option>`;
function drawMenu() {
  const m = $('talkMenu'); if (!m || m.hidden) return;
  const s = settings(), top = m.querySelector('.tp-vsub')?.scrollTop; // the voice list keeps where it was scrolled to
  const a = m.contains(document.activeElement) && document.activeElement; // and the row with the focus keeps it
  const had = a && Object.entries(a.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}="${CSS.escape(v)}"]`).join('');
  const check = (k, on, label, tipId, d = '', off = false) => `<button role="menuitemcheckbox" aria-checked="${on}" data-talk="${k}"${off ? ' disabled' : ''}${page.tip(tipId)}><span class="tick">${on ? '✓' : ''}</span>${esc(label)}${d ? `<span class="d">${esc(d)}</span>` : ''}</button>`;
  const dl = ringOn() ? ringText() : null;
  const item = (k, label, tipId, d = '', off = false) => `<button role="menuitem" data-talk="${k}"${off ? ' disabled' : ''}${page.tip(tipId)}><span class="tick"></span>${esc(label)}${d ? `<span class="d">${esc(d)}</span>` : ''}</button>`;
  // A row that opens its submenu; off: greyed, with why in its line, and nothing to open.
  const sub = (k, label, tipId, d, body, off = false, cls = '') => `<div class="sub-wrap" data-sub-of="${k}"><button role="menuitem" class="sub-btn" data-talk-sub="${k}" aria-haspopup="menu" aria-expanded="false"${off ? ' disabled' : ''}${page.tip(tipId)}>`
    + `<span><span class="tick"></span>${esc(label)}${d ? `<span class="d">${esc(d)}</span>` : ''}</span><span class="sub-arrow" aria-hidden="true">›</span></button>`
    + (off ? '' : `<div class="ctx sub tp-sub-menu${cls}" role="menu" aria-label="${esc(label)}" hidden>${body}</div>`) + '</div>';
  const R = st.level !== 'off', desks = (page.desks?.() || []).length, dt = detailNow();
  const listening = [READBACKS.find(([k]) => k === s.readback)[1], interpretOn() && 'loose speech', handsOn() && 'hands-free'].filter(Boolean).join(' · ');
  m.innerHTML = (dl ? `<div class="tp-h">Natural voice</div><div class="sub-f" id="tmDlNote" aria-live="polite">${esc(noPress(dl.text))}</div>`
      + (dl.paused ? item('resume', 'Resume the download', 'talk-dl-resume') : item('pause', 'Pause the download', 'talk-dl-pause'))
      + item('cancel', "Cancel it and use this computer's voice", 'talk-dl-cancel') + '<hr>' : '')
    + `<div class="tp-h">Speak to Docket</div>`
    + check('listen', st.listen, 'Listen', 'talk-listen')
    + sub('listen', 'Listening options', 'talk-listen-opts', st.listen ? listening : 'Turn on Listen first',
      `<button role="menuitemcheckbox" aria-checked="${handsOn()}" data-talk="hands"${page.tip('talk-hands')}><span class="tick">${handsOn() ? '✓' : ''}</span>Hands-free (wake word) <small>experimental</small></button>`
      + (handsOn() ? item('handsset', 'Hands-free settings and log', 'talk-hands-set') : '')
      + check('interpret', interpretOn(), 'Understand loose speech', 'talk-interpret')
      + `<hr><div class="tp-h">When I speak a message</div>`
      + READBACKS.map(([k, n]) => `<button role="menuitemradio" aria-checked="${s.readback === k}" data-talk-readback="${k}"${page.tip('talk-readback-' + k)}><span class="tick">${s.readback === k ? '✓' : ''}</span>${esc(n)}</button>`).join(''),
      !st.listen)
    + `<hr><div class="tp-h">Docket speaks</div>`
    + sub('level', 'Read aloud', 'talk-level', READ_LEVELS.find(([k]) => k === st.level)[1],
      READ_LEVELS.map(([k, n, note]) => `<button role="menuitemradio" aria-checked="${st.level === k}" data-talk-level="${k}"${page.tip('talk-level-' + k)}><span class="tick">${st.level === k ? '✓' : ''}</span>${esc(n)}<span class="d">${esc(k === 'off' ? `${note} Docket's chimes still follow ☰ > Sound.` : note)}</span></button>`).join('')
      + `<hr><div class="tp-h">Detail</div>` + DETAILS.map(([k, label, d]) => check(`detail-${k}`, dt[k], label, `talk-detail-${k}`, !R ? 'Read aloud is Off' : dt[k] ? d : 'Title only', !R)).join('')
      + '<hr>' + check('deskname', deskNameOn(), 'Say the desk name', 'talk-desk-name', !R ? 'Read aloud is Off' : desks < 2 ? 'Only with two or more desks' : `"Acme desk." and a short pause before each desk's lines`, !R || desks < 2)
      + (R ? `<div class="sub-f">From any session not muted (session ⋯ > Chime, or the desk's).</div>` : ''))
    + sub('voice', 'Voice and speed', 'talk-voices', `${voiceName(s)} · ${s.rate}×`, voiceRows(s), false, ' tp-vsub')
    + item('missed', 'Earlier announcements', 'talk-missed', R ? '' : 'Read aloud is Off', !R)
    + '<hr>' + sub('help', 'Help', 'talk-help', '', item('michelp', 'Microphone help', 'talk-mic-help') + item('canthear', "Can't hear it?", 'talk-cant-hear'))
    + whereRows()
    + `<hr><div class="sub-f">Hold ${esc(keyName())} or 🎙 in the typing box to talk. Audio stays on this computer. The key and the speech model: ☰ > Docket settings > Talk mode.</div>`;
  placeSub();
  const v = m.querySelector('.tp-vsub'); if (v && top) v.scrollTop = top;
  if (had) m.querySelector(had)?.focus();
}
// Which window talks (#1337): only one Docket window or tab holds talk mode (holdLock). An indicator while this one
// does; while another does, that and Talk here, which takes it over. Nothing while both switches are off.
function whereRows() {
  if (!wantsLock()) return '';
  if (st.locked) return `<div class="sub-f tp-where" role="status">● Talking in this window</div>`;
  return `<div class="sub-f tp-where" role="status">Talk is in another Docket window</div>`
    + `<button role="menuitem" data-talk="here"${page.tip('talk-here')}><span class="tick"></span>Talk here</button>`;
}
// 🎙▾ > Say it as… (#1421): the say-as list in a box, one "written = spoken" a line, kept on this computer
// (talk:sayAs). Defaults puts the starting list back in the box; Save keeps it, an empty box included.
async function sayAsSettings(list = sayAsList()) {
  const body = `<div class="talk-set">
    <div class="talk-note">How read aloud says a word or short form: one a line, written = spoken. Whole words, exactly as written, after Docket's own rules (50/50, read/write, a colon in a title).</div>
    <textarea id="sayAsBox" rows="10" spellcheck="false" aria-label="Say it as"${page.tip('talk-say-as-box')}>${esc(sayAsText(list))}</textarea>
  </div>`;
  const v = await page.dialog({ title: 'Say it as', body, buttons: [{ label: 'Defaults', value: 'defaults', tip: page.tipText('talk-say-as-defaults') }, { label: 'Cancel', value: null }, { label: 'Save', value: 'save', primary: true }] });
  if (v === 'defaults') return sayAsSettings(SAY_AS);
  if (v === 'save') set('sayAs', parseSayAs($('sayAsBox').value));
}
// 🎙▾ > Voice and speed (#1147, #1466, #1576): the speed as toggle chips and Say it as… on top, then the natural voices
// and this computer's own as the fallback, each with ▶ to hear it; a line on the natural voice's download.
const RATES = [0.9, 1, 1.1, 1.25, 1.5];
const shortName = (n) => n.replace(/^Microsoft /, '').replace(/ - .*$/, '');
const basicVoices = () => (window.speechSynthesis?.getVoices() || []).filter((v) => v.localService && /^en/i.test(v.lang));
// The browser's online voices (#1817): Edge's Microsoft … Online (Natural), Chrome's Google ones. They sound natural on
// any computer, with no graphics card, but the text goes to Microsoft or Google to be spoken, so each row says so.
const onlineVoices = () => (window.speechSynthesis?.getVoices() || []).filter((v) => !v.localService && /^en/i.test(v.lang));
const speaksFor = (n) => (/google/i.test(n) ? 'Google' : /microsoft/i.test(n) ? 'Microsoft' : 'an online service');
// The online voice to offer first: a natural one in this browser's language, else any English one. '' when there is none.
function onlineVoice() {
  const vs = onlineVoices(), lang = navigator.language || 'en-US';
  return (vs.find((v) => /natural/i.test(v.name) && v.lang === lang) || vs.find((v) => /natural/i.test(v.name)) || vs.find((v) => v.lang === lang) || vs[0])?.name || '';
}
// The browser fills its voice list in later; waits up to a second for it.
async function voicesReady() {
  const s = window.speechSynthesis; if (!s || s.getVoices().length) return;
  await new Promise((ok) => { const t = setTimeout(ok, 1000); s.addEventListener('voiceschanged', () => { clearTimeout(t); ok(); }, { once: true }); });
}
// The voice picked, by name: its row's line in the menu.
function voiceName(s) {
  const k = KOKORO.find(([id]) => id === s.voice), b = !k && [...basicVoices(), ...onlineVoices()].find((v) => v.name === s.voice);
  return k ? k[1] : shortName(b ? b.name : s.voice || 'Default');
}
function voiceRows(s) {
  const basic = basicVoices(), online = onlineVoices();
  const row = (id, name, sub) => {
    const on = s.voice === id;
    return `<div class="tp-v"><button role="menuitemradio" aria-checked="${on}" data-talk-voice="${esc(id)}"${page.tip('talk-voice')}><span class="tick">${on ? '✓' : ''}</span>${esc(name)} <small>${esc(sub)}</small></button>`
      + `<button class="tp-play" data-talk-sample="${esc(id)}" aria-label="Hear ${esc(name)}"${page.tip('talk-sample')}>▶</button></div>`;
  };
  return `<div class="tp-h">Speed</div><div class="tp-chips" role="group" aria-label="Speed">${RATES.map((r) => `<button class="chip-tgl${s.rate === r ? ' on' : ''}" data-talk-rate="${r}" aria-pressed="${s.rate === r}"${page.tip('talk-rate')}>${r}×</button>`).join('')}</div>`
    + `<button role="menuitem" data-talk="sayas"${page.tip('talk-say-as')}><span class="tick"></span>Say it as…</button><hr>`
    + `<div class="tp-sub">Natural, made on this computer</div>${KOKORO.map(([id, n, where, g]) => row(id, n, `${where} English, ${g}`)).join('')}`
    + (online.length ? `<div class="tp-sub">Online: the text is sent to be spoken</div>${online.map((v) => row(v.name, shortName(v.name), `${v.lang}, by ${speaksFor(v.name)}`)).join('')}` : '')
    + (basic.length ? `<div class="tp-sub">This computer's voices (basic)</div>${basic.map((v) => row(v.name, shortName(v.name), v.lang)).join('')}` : '')
    + `<div class="sub-f" id="tmVoiceNote" aria-live="polite">${esc(voiceNote())}</div>`;
}
function voiceNote() {
  const t = st.tts, mb = (b) => Math.round(b / 1e6), last = st.voiceStats.at(-1);
  const on = onlineVoices().find((v) => v.name === settings().voice);
  if (on) return `Read by ${shortName(on.name)}, online: the text is sent to ${speaksFor(on.name)} to be spoken. Offline, this computer's own voice reads.`;
  if (!isKokoro(settings().voice)) return "Read with this computer's own voice.";
  if (t.failed) return `The natural voice did not load: ${t.failed}. This computer's own voice reads instead.`;
  if (t.ready && tooSlow()) return `The natural voice is too slow on the processor here (${t.pace} s for each second of speech), so this computer's own voice reads instead.${t.gpuFailed ? ` It fell back to the processor: ${t.gpuFailed}.` : ' On the graphics card it is quick: ☰ > Docket settings > Talk mode > Run it on.'}`;
  if (t.ready) return `Natural voice ready, on the ${t.device === 'webgpu' ? 'graphics card' : 'processor'}${t.bytes ? ` (${mb(t.bytes)} MB)` : ''}.${t.gpuFailed ? ` It fell back to the processor: ${t.gpuFailed}.` : ''}${last ? ` Last reply: first words after ${(last.firstSound / 1000).toFixed(1)} s.` : ''}`;
  if (t.loadP) return t.total && t.loaded < t.total ? `Downloading the natural voice: ${mb(t.loaded)} of ${mb(t.total)} MB. This computer's own voice reads until it is ready.` : 'Getting the natural voice ready…';
  return `Downloaded once, when Read aloud is above Off (${VOICE_MB.wasm} MB, or ${VOICE_MB.webgpu} MB to run on the graphics card). The text stays on this computer.`;
}
// A submenu (#1466, #1576) opens beside the menu, as ☰'s groups do, or under its row where there is no room either side
// (a narrow window). Open stays open through a redraw; focus: move into it, onto its ticked row or its first.
function placeSub(focus = false) {
  const m = $('talkMenu'); if (!m) return;
  for (const w of m.querySelectorAll('.sub-wrap')) {
    const sub = w.querySelector('.sub'), b = w.firstElementChild, open = !!sub && w.dataset.subOf === st.subOpen;
    if (sub) sub.hidden = !open;
    b.setAttribute('aria-expanded', String(open)); w.classList.remove('inline');
    if (!open) continue;
    const mr = m.getBoundingClientRect(), br = b.getBoundingClientRect(), { width: sw, height: sh } = sub.getBoundingClientRect(); // all on screen
    const x = mr.right - 4 + sw + 8 <= innerWidth ? mr.right - 4 : mr.left + 4 - sw >= 8 ? mr.left + 4 - sw : null;
    if (x === null) w.classList.add('inline');
    else { const z = pageZoom(); sub.style.left = x / z + 'px'; sub.style.top = Math.max(8, Math.min(br.top - 5, innerHeight - sh - 8)) / z + 'px'; }
    if (focus) (sub.querySelector('[aria-checked="true"]:not([disabled])') || sub.querySelector('button:not([disabled])'))?.focus();
  }
}
function openSub(k, on = true, focus = false) {
  const was = st.subOpen;
  st.subOpen = on ? k : null; placeSub(on && focus);
  const m = $('talkMenu');
  const sub = on ? m.querySelector(`[data-sub-of="${k}"] .tp-vsub`) : null, t = sub?.querySelector('[aria-checked="true"]');
  if (t) sub.scrollTop += t.getBoundingClientRect().top - sub.getBoundingClientRect().top - sub.clientHeight / 2; // not scrollIntoView, which scrolls the menu too
  else if (!on && focus) m.querySelector(`[data-talk-sub="${was || k}"]`)?.focus();
}
function drawVoiceNote() { const n = $('tmVoiceNote'); if (n) n.textContent = voiceNote(); }
// ▶ on a natural voice loads it if need be (the user asked to hear it), then plays it if the menu is still open.
async function sample(id) {
  const name = KOKORO.find(([k]) => k === id)?.[1] || shortName(id);
  if (isKokoro(id) && !st.tts.ready) { try { await loadVoice(); } catch { return; } if ($('talkMenu').hidden) return; }
  stopSpeaking(); enqueue({ kind: 'asked', parts: [`This is ${name}. Replies will sound like this.`], source: {}, voice: id });
}
function menu(open) {
  $('talkMenu').hidden = !open; $('talkBtn').setAttribute('aria-expanded', String(open)); st.subOpen = null;
  if (open) { drawMenu(); fitMenu(); } else wantVoice();
}
const pageZoom = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--zoom')) || 1; // measured on screen, placed in the page's zoomed px
const hoverOk = () => matchMedia('(hover: hover)').matches && innerWidth > 600;
// Wider than its rows need (#1466), the menu still fits the window: moved in from whichever edge it would cross.
function fitMenu() {
  const m = $('talkMenu'); m.style.right = '';
  const r = m.getBoundingClientRect(), over = r.right - (innerWidth - 8), under = 8 - r.left;
  const z = pageZoom();
  if (over > 0) m.style.right = `${over / z}px`; else if (under > 0) m.style.right = `${-Math.min(under, -over) / z}px`;
}
function wireMenu() {
  $('talkBtn').onclick = () => menu($('talkMenu').hidden);
  $('talkMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.talk === 'listen') setListen(!st.listen);
    else if (b.dataset.talkSub) openSub(b.dataset.talkSub, !(st.subOpen === b.dataset.talkSub && !hoverOk() && e.detail), !e.detail); // a click closes it only where pointing does not open it (as in ☰)
    else if (b.dataset.talk === 'interpret') { set('interpret', !interpretOn()); if (interpretOn() && st.listen) page.interpretWarm?.(); redraw('[data-talk="interpret"]'); }
    else if (b.dataset.talk === 'hands') { setHands(!handsOn()); redraw('[data-talk="hands"]'); }
    else if (b.dataset.talk === 'handsset') { menu(false); handsSettings(); }
    else if (b.dataset.talkLevel) { setLevel(b.dataset.talkLevel); redraw(`[data-talk-level="${b.dataset.talkLevel}"]`); }
    else if (b.dataset.talkSample) sample(b.dataset.talkSample); // pressed: plays whatever the switches say
    else if (b.dataset.talk === 'deskname') { set('deskName', !deskNameOn()); redraw('[data-talk="deskname"]'); }
    else if (b.dataset.talk?.startsWith('detail-')) { const k = b.dataset.talk.slice(7), dt = detailNow(); set('detail', { ...dt, [k]: !dt[k] }); redraw(`[data-talk="${b.dataset.talk}"]`); }
    else if (b.dataset.talkVoice) { set('voice', b.dataset.talkVoice); wantVoice(); redraw(`[data-talk-voice="${CSS.escape(b.dataset.talkVoice)}"]`); }
    else if (b.dataset.talkRate) { set('rate', Number(b.dataset.talkRate)); redraw(`[data-talk-rate="${b.dataset.talkRate}"]`); }
    else if (b.dataset.talkReadback) { set('readback', b.dataset.talkReadback); redraw(`[data-talk-readback="${b.dataset.talkReadback}"]`); }
    else if (b.dataset.talk === 'pause') { pauseVoice(); $('talkMenu').querySelector('[data-talk="resume"]')?.focus(); }
    else if (b.dataset.talk === 'resume') { resumeVoice(); $('talkMenu').querySelector('[data-talk="pause"]')?.focus(); }
    else if (b.dataset.talk === 'cancel') { cancelVoice(); menu(false); $('talkBtn').focus(); }
    else if (b.dataset.talk === 'michelp') { menu(false); micHelp(); }
    else if (b.dataset.talk === 'canthear') { menu(false); micHelp('speakers'); }
    else if (b.dataset.talk === 'here') { talkHere(); $('talkBtn').focus(); }
    else if (b.dataset.talk === 'missed') { menu(false); showRecent(true); }
    else if (b.dataset.talk === 'sayas') { menu(false); sayAsSettings(); }
  });
  // Redrawn in place: the pressed control keeps the focus.
  const redraw = (sel) => { drawMenu(); $('talkMenu').querySelector(sel)?.focus(); };
  // Pointing at a submenu's row opens it where the pointer can hover, and at another row of the menu closes it (as in ☰).
  $('talkMenu').addEventListener('mouseover', (e) => {
    if (!hoverOk()) return;
    const b = e.target.closest('button'); if (!b || b.closest('.tp-sub-menu')) return;
    if (b.dataset.talkSub && !b.disabled) { if (st.subOpen !== b.dataset.talkSub) openSub(b.dataset.talkSub); } else if (st.subOpen) openSub(st.subOpen, false);
  });
  // The menu scrolled: the submenu beside it follows its row.
  $('talkMenu').addEventListener('scroll', () => { if (st.subOpen) placeSub(); });
  // ↑ ↓ through the rows (Home, End), in a submenu once in it; → opens a submenu and ← leaves it (DESIGN.md > Menus).
  $('talkMenu').addEventListener('keydown', (e) => {
    const a = document.activeElement, inSub = a?.closest('.tp-sub-menu');
    if (e.key === 'ArrowRight' && a?.dataset.talkSub) { e.preventDefault(); openSub(a.dataset.talkSub, true, true); return; }
    if (e.key === 'ArrowLeft' && inSub) { e.preventDefault(); openSub(st.subOpen, false, true); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const items = [...$('talkMenu').querySelectorAll('button:not([disabled])')].filter((x) => x.closest('.tp-sub-menu') === (inSub || null)), n = items.length, i = items.indexOf(a), down = e.key === 'ArrowDown';
    items[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : n - 1)) % n]?.focus();
  });
  document.addEventListener('mousedown', (e) => { if (!$('talkMenu').hidden && !e.target.closest('#talkWrap')) menu(false); });
  document.addEventListener('keydown', (e) => {
    if ($('talkMenu').hidden || e.key !== 'Escape') return;
    e.stopPropagation();
    if (st.subOpen) openSub(st.subOpen, false, true); else { menu(false); $('talkBtn').focus(); } // Esc leaves a submenu first
  }, true);
}

// ---------- Microphone help (#1224) ----------
// A dialog that checks, in this page, what stands between Talk and the microphone: a secure page, the browser's
// support, the page's permission, the microphones the browser sees, and a short test recording with its level. Then
// the fix steps for what it found, in this computer's words, with links to the OS settings pages, and Try again.
// All of it runs here, never in the app: the browser may be on another computer (Remote Desks). The microphone picked
// here is kept in this browser (talk:mic) and asked for as `ideal`, so one that is gone falls back to the default.
const MIC_SECS = 20; // the test recording stops by itself after this
const micVirtual = (d) => d.deviceId === 'default' || d.deviceId === 'communications'; // Chrome's stand-ins for the OS's picks
const micInputs = () => navigator.mediaDevices.enumerateDevices().then((ds) => ds.filter((d) => d.kind === 'audioinput' && !micVirtual(d)), () => []);
const micPermission = () => navigator.permissions?.query({ name: 'microphone' }).then((p) => p.state, () => '') || Promise.resolve('');
export function micStop() {
  const t = st.micTest; st.micTest = null; if (!t) return;
  t.stopped = true; clearTimeout(t.timer); cancelAnimationFrame(t.raf);
  t.stream?.getTracks().forEach((x) => x.stop()); t.ctx?.close().catch(() => {});
  const m = t.m || $('micMeter'); if (m) m.hidden = true;
  t.ended?.();
}
// The setup wizard's microphone test (#1818): the same live level as Microphone help, in meter m, until micStop or
// MIC_SECS; ended() runs when it stops. A refusal shows in the talk line with Microphone help, as askMic's does.
export async function testMic(m, ended) {
  micStop();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: micAudio(get('mic', '')) });
    micMeter(stream, () => {}, m); st.micTest.ended = ended;
    return true;
  } catch (err) { micFailed(err); return false; }
}
// Sound and microphone help (#1226): the same dialog has a Speakers part, which plays a test tone and the voice
// sample, shows whether the browser lets the page play sound, the outputs it sees and a picker, then what to check on
// the computer. part: which comes first, 'mic' (Talk's link) or 'speakers' ("Can't hear it?"). Opened for the speakers,
// the microphone is checked only when asked, so the browser does not ask for it.
export async function micHelp(part = 'mic') {
  const run = ++st.micRun, speakers = part === 'speakers';
  const micBody = `<section class="snd-part" aria-labelledby="micHead"><h3 class="snd-h" id="micHead">Microphone</h3>
    <ul class="mic-checks" id="micChecks" aria-live="polite"><li><span class="mic-ok" aria-hidden="true">…</span>${speakers ? 'Press Check the microphone to test it.' : 'Checking the microphone…'}</li></ul>
    <div class="mic-meter" id="micMeter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" hidden><i></i></div>
    <label id="micPickRow" hidden>Microphone for Talk <select id="micPick"${page.tip('talk-mic-pick')}></select></label>
    <div class="talk-note" id="micGone" hidden>The microphone picked before is not connected, so Talk uses the default.</div>
    <div class="talk-note" id="micFixHead" hidden>To fix it</div><ol class="mic-steps" id="micSteps"></ol>
    <div><button id="micAgain"${page.tip('talk-mic-again')}>${speakers ? 'Check the microphone' : 'Try again'}</button></div></section>`;
  const sndBody = `<section class="snd-part" aria-labelledby="sndHead"><h3 class="snd-h" id="sndHead">Speakers</h3>
    <div class="snd-btns"><button id="sndTone"${page.tip('talk-snd-tone')}>Play test tone</button><button id="sndSample"${page.tip('talk-snd-sample')}>Play voice sample</button></div>
    <ul class="mic-checks" id="sndChecks" aria-live="polite"><li><span class="mic-ok" aria-hidden="true">…</span>Checking the speakers…</li></ul>
    <label id="sndPickRow" hidden>Output for Read aloud <select id="sndPick"${page.tip('talk-snd-pick')}></select></label>
    <div class="talk-note">Can't hear it?</div><ol class="mic-steps" id="sndSteps"></ol></section>`;
  const body = `<div class="talk-set mic-help" id="micHelp">${speakers ? sndBody + micBody : micBody + sndBody}</div>`;
  st.sndPlayed = undefined;
  const closed = page.dialog({ title: 'Sound and microphone help', body, buttons: [{ label: 'Close', value: null }] });
  $('micAgain').onclick = () => micCheck(run);
  $('micPick').onchange = () => { set('mic', $('micPick').value); micCheck(run); };
  $('sndTone').onclick = async () => { st.sndPlayed = await sndTone(); sndCheck(run); };
  $('sndSample').onclick = async () => { st.sndPlayed = await sndSample(); sndCheck(run); };
  $('sndPick').onchange = async () => { set('speaker', $('sndPick').value); if (st.tts.ctx) await toSpeaker(st.tts.ctx); st.sndPlayed = undefined; sndCheck(run); };
  const ctx = st.tts.ctx, redraw = () => sndCheck(run);
  ctx?.addEventListener('statechange', redraw);
  sndCheck(run);
  if (!speakers) micCheck(run);
  (speakers ? $('sndTone') : $('micAgain')).focus();
  await closed;
  ctx?.removeEventListener('statechange', redraw);
  if (st.micRun === run) { st.micRun++; micStop(); sndStop(); }
}
// The Speakers part's checks and steps, drawn again after each tone, sample, pick or change of state.
async function sndCheck(run) {
  const outputs = await speakerOutputs();
  if (st.micRun !== run || !$('micHelp')) return;
  const want = get('speaker', ''), state = st.tts.ctx?.state || '', system = !!window.speechSynthesis && !natural(settings().voice);
  const canPick = canPickSpeaker(), p = { hasAudio: !!window.AudioContext, state, outputs, canPick, sink: want, system, played: st.sndPlayed };
  $('sndChecks').innerHTML = soundChecks(p).map((c) => `<li><span class="mic-ok${c.ok === true ? ' ok' : c.ok === false ? ' bad' : ''}" aria-hidden="true">${c.ok === true ? '✓' : c.ok === false ? '✗' : '?'}</span>${esc(c.text)}</li>`).join('');
  // The picker: Default, then each output the browser names an id for (none until the page may use the microphone).
  const outs = (outputs || []).filter((d) => d.deviceId && !virtualDevice(d));
  $('sndPick').innerHTML = opt('', "Default (the computer's choice)", want) + outs.map((d, i) => opt(d.deviceId, d.label || `Output ${i + 1}`, want)).join('');
  $('sndPickRow').hidden = !canPick || (!outs.length && !want);
  $('sndSteps').innerHTML = soundSteps({ mac: !!page.mac, state, system }).map((s) => `<li>${esc(s.text)}${s.open ? ` <a class="lk" href="${esc(s.open[1])}"${page.tip('talk-mic-open')}>${esc(s.open[0])}</a>` : ''}</li>`).join('');
}
// The test tone: two plain notes over about a second and a half, through Read aloud's own AudioContext and output.
// 'played' once the browser lets it play, 'blocked' when it keeps the page silent.
async function sndTone() {
  if (!window.AudioContext) return 'failed';
  stopSpeaking();
  try {
    const ctx = audioCtx();
    await toSpeaker(ctx);
    await Promise.race([ctx.resume?.(), new Promise((ok) => setTimeout(ok, 1500))]);
    if (ctx.state !== 'running') return 'blocked';
    [440, 660].forEach((freq, i) => {
      const at = ctx.currentTime + 0.02 + i * 0.7, osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.2, at + 0.03);
      gain.gain.setValueAtTime(0.2, at + 0.55);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.65);
      osc.connect(gain).connect(ctx.destination); osc.start(at); osc.stop(at + 0.7);
    });
    return 'played';
  } catch { return 'failed'; }
}
// The voice sample (the same file as the setup card's ▶), through an Audio element: the other way sound leaves the page.
async function sndSample() {
  stopSpeaking(); sndStop();
  const a = st.sndAudio = new Audio('/sounds/voice-sample.wav');
  await toSpeaker(a);
  try { await a.play(); return 'played'; } catch (err) { return err?.name === 'NotAllowedError' ? 'blocked' : 'failed'; }
}
function sndStop() { const a = st.sndAudio; st.sndAudio = null; a?.pause(); }
async function micCheck(run) {
  micStop();
  const live = () => st.micRun === run && !!$('micHelp');
  $('micAgain').disabled = true;
  const p = micPage(), want = get('mic', '');
  let permission = '', inputs = null, kind = null, stream = null;
  if (p.secure && p.hasMedia) {
    [permission, inputs] = await Promise.all([micPermission(), micInputs()]);
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: micAudio(want) }); } catch (err) { kind = micKind(err, p); }
    if (stream) [permission, inputs] = await Promise.all([micPermission(), micInputs()]); // names show once it is allowed
  } else kind = micKind(null, p);
  if (!live()) { stream?.getTracks().forEach((x) => x.stop()); return; }
  $('micAgain').disabled = false; $('micAgain').textContent = 'Try again'; $('micFixHead').hidden = false;
  if (stream) sndCheck(run); // the outputs' names show now too
  const using = stream?.getAudioTracks()[0]?.label || '';
  const draw = (level) => { $('micChecks').innerHTML = micChecks({ ...p, permission, inputs, kind, level, using }).map((c) => `<li><span class="mic-ok${c.ok === true ? ' ok' : c.ok === false ? ' bad' : ''}" aria-hidden="true">${c.ok === true ? '✓' : c.ok === false ? '✗' : '?'}</span>${esc(c.text)}</li>`).join(''); };
  draw(0);
  // The picker: Default, then each microphone; shown when there is a choice to make.
  const ins = inputs || [];
  $('micPick').innerHTML = opt('', "Default (the computer's choice)", want) + ins.map((d, i) => opt(d.deviceId, d.label || `Microphone ${i + 1}`, want)).join('');
  $('micPickRow').hidden = ins.length < 2 && !want;
  $('micGone').hidden = !want || !ins.some((d) => d.label) || ins.some((d) => d.deviceId === want);
  $('micFixHead').textContent = kind === null ? 'If the level does not move when you speak' : 'To fix it';
  $('micSteps').innerHTML = micSteps(kind, { mac: !!page.mac, permission }).map((s) => `<li>${esc(s.text)}${s.open ? ` <a class="lk" href="${esc(s.open[1])}"${page.tip('talk-mic-open')}>${esc(s.open[0])}</a>` : ''}</li>`).join('');
  if (kind === null) {
    if (st.micErr) { st.micErr = null; line({ about: 'The microphone works now. Hold the key to talk.', kind: 'ok' }); }
    micMeter(stream, draw);
  }
}
// The test recording's level, live, for MIC_SECS; the check line says so once it has heard sound.
function micMeter(stream, draw, m = $('micMeter')) {
  const t = st.micTest = { stream, peak: 0, m };
  try {
    const ctx = t.ctx = new AudioContext(), an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize); m.hidden = false;
    const tick = () => {
      if (t.stopped) return;
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const level = Math.min(1, Math.sqrt(sum / buf.length) * 6);
      m.firstElementChild.style.width = Math.round(level * 100) + '%'; m.setAttribute('aria-valuenow', String(Math.round(level * 100)));
      if (level > 0.02 && t.peak <= 0.02) draw(level);
      t.peak = Math.max(t.peak, level);
      t.raf = requestAnimationFrame(tick);
    };
    tick();
  } catch {}
  t.timer = setTimeout(micStop, MIC_SECS * 1000);
}

// ☰ > Docket settings > Talk mode: the key, the speech model and where it runs.
async function openSettings() {
  const s = settings();
  const last = st.stats.slice(-5);
  const log = await Promise.resolve(page.talkLog?.()).catch(() => null) || { rows: [] }; // Read aloud's timing (#1177)
  const body = `<div class="talk-set">
    <label>Push-to-talk key <select id="tsKey"${page.tip('talk-key')}>${keys().map(([k, n]) => opt(k, n, s.key)).join('')}</select></label>
    <label>Speech model <select id="tsModel"${page.tip('talk-model')}>${opt('base', `Quicker (${SIZES.base.webgpu} MB; ${SIZES.base.wasm} MB on the processor)`, s.model)}${opt('small', `Hears names better (${SIZES.small.webgpu} MB; ${SIZES.small.wasm} MB on the processor)`, s.model)}</select></label>
    <label>Run it on <select id="tsDevice"${page.tip('talk-device')}>${opt('auto', 'Graphics card when there is one', s.device)}${opt('wasm', 'Processor only', s.device)}</select></label>
    <div class="talk-note">Audio stays on this computer: the speech model runs in this page. Screen commands (open, next, scroll, read, go to a desk) are worked out here too; anything else goes as text to the open session, as if typed.${
st.ready ? ` The speech model runs on the ${st.device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WASM)'}${st.bytes ? `, ${Math.round(st.bytes / 1e6)} MB` : ''}.${st.gpuFailed ? ` It fell back to the processor: ${esc(st.gpuFailed)}.` : ''}` : ''}</div>
    ${last.length ? `<div class="talk-note">Last commands: ${last.map((x) => `key up → text ${x.releaseToText} ms, text → done ${x.textToAction ?? '…'} ms`).join(' · ')}</div>` : ''}
    <div class="talk-note">Read aloud's timing, the last ${log.rows.length || 10}${log.rows.length ? `:</div><ol class="talk-log">${log.rows.slice().reverse().map((r) => `<li>${esc(rowWords(r))}</li>`).join('')}</ol>` : ': nothing yet.</div>'}
    ${log.file ? `<div class="talk-note">The full log (the last 500): ${esc(log.file)}</div>` : ''}
  </div>`;
  if (await page.dialog({ title: 'Talk mode', body, buttons: [{ label: 'Cancel', value: null }, { label: 'Save', value: 'save', primary: true }] }) !== 'save') return;
  // The closed dialog keeps its fields until the next one opens.
  const v = { key: $('tsKey').value, model: $('tsModel').value, device: $('tsDevice').value };
  for (const [k, x] of Object.entries(v)) set(k, x);
  if (st.listen && st.locked) loadModel();
  showIdle();
}

// The switches as they were before: talk:on was talk mode (now Listen, #1145), and the Read aloud switch (talk:read)
// is now the level (talk:readLevel, #1148), where everyone starts on Off, those who had Read aloud on too. The lowest
// level was called Chimes, stored as 'chimes': it is Off now (#1177). A test copy always starts on Off. The "Send what I
// say at once" switch (talk:sendNow) is now "When I speak a message" (talk:readback, #1190): on is Send at once. The
// line fixes (talk:lineFixes) are on by default since #1258: a false stored before then (no menu ever set it) counts as
// unset, once (talk:lineFixesOn marks it done). The levels were renamed for what they speak (#1337): Who and why is Also
// when things finish, Open session and With its sessions are Read replies too (talk-grammar's OLD_LEVELS).
export function migrate(get, set) {
  if (!get('lineFixesOn', false)) { if (get('lineFixes', null) === false) set('lineFixes', true); set('lineFixesOn', true); }
  if (get('readback', null) === null && get('sendNow', false) === true) set('readback', 'now');
  if (get('listen', null) === null) set('listen', !!get('on', false));
  const level = get('readLevel', null);
  if (level === null) set('readLevel', 'off');
  else if (!READ_LEVELS.some(([k]) => k === level)) set('readLevel', readLevelOf(level)); // the names before #1337
}
export function start(p) {
  page = p; $ = (id) => document.getElementById(id);
  migrate(get, set);
  wireMic($('talkMic')); wireMenu();
  st.thread = (Array.isArray(get('thread', [])) ? get('thread', []) : []).filter((x) => x && typeof x.said === 'string' && Number.isFinite(x.at));
  $('talkListenCancel').onclick = () => { if (st.rec) stopRec(false); };
  $('talkReplay').onclick = () => replay();
  $('talkEarlier').onclick = () => { st.earlier = !st.earlier; drawThread(); };
  for (const b of $('talkBand').querySelectorAll('.tb-fold')) b.onclick = () => showRecent();
  $('talkRead').addEventListener('click', (e) => { if (!e.target.closest('button')) showRecent(); }); // the read line, clicked: Earlier opens or folds
  $('talkRecent').addEventListener('click', recentAct);
  // Esc folds Earlier, or puts the band away (settles it, while it stays) when nothing waits in it, unless a menu or window is open over the page (they
  // take Esc first)
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('talkBand').hidden && !st.pending && !st.rec && $('talkMenu').hidden && page.canListen()) { if (st.recentOpen) showRecent(false); else if (!st.speaking) closeBand(); } }); // closeBand only settles it while it stays (#1621)
  setInterval(() => { if (!$('talkBand').hidden) drawAgo(); }, 30000).unref?.(); // unref: the tests' pages end without it
  handsInit({ page, get, transcribe, loadModel, line, heard, partial: showPartial, liveWords, dropWaiting: () => { const p = dropPending(); p?.onCancel?.(); if (p?.boxed && page.box() === p.filled) page.box(''); }, stopSpeaking, micFailed, draw: drawHands, offBy: handsOff,
    device: () => st.device || 'wasm', speakingNow: () => !!st.playing || !!window.speechSynthesis?.speaking, recording: () => !!st.rec, chime: () => tone(true) });
  $('handsBadge')?.addEventListener('click', () => menu(true));
  $('talkYes').onclick = () => st.pending && act({ kind: 'yes' }, 'Clicked yes');
  $('talkCancel').onclick = () => act({ kind: 'cancel' }, 'Clicked cancel');
  $('talkTip').onclick = () => { menu(true); openSub('listen', true, true); };
  $('talkMicHelp').onclick = () => micHelp();
  $('talkAllowMic').onclick = async () => { line({ about: '' }); if (await askMic()) line({ about: `Microphone allowed. Hold ${keyName()} to talk.` }); };
  $('talkSendAs').onclick = async () => { const t = st.lastHeard; line({ about: '' }); if (t) { await page.send(t); line({ about: `Sent to ${titleOf(page.current())}.` }); } };
  addEventListener('keydown', onKeyDown, true); addEventListener('keyup', onKeyUp, true);
  addEventListener('blur', () => { if (st.rec) stopRec(false); });
  window.speechSynthesis?.getVoices(); // the list fills in later in some browsers
  showButton(); hint(); drawRing();
  Promise.resolve(page.testCopy).then((test) => {
    st.testCopy = !!test;
    if (test) set('readLevel', 'off');
    setLevel(get('readLevel', 'off'));
    if (get('listen', false)) setListen(true, { mic: 'offer' });
  });
  return { setListen, setLevel, setHands, handsState, setScreenLocked, setLineFixes: (on) => set('lineFixes', !!on), acting: (path, body) => acted(actedOn(path, body), actName(path, body), !!signinAct(path, body)), turnEnded, settled, userTurn, signinNeeded, childReport, speaking, skipSpeaking, showRecent, bandLine, played: st.played,

 transcribe, heard, speak, stopSpeaking, openSettings, micHelp, askMic, toSpeaker, stats: st.stats, said: st.said, state: st, keyName, settings, chooseVoice, hearSystem, onlineVoice, voicesReady, speaksFor, testMic, micStop, hearLine, hearTone, voiceMB: VOICE_MB.webgpu };
}
