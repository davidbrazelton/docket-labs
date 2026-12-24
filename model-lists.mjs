// Each brand's model list as the brand itself gives it (#1625), and what Docket makes of it. Gear order (gears.mjs)
// and prices (pricing.json) stay hand-made, since they need judgment; this module compares the fetched lists with them.
//
// Where each list comes from (the app fetches them, server.mjs fetchModels; nothing here starts a program):
//  - Claude: the Agent SDK's supportedModels(), which lists aliases (opus, sonnet...) with the model each resolves to,
//    and models that are no alias yet (claude-fable-5-2);
//  - Codex: models_cache.json in the desk's Codex home, which Codex rewrites itself (slug, visibility list/hide);
//  - Grok: what `grok models` printed at the sign-in check, else models_cache.json in the desk's Grok home;
//  - a gateway: the names its /v1/models gave at the sign-in check.
//
// The store (state.modelLists in portal-state.json):
//  { desks: { <desk id>: { <brand>: { at, models: [{ id, name, hidden?, run?, auto? }] } } },
//    seen: { <brand>: { <id>: when Docket first saw it, or 0 for one it knew already } },
//    answers: { '<brand>:<id>': { answer, at } } }   (the new-model cards answered)
// A model Docket already knew (a gear, a price row, the picker's hand-made list) or one a newer model of its family
// replaces counts as seen at 0: it is never marked New and gets no card.
import fs from 'node:fs';
import path from 'node:path';

export const FETCH_HOURS = 3; // how often each signed-in brand's list is fetched again while Docket runs
export const NEW_DAYS = 14; // how long the model picker marks a model New after Docket first saw it

// One model, however a log or a list writes it: Bedrock's us.anthropic.claude-opus-5-5 and anthropic.…-v1:0, and a
// date suffix (claude-haiku-4-5-20251001), are the same model. So is its 1M-context variant: Bedrock lists
// us.anthropic.claude-opus-4-6-v1[1m], and the [1m] comes after the -v1 (#1715).
export const baseId = (id) => String(id || '').replace(/^(?:[a-z]{2,6}\.)?anthropic\./, '').replace(/\[1m\]$/i, '').replace(/-v\d+(?::\d+)?$/, '').replace(/-\d{8}$/, '');

