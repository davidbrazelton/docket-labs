// The watch check (#1354): an opt-in, per-desk second look at a writing step the exact match in watches.mjs let
// through. A small model reads the step and the desk's live watches (what, targets, "also affected by") and answers
// none, maybe or likely. likely raises the same Continue / Stop card as an exact hit, worded as a possible conflict;
// maybe gives the session a one-line note and never holds the step; none does nothing. A slow or failed call lets the
// step run. Kept apart from the server so the prompt, the parsing, the cache and the fail-open rule can be tested; the
// call itself is made by server.mjs on the desk's own sign-in.

export const CHECK_MODEL = 'claude-haiku-5-5';
export const CHECK_MS = 5000; // a call slower than this lets the step run
export const ANSWERS = ['none', 'maybe', 'likely'];
const INPUT_CLIP = 1500, CACHE_KEEP = 200;
const clipS = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

// The structured output the model must give.
export const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    conflict: { type: 'string', enum: ANSWERS },
    watch: { type: 'string', description: 'The id of the watch the step could affect, or "" for none' },
    reason: { type: 'string', description: 'One short sentence' },
  },
  required: ['conflict', 'watch', 'reason'],
  additionalProperties: false,
};

export const CHECK_SYSTEM = 'You check whether one step an AI coding session is about to take could disturb something live that the user is '
  + 'watching, such as a running test, a form taking answers or a report being counted. Each watch lists what is live, the '
  + 'files, IDs and URLs it depends on, and what else could affect it. The step was already checked for naming those '
  + 'targets exactly, and did not; look for indirect effects: a rule, filter, query, setting or shared code that would '
  + 'change what the watch measures or shows. Answer "likely" only when the step clearly changes something a watch says '
  + 'it is affected by; "maybe" when it plausibly could; "none" otherwise, which is the usual answer. Give the watch id '
  + 'for maybe and likely, and one short plain sentence as the reason.';

// The step as the model reads it: the tool and its input, clipped. The whole input for a file edit would be the file
// itself, so an edit's old and new text are clipped on their own first.
export function stepText(tool, input = {}) {
  const shown = {};
  for (const [k, v] of Object.entries(input || {})) shown[k] = typeof v === 'string' ? clipS(v, k === 'command' || /path|file/i.test(k) ? 600 : 500) : v;
  let json; try { json = JSON.stringify(shown); } catch { json = String(shown); }
  return `${tool}: ${clipS(json, INPUT_CLIP)}`;
}

// The prompt: the step, the session's title and current step, and each live watch. Never the transcript.
export function checkPrompt({ tool, input, kind, title, progress }, live) {
  const watches = (live || []).map((w) => {
    const t = w.targets || {};
    const deps = [...(t.paths || []), ...(t.ids || []), ...(t.urls || [])];
    return `- id ${w.id}: "${clipS(w.what, 120)}". Depends on: ${deps.length ? deps.map((d) => clipS(d, 200)).join('; ') : 'nothing named'}. Also affected by: ${clipS(w.also, 300) || 'nothing said'}.`;
  });
  return [
    `Session: ${clipS(title, 120) || 'Untitled'}${progress ? ` (now on: ${clipS(progress, 80)})` : ''}`,
    `Step (${kind || 'write'}): ${stepText(tool, input)}`,
    '', 'Live watches:', ...watches,
  ].join('\n');
}

// The model's answer, from structured output or text with JSON in it, checked against the live watches. Anything that
// can't be read is none (fail open). A maybe or likely that names no live watch takes the only one when there is one;
// a likely that can't name one is only a maybe, since a card needs a watch.
export function parseAnswer(raw, live = []) {
  let j = raw;
  if (typeof raw === 'string') { try { j = JSON.parse((raw.match(/\{[\s\S]*\}/) || [])[0] || 'null'); } catch { j = null; } }
  if (!j || typeof j !== 'object' || !ANSWERS.includes(j.conflict)) return { conflict: 'none', watch: null, reason: '', unread: true };
  if (j.conflict === 'none') return { conflict: 'none', watch: null, reason: clipS(j.reason, 200) };
  const id = String(j.watch || '').trim();
  const w = live.find((x) => x.id === id) || live.find((x) => id && x.what.toLowerCase() === id.toLowerCase()) || (live.length === 1 ? live[0] : null);
  return { conflict: w ? j.conflict : 'maybe', watch: w?.id || null, reason: clipS(j.reason, 200) || 'No reason given' };
}

