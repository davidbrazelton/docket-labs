// What Docket's Start fresh offers came to (#1836): each offer to start a big cold session fresh (#1677, cold-wake.mjs),
// whether it was taken, and what that saved or what continuing cost instead. Read back from the lines Docket already
// writes to portal-events.log, so offers from before this came in count too.

// fresh: how long after an offer a fresh start of that session still counts as its answer.
export const OFFERS = { freshMs: 30 * 60000 };

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// The log's lines about offers: { at, kind: 'offered' | 'fresh' | 'here', id, tokens }. An entry is a header line
// ("<ISO>  port <n>  <what>") and its indented detail line.
export function parseOfferLog(text) {
  const out = [], lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(\S+Z)\s+port \d+\s+cold wake( fresh start| continued)?\s*$/);
    if (!h) continue;
    const d = lines[i + 1] || '', at = Date.parse(h[1]);
    if (h[2] === ' fresh start') { const m = d.match(new RegExp(`^\\s+(${ID}) -> ${ID}: (\\d+)k tokens`)); if (m) out.push({ at, kind: 'fresh', id: m[1], tokens: +m[2] * 1000 }); }
    else if (h[2] === ' continued') { const m = d.match(new RegExp(`^\\s+(${ID})`)); if (m) out.push({ at, kind: 'here', id: m[1] }); }
    else { const m = d.match(new RegExp(`\\((${ID})\\): (\\d+)k tokens, offered a fresh start`)); if (m) out.push({ at, kind: 'offered', id: m[1], tokens: +m[2] * 1000 }); }
  }
  return out;
}

// Each offer with its answer: 'fresh' (a fresh start of that session within freshMs), 'here' (Continue here, logged
// since #1836), else 'unknown' (before Continue here was logged, or Cancel). An offer repeated for the same session
// before any answer (the message sent again) counts once.
export function pairOffers(events, o = OFFERS) {
  const sorted = [...events].sort((a, b) => a.at - b.at), out = [], open = new Map(); // id -> its unanswered offer
  for (const e of sorted) {
    if (e.kind === 'offered') { if (!open.has(e.id)) { const x = { id: e.id, at: e.at, tokens: e.tokens, outcome: 'unknown' }; open.set(e.id, x); out.push(x); } continue; }
    const x = open.get(e.id);
    if (!x) continue;
    if (e.kind === 'fresh' && e.at - x.at > o.freshMs) { open.delete(e.id); continue; }
    x.outcome = e.kind; open.delete(e.id);
  }
  return out;
}

// Each offer priced at its session's model that day (#1836): the reload a Continue here paid and a fresh start's
// (cold-wake.mjs writeCost), and the session's spend that day. One with no answer logged, from before Continue here was
// logged, counts as Continue here when the session went on spending that day (inferred). rows: the usage rows; rates:
// (model, at) -> rates; ttlOf: desk id -> the cache length in seconds; titleOf: id -> title; dateOf: ms -> YYYY-MM-DD.
export function priceOffers({ offers, rows, rates, ttlOf, titleOf, dateOf, writeCost, freshTokens }) {
  const bySession = new Map();
  for (const r of rows) (bySession.get(r.SessionId) || bySession.set(r.SessionId, []).get(r.SessionId)).push(r);
  return offers.map((x) => {
    const date = dateOf(x.at), own = bySession.get(x.id) || [], day = own.filter((r) => r.Date === date);
    const client = own[0]?.Client || '';
    const main = [...day, ...own].filter((r) => r.Source === 'main').sort((a, b) => (b.Cost || 0) - (a.Cost || 0))[0];
    const rt = main ? rates(main.Model, x.at) : null, ttl = ttlOf(client);
    const dayCost = day.reduce((a, r) => a + (r.Cost || 0), 0);
    const outcome = x.outcome === 'unknown' && dayCost > 0 ? 'here' : x.outcome;
    return { id: x.id, client, date, at: x.at, tokens: x.tokens, outcome, ...(outcome !== x.outcome ? { inferred: true } : {}),
      reload: writeCost(x.tokens, rt, ttl), fresh: writeCost(freshTokens, rt, ttl), dayCost: Math.round(dayCost * 100) / 100, title: titleOf(x.id, own) };
  });
}