// A model's family and version: claude-fable-5-2 → fable [5, 2]; gpt-6.2-sol → gpt-sol [6, 2]; grok-4.7-build-fast →
// grok-build-fast [4, 7]; grok-4.7 → grok [4, 7]. null for a name of no known shape.
export function modelParts(id) {
  const s = baseId(id);
  let m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(s);
  if (m) return { family: m[1], version: [+m[2], +(m[3] ?? 0)] };
  m = /^(gpt|grok)-(\d+(?:\.\d+)*)(?:-([a-z][\w-]*))?$/.exec(s);
  if (m) return { family: m[1] + (m[3] ? '-' + m[3] : ''), version: m[2].split('.').map(Number) };
  return null;
}
export function newerThan(a, b) {
  const pa = modelParts(a), pb = modelParts(b);
  if (!pa || !pb || pa.family !== pb.family) return false;
  for (let i = 0; i < Math.max(pa.version.length, pb.version.length); i++) {
    const x = pa.version[i] || 0, y = pb.version[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}
// Whether a newer model of the same family is also in the list.
const superseded = (id, ids) => ids.some((o) => newerThan(o, id));

// ---------- reading each brand's list: [{ id, name, hidden?, run?, auto? }] ----------
// run: the Bedrock id as the desk's own list gave it (us.anthropic.claude-opus-4-6-v1), the one that desk is sent
// (gateway.mjs modelFor), since a Bedrock desk refuses claude-… and the others refuse Bedrock's (#1715). A trailing
// [1m] is left off: the plain id is known to run on Bedrock, the 1M-context one is not.
// auto: whether Claude Code runs Auto mode on it on this desk (its supportsAutoMode, auto-gears.mjs, #1718). Claude Code
// leaves the field out for a model that can't, so it is read only when some row of the list has it.
export function claudeList(rows) {
  const out = new Map(), list = Array.isArray(rows) ? rows : [];
  const flags = list.some((r) => r?.supportsAutoMode !== undefined);
  for (const r of list) {
    if (!r || r.value === 'default') continue; // the account's default, listed again under its own name
    const raw = String(r.resolvedModel || r.value || '').replace(/\[1m\]$/i, ''), id = baseId(raw);
    if (!/^claude-/.test(id) || out.has(id)) continue;
    out.set(id, { id, name: String(r.displayName || id).slice(0, 60), ...(raw !== id && /anthropic\./.test(raw) ? { run: raw } : {}), ...(flags ? { auto: r.supportsAutoMode === true } : {}) });
  }
  return [...out.values()];
}
export const codexList = (json) => (Array.isArray(json?.models) ? json.models : []).filter((m) => m?.slug)
  .map((m) => ({ id: String(m.slug), name: String(m.display_name || m.slug).slice(0, 60), ...(m.visibility === 'hide' ? { hidden: true } : {}) }));
// printed: what `grok models` printed (its "Available models:" lines, "* grok-4.7 (default)", "- grok-4.6"); the
// cache gives the names, and the whole list when nothing was printed.
export function grokList(cache, printed = '') {
  const info = Object.fromEntries(Object.entries(cache?.models || {}).map(([id, v]) => [id, v?.info || {}]));
  const ids = [...String(printed).matchAll(/^\s*[*-]\s+([a-z][\w.-]+)/gim)].map((m) => m[1]);
  const list = ids.length ? ids : Object.keys(info);
  return [...new Set(list)].map((id) => ({ id, name: String(info[id]?.name || id).slice(0, 60), ...(info[id]?.hidden ? { hidden: true } : {}) }));
}
export const gatewayList = (ids) => [...new Set((ids || []).filter(Boolean))].map((id) => ({ id: String(id), name: String(id) }));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export const readCodexCache = (home) => (home ? readJson(path.join(home, 'models_cache.json')) : null);
export const readGrokCache = (home) => (home ? readJson(path.join(home, 'models_cache.json')) : null);

// ---------- the store ----------
export const emptyStore = (v) => ({ desks: v?.desks || {}, seen: v?.seen || {}, answers: v?.answers || {} });
// A desk's fetched list for a brand, kept with when it came. known: the ids Docket knew without fetching (gears,
// price rows, the picker's hand-made list). Returns the ids seen here for the first time that count as new.
export function recordList(store, { desk, brand, models, now = Date.now(), known = new Set() }) {
  if (!Array.isArray(models) || !models.length) return [];
  (store.desks[desk] ||= {})[brand] = { at: now, models };
  const seen = (store.seen[brand] ||= {}), ids = models.map((m) => baseId(m.id)), fresh = [];
  for (const m of models) {
    const id = baseId(m.id);
    if (id in seen) continue;
    const old = m.hidden || known.has(id) || superseded(id, ids);
    seen[id] = old ? 0 : now;
    if (!old) fresh.push(id);
  }
  return fresh;
}
export const listOf = (store, desk, brand) => store?.desks?.[desk]?.[brand] || null;
// Claude ids stored before baseId read a trailing [1m] (#1715), such as claude-opus-4-6-v1[1m] in a Bedrock desk's
// list, in seen and answers, and in a gear chosen on its card: read again as baseId writes them, so a computer that
// accepted such a card runs again after updating, without Undo. A list changed here is marked old, so the next
// sign-in check fetches it again with its run ids. Returns whether anything changed.
export function normalizeStored(store, overrides) {
  let changed = false;
  const fix = (id) => { const b = baseId(id); if (b !== id) changed = true; return b; };
  for (const lists of Object.values(store?.desks || {})) {
    const e = lists?.claude;
    if (!Array.isArray(e?.models) || !e.models.some((m) => baseId(m.id) !== m.id)) continue;
    const ids = new Set();
    e.models = e.models.map((m) => ({ ...m, id: fix(m.id) })).filter((m) => !ids.has(m.id) && ids.add(m.id));
    e.at = 0;
  }
  const seen = store?.seen?.claude || {};
  for (const k of Object.keys(seen)) {
    const b = fix(k);
    if (b === k) continue;
    seen[b] = b in seen ? Math.min(seen[b], seen[k]) : seen[k];
    delete seen[k];
  }
  const answers = store?.answers || {};
  for (const k of Object.keys(answers)) {
    if (!k.startsWith('claude:')) continue;
    const b = 'claude:' + fix(k.slice(7));
    if (b !== k) { answers[b] ||= answers[k]; delete answers[k]; }
  }
  const o = overrides?.claude;
  for (const r of Object.values(o?.replace || {})) if (r?.id) r.id = fix(r.id);
  if (o?.top?.id) { const old = o.top.id; o.top.id = fix(old); if (o.top.key === old) o.top.key = o.top.id; }
  return changed;
}
export const isNew = (store, brand, id, now = Date.now()) => { const t = store?.seen?.[brand]?.[baseId(id)]; return t > 0 && now - t < NEW_DAYS * 864e5; };
// The ids in a desk's list, hidden ones too (a hidden model still runs, as codex-auto-review does).
export const listedIds = (entry) => new Set((entry?.models || []).map((m) => baseId(m.id)));
// A desk's list entry for a model, however it is written; undefined when the list does not have it.
export const listedModel = (entry, id) => (entry?.models || []).find((m) => baseId(m.id) === baseId(id));
// The ids every desk listed for a brand (the model's name from the first desk that had it).
export function brandModels(store, brand) {
  const out = new Map();
  for (const lists of Object.values(store?.desks || {})) for (const m of lists?.[brand]?.models || []) if (!out.has(baseId(m.id))) out.set(baseId(m.id), { ...m, id: baseId(m.id) });
  return [...out.values()];
}

// ---------- gears against the list ----------
// The gears a desk can use: those whose model its list has. With no list fetched, or none of the gears in it (a list
// that came back wrong), all of them. A gear changed on a new-model card counts while its built-in model is listed:
// overrides are for every desk, so a desk without the new model runs that gear on the built-in one (gateway.mjs
// modelFor, #1715). A top gear added on a card is left out where a newer gear of its family is shown: Opus 4.6, taken
// as top gear on a card a Bedrock list once offered, is the top gear on that Bedrock desk, never above Opus 5.5.
export function listedGears(gears, entry) {
  let shown = gears;
  if (entry?.models?.length) {
    const ids = listedIds(entry), listed = gears.filter((g) => ids.has(baseId(g.id)) || (g.builtIn && ids.has(baseId(g.builtIn))));
    if (listed.length) shown = listed;
  }
  const kept = shown.filter((g) => !g.added || !shown.some((o) => newerThan(o.id, g.id)));
  return kept.length === shown.length ? shown : kept;
}
// The gear used for a wanted one: itself if listed, else the nearest listed one above it, else the highest listed.
export function nearestGear(gears, shown, gear) {
  if (!gear || shown.includes(gear)) return gear;
  return gears.slice(gears.indexOf(gear) + 1).find((g) => shown.includes(g)) || shown[shown.length - 1];
}

// ---------- prices ----------
// The period a day falls in, as costs.mjs prices a reply.
export function periodFor(prices, day) {
  const periods = prices?.pricing_periods || [];
  return periods.find((p) => day >= p.start_date && (!p.end_date || day <= p.end_date)) || [...periods].sort((a, b) => (a.start_date < b.start_date ? 1 : -1))[0] || null;
}
// Whether a model has a price row of its own on that day: not a family rate, nor the row of an older model its id
// starts with (claude-fable-5 for claude-fable-5-2).
export const ownPrice = (prices, model, day) => !!periodFor(prices, day)?.models?.[baseId(model)];
// Whether a reply's cost is an estimate: its model has no row of its own in a period that prices that brand's models
// row by row (claude-, gpt-, grok-), so it took a family rate, an older model's row, or none. A period with family
// rates only (the first one, for Claude) prices on purpose. Grok's cost is its own, so callers leave Grok out.
export function costEstimated(prices, model, day) {
  const id = baseId(model), p = periodFor(prices, day);
  if (!id || !p || p.models?.[id]) return false;
  const brand = id.split('-')[0];
  return Object.keys(p.models || {}).some((k) => k.split('-')[0] === brand);
}

// ---------- the ☰ note: the lists against the gears and prices ----------
// gearsOf(brand): the gears as Docket uses them (overrides in); usable(desk, brand, gear): the gear it falls back to.
// rows: the Usage rows, for what each unpriced model has done. Returns { brands: [{ brand, notes }], count }.
export function modelNotes({ store, brands, gearsOf, desks, usable, prices, rows = [], today, rateOf }) {
  const out = [];
  for (const brand of brands) {
    const gears = gearsOf(brand), listed = brandModels(store, brand).filter((m) => !m.hidden), ids = listed.map((m) => m.id), notes = [];
    for (const g of gears) {
      const gone = desks.filter((d) => { const e = listOf(store, d.id, brand); return e && !listedIds(e).has(baseId(g.id)); });
      for (const d of gone) { const to = usable(d, brand, g); notes.push({ kind: 'gone', gear: g.name, desk: d.name, to: to && to !== g ? to.name : '' }); }
      const newest = listed.filter((m) => newerThan(m.id, g.id)).sort((a, b) => (newerThan(a.id, b.id) ? -1 : 1))[0];
      if (newest) notes.push({ kind: 'newer', gear: g.name, key: g.key, model: newest.name, id: newest.id });
    }
    // No price of its own: a gear's model, the newest of its family, or one with use in the rows.
    const used = new Set(rows.filter((r) => (r.Brand || 'claude') === brand).map((r) => baseId(r.Model)));
    const unpriced = new Map();
    for (const m of listed) if (!ownPrice(prices, m.id, today) && (gears.some((g) => baseId(g.id) === m.id) || !superseded(m.id, ids) || used.has(m.id))) unpriced.set(m.id, m.name);
    for (const r of rows) if ((r.Brand || 'claude') === brand && r.Model && !ownPrice(prices, r.Model, r.Date || today) && !unpriced.has(baseId(r.Model))) unpriced.set(baseId(r.Model), baseId(r.Model));
    for (const [id, name] of unpriced) notes.push({ kind: 'unpriced', id, model: name, ...unpricedUse(rows.filter((r) => (r.Brand || 'claude') === brand && baseId(r.Model) === id), brand, rateOf?.(brand, id)) });
    if (notes.length) out.push({ brand, notes });
  }
  return { brands: out, count: out.reduce((n, b) => n + b.notes.length, 0) };
}
// What an unpriced model has done (turns, tokens, cost), and where the brand reports its own cost (Grok's usage.json),
// a suggested rate: the reference model's rates scaled by what was charged against what they would have cost.
// ref: { name, rates } of the model to compare with (the brand's gear of that family, else its top gear).
export function unpricedUse(rows, brand, ref) {
  const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
  const use = { turns: sum('Turns'), input: sum('InputTokens'), output: sum('OutputTokens'), cacheRead: sum('CacheRead'), cacheWrite: sum('CacheCreate') + sum('CacheCreate1h'), cost: Math.round(sum('Cost') * 100) / 100 };
  if (brand !== 'grok') return use; // the others' cost is Docket's own estimate, so it says nothing of the rate
  use.observed = true;
  const r = ref?.rates;
  if (!r || !use.cost) return use;
  const at = (use.input * r.input + use.output * r.output + use.cacheRead * (r.cacheRead || 0) + use.cacheWrite * (r.cacheWrite5m || r.input)) / 1e6;
  if (!at) return use;
  const k = use.cost / at, round = (v) => Math.round(v * k * 1000) / 1000;
  return { ...use, suggest: { ref: ref.name, share: Math.round(k * 100), input: round(r.input), output: round(r.output), ...(r.cacheRead ? { cacheRead: round(r.cacheRead) } : {}) } };
}

// ---------- new-model cards ----------
// One card per model seen for the first time (seen > 0) that is not answered yet, with the decision it needs:
//  - replace: a newer model of a gear's family: use it for that gear, or keep the gear as it is;
//  - top: a model of no gear's family: make it the brand's top gear, or keep the gears as they are.
// A model older than its family's gear, or already a gear, gets none.
export function modelOffers({ store, brands, gearsOf, brandName = (b) => b }) {
  const out = [];
  for (const brand of brands) {
    const gears = gearsOf(brand), listed = brandModels(store, brand).filter((m) => !m.hidden), ids = listed.map((m) => m.id);
    for (const m of listed) {
      if (!(store.seen?.[brand]?.[m.id] > 0) || store.answers?.[`${brand}:${m.id}`] || superseded(m.id, ids)) continue;
      if (gears.some((g) => baseId(g.id) === m.id)) continue;
      const fam = modelParts(m.id)?.family, gear = fam && gears.find((g) => modelParts(g.id)?.family === fam);
      if (gear && !newerThan(m.id, gear.id)) continue;
      const base = { brand, brandName: brandName(brand), id: m.id, name: m.name, seen: store.seen[brand][m.id] };
      out.push(gear ? { ...base, kind: 'replace', gear: { key: gear.key, name: gear.name, id: gear.id }, options: ['replace', 'keep'] }
        : { ...base, kind: 'top', top: { name: gears.at(-1)?.name || '' }, options: ['top', 'keep'] });
    }
  }
  return out;
}
// The gear overrides after answering one card: only that brand's entry, and in it only what the answer names (one
// gear's model, or the top gear); Keep as is changes nothing. offer: the server's own open card, never the page's copy.
// overrides: { <brand>: { replace: { <gear key>: { id, name } }, top: { id, name, key } } }.
export function applyOffer(overrides, offer, answer) {
  if (!offer || !offer.options.includes(answer)) throw new Error(`The answer is ${offer ? offer.options.join(' or ') : 'not for an open card'}`);
  const out = { ...overrides };
  if (answer === 'keep') return out;
  const o = { ...(out[offer.brand] || {}) };
  if (answer === 'replace') o.replace = { ...(o.replace || {}), [offer.gear.key]: { id: offer.id, name: offer.name } };
  if (answer === 'top') o.top = { id: offer.id, name: offer.name, key: modelParts(offer.id)?.family.replace(/^(gpt|grok)-/, '') || offer.id };
  out[offer.brand] = o;
  return out;
}
// The override taken back: one gear's model (key), or the top gear (key 'top').
export function dropOverride(overrides, brand, key) {
  const out = { ...overrides }, o = { ...(out[brand] || {}) };
  if (key === 'top') delete o.top; else if (o.replace?.[key]) { o.replace = { ...o.replace }; delete o.replace[key]; if (!Object.keys(o.replace).length) delete o.replace; }
  if (Object.keys(o).length) out[brand] = o; else delete out[brand];
  return out;
}

// ---------- the model picker ----------
// The models the picker offers for a desk's brand: its fetched list (hidden ones left out), each marked new while it
// is; null when nothing was fetched (the page then keeps its hand-made list).
export function pickerModels(store, desk, brand, now = Date.now()) {
  const e = listOf(store, desk, brand);
  if (!e?.models?.length) return null;
  return e.models.filter((m) => !m.hidden).map((m) => ({ id: m.id, name: m.name, ...(isNew(store, brand, m.id, now) ? { new: true } : {}) }));
}