// Run the call with a time limit; never throws. call(signal) resolves to { raw, cost }. On a timeout the signal is
// aborted so the call stops costing.
export async function runCheck(call, live, ms = CHECK_MS, now = () => Date.now()) {
  const ac = new AbortController(), t0 = now();
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r({ timeout: true }), ms); });
  try {
    const r = await Promise.race([Promise.resolve().then(() => call(ac.signal)).then((x) => ({ ok: x }), (e) => ({ error: e?.message || String(e) })), late]);
    const took = now() - t0;
    if (r.timeout) { ac.abort(); return { answer: failed(), ms: took, cost: 0, timeout: true }; }
    if (r.error) return { answer: failed(), ms: took, cost: 0, error: clipS(r.error, 200) };
    return { answer: parseAnswer(r.ok?.raw, live), ms: took, cost: r.ok?.cost || 0 };
  } finally { clearTimeout(timer); }
}
const failed = () => ({ conflict: 'none', watch: null, reason: '', failed: true });

// What a step is, for the cache: the file it writes, the command it runs, or the tool and its input for a record.
export function stepTarget(tool, input = {}, kind) {
  if (kind === 'file') return String(input.file_path || input.notebook_path || input.path || input.target_file || tool);
  if (kind === 'shell') return clipS(input.command, 300);
  let json; try { json = JSON.stringify(input); } catch { json = ''; }
  return `${tool} ${clipS(json, 300)}`;
}

// ---------- the cache, per session: { asked: { target: { sig, answer, at } }, ok: ['watch|target'] } ----------
// sig: the live watches' signature (watches.mjs watchSig), so a changed watch asks again. ok: a Continue on a
// possible-conflict card, which stops cards for that watch and target for as long as the watch is live.
export const emptyCache = () => ({ asked: {}, ok: [] });
export function cacheGet(cache, target, sig) {
  const e = cache?.asked?.[target];
  return e && e.sig === sig ? e.answer : null;
}
export function cachePut(cache, target, sig, answer, at = Date.now()) {
  const c = cache || emptyCache();
  if (answer?.failed) return c; // a timeout or error is asked again next time
  c.asked[target] = { sig, answer, at };
  const keys = Object.keys(c.asked);
  if (keys.length > CACHE_KEEP) for (const k of keys.sort((a, b) => c.asked[a].at - c.asked[b].at).slice(0, keys.length - CACHE_KEEP)) delete c.asked[k];
  return c;
}
export function markContinued(cache, watchId, target) {
  const c = cache || emptyCache(), k = `${watchId}|${target}`;
  if (!c.ok.includes(k)) c.ok.push(k);
  return c;
}
export const continued = (cache, watchId, target) => !!cache?.ok?.includes(`${watchId}|${target}`);
// Drop what belongs to watches no longer live.
export function pruneCache(cache, liveIds) {
  if (!cache) return cache;
  const ids = new Set(liveIds);
  cache.ok = (cache.ok || []).filter((k) => ids.has(k.split('|')[0]));
  if (!ids.size) cache.asked = {};
  return cache;
}

// What to do with an answer: 'card', 'note' or null. A likely on a watch and target the person already continued
// raises no card again.
export function decide(answer, cache, target) {
  if (!answer || answer.failed) return null;
  if (answer.conflict === 'likely') return continued(cache, answer.watch, target) ? null : 'card';
  if (answer.conflict === 'maybe') return 'note';
  return null;
}

// The one-line note a session gets for a maybe, with the step's own tool result.
export const maybeNote = (w, reason) => `(From Docket: this step might affect the live watch "${w?.what || 'a watch'}"${w ? ` [watch ${w.id}]` : ''}: ${reason} If it could throw off what that watch measures, tell the user before going further.)`;

// What the session is told when the person chose Stop on a possible-conflict card, or nobody answered in time.
export function possibleStopReason(w, reason, how) {
  const said = how === 'stop' ? 'The user chose Stop' : 'Nobody answered Docket\'s Continue / Stop card in time';
  return `${said}: "${w.what}" (watch ${w.id}) is live, and Docket's check found this step could affect it (${reason}). Do not make this change, and do not get the same result another way. ${how === 'stop' ? 'Tell the user in one line what you were about to do, and carry on with anything that does not touch it.' : 'Ask the user in the chat whether to go ahead, and try the step again only once they say so.'}`;
}

// ☰ > Gauges > Watch checks: rows { at, kind, answer, ms, cost, timeout, error } summed for one desk.
export function checkGauge(rows) {
  const out = { checks: 0, none: 0, maybe: 0, likely: 0, failed: 0, cost: 0, avgMs: 0, slowest: 0, byKind: {} };
  let ms = 0;
  for (const r of rows || []) {
    out.checks++;
    const a = r.timeout || r.error ? 'failed' : ANSWERS.includes(r.answer) ? r.answer : 'none';
    out[a]++;
    out.cost += r.cost || 0; ms += r.ms || 0; out.slowest = Math.max(out.slowest, r.ms || 0);
    const k = out.byKind[r.kind || 'other'] ||= { checks: 0, maybe: 0, likely: 0 };
    k.checks++; if (a === 'maybe' || a === 'likely') k[a]++;
  }
  out.avgMs = out.checks ? Math.round(ms / out.checks) : 0;
  return out;
}
