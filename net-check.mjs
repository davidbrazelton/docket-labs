// No internet, or one AI service not answering (#1745): Docket's server looks every so often, so the top bar can say
// which, and nobody switches a session to another brand when it is their own connection that went.
// Each round asks the addresses the desks on this computer use (an AI service's API, a company gateway); only when one
// gives no reply does it ask two neutral sites too, which tells "no internet" from "that service is down". Any reply
// at all counts, even "not signed in". A state changes only after two rounds in a row agree, so a blip shows nothing.
export const NET_EVERY_MS = 30_000, NET_RETRY_MS = 10_000, NET_FAILS = 2, HEARD_MS = 2 * 60_000, STATUS_EVERY_MS = 2 * 60_000;
export const NEUTRAL_URLS = ['https://www.google.com/generate_204', 'https://1.1.1.1/'];
export const SERVICE_URLS = { claude: 'https://api.anthropic.com', codex: 'https://api.openai.com', grok: 'https://api.x.ai' };
export const SERVICE_NAMES = { claude: 'Claude', codex: 'Codex', grok: 'Grok' };
export const ANTHROPIC_STATUS_URL = 'https://status.anthropic.com/api/v2/status.json';

// What to ask: [{ key, brand, name, url }], one per address. A Claude desk on a company gateway reaches that gateway
// (often only on the VPN); one on AWS Bedrock reaches AWS, which is left out. Remote desks run on their own computer.
export function netTargets(clients, brandsOf) {
  const out = new Map();
  for (const c of clients || []) {
    if (!c || c.remote) continue;
    for (const b of brandsOf(c)) {
      if (b === 'claude' && c.gateway?.url) { out.set(c.gateway.url, { key: `gw:${c.gateway.url}`, brand: b, name: `${c.name || 'a desk'}'s gateway`, url: c.gateway.url }); continue; }
      if (b === 'claude' && c.awsProfile) continue;
      const url = SERVICE_URLS[b];
      if (url && !out.has(url)) out.set(url, { key: b, brand: b, name: SERVICE_NAMES[b], url });
    }
  }
  return [...out.values()];
}

export const netStart = () => ({ state: 'ok', since: 0, missed: {}, offline: 0, down: [], incident: null });

// One round's answers → the next state. answered: { [target key]: true|false }; neutral: true when a neutral site
// answered, null when they were not asked (every target answered); heard: { [brand]: when a session last got a reply
// from it }, so a network that only lets the sessions through (a proxy) never shows as down.
export function netNext(prev, { targets, answered, neutral, heard = {}, now = Date.now() }) {
  const missed = {};
  for (const t of targets) {
    const ok = answered[t.key] || now - (heard[t.brand] || 0) < HEARD_MS;
    if (!ok) missed[t.key] = (prev.missed[t.key] || 0) + 1;
  }
  const anyMissed = Object.keys(missed).length > 0;
  const recent = Object.values(heard).some((at) => now - at < HEARD_MS);
  const offline = anyMissed && neutral === false && !recent ? prev.offline + 1 : 0;
  const down = targets.filter((t) => missed[t.key] >= NET_FAILS).map((t) => t.name);
  const state = offline >= NET_FAILS ? 'offline' : offline ? prev.state : down.length ? 'down' : 'ok';
  return { ...prev, state, since: state === prev.state ? prev.since : now, missed, offline, down: state === 'offline' ? [] : down };
}

// Anthropic's status page: its description while it reports a major or critical outage, else null. A minor one shows
// nothing, since the API mostly still works then.
export function statusIncident(json) {
  const s = json?.status;
  return s && ['major', 'critical'].includes(s.indicator) ? String(s.description || 'Major outage') : null;
}

// An error that a lost connection gives, as Claude Code, Codex and Node word it.
export const netErrorText = (text) => /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b|fetch failed|Connection error|getaddrinfo|network (error|is unreachable)|socket hang up/i.test(String(text || ''));

// What the pages get: { t: 'net', state, down, incident, since }.
export const netMessage = (n) => ({ t: 'net', state: n.state, down: n.down, incident: n.incident, since: n.since });
