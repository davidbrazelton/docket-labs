// Docket on a phone (#1794): the phone app. It reaches the computer it was paired with through the Docket relay, on
// the encrypted channel in channel.mjs (#1793), and shows that computer's shared desks: Waiting on you, the sessions,
// a session's chat, and a new session. Everything is asked of the computer (the same requests another Docket may
// make); nothing about the sessions is kept on the phone. Kept on the phone (IndexedDB): its own key, which cannot
// be read back out, and the computer it is paired with.
import { connectPhone, newDeviceKey, parsePairLink, b64u, unb64u } from './channel.mjs';

// The relay every Docket uses. A copy served from this computer for trying it (localhost) may name another with ?relay=.
const RELAY = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).get('relay')) || 'https://relay.docket.center';

// ---------- what the phone keeps ----------
const db = new Promise((resolve, reject) => {
  const r = indexedDB.open('docket-phone', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function kv(key, value) {
  const d = await db;
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', value === undefined ? 'readonly' : 'readwrite'), st = tx.objectStore('kv');
    const r = value === undefined ? st.get(key) : value === null ? st.delete(key) : st.put(value, key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function deviceKey() {
  let d = await kv('device');
  if (!d) { d = await newDeviceKey(); await kv('device', d); }
  return d;
}

// ---------- state ----------
const S = {
  host: null, // { room, hostPub (b64), hostName }
  ch: null, conn: 'off', connError: '', retry: 0,
  desks: [], deskFilter: '', view: 'waiting', open: null, // open: { id, client }
  rows: new Map(), // session id -> row (live or saved), every shared desk
  groups: {}, // desk id -> [group]
  events: new Map(), // session id -> events, for the open chat and the waiting cards
  picks: {}, // question form choices: reqId -> { question text -> label or [labels] }
  busy: false, flash: '',
};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (t) => {
  const s = Math.max(0, (Date.now() - Number(t || 0)) / 1000);
  return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
const deskName = (id) => S.desks.find((d) => d.id === id)?.name || id;

// ---------- the connection ----------
async function connect(auth = {}) {
  if (!S.host) return;
  S.conn = 'connecting'; S.connError = ''; render();
  try {
    const ch = await connectPhone({ relay: RELAY, room: S.host.room, hostPub: unb64u(S.host.hostPub), device: await deviceKey(), auth: { name: await phoneName(), ...auth } });
    S.ch = ch;
    ch.onEvent(onLive);
    ch.onClose(() => { if (S.ch !== ch) return; S.ch = null; S.conn = 'off'; render(); reconnectSoon(); });
    onHello(ch.hello);
  } catch (e) {
    S.ch = null; S.conn = 'off'; S.connError = e.message; render();
    if (e.code !== 'NOT_PAIRED_HOST') reconnectSoon();
  }
}
function onHello(h) {
  if (h.t === 'ok') {
    S.conn = 'on'; S.retry = 0; S.desks = h.desks || []; S.need = null;
    if (h.host) S.host.hostName = h.host;
    kv('host', S.host); // paired: kept from now on
    S.pairing = null;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    reloadAll();
  } else if (h.t === 'need-code') { S.conn = 'code'; S.need = h.error || 'Type the code from the authenticator app.'; }
  else if (h.t === 'refused') { S.conn = 'refused'; S.connError = h.error || 'That computer refused this phone.'; S.ch?.close(); S.ch = null; }
  else if (h.t === 'bye') { S.conn = 'refused'; S.connError = 'That computer ended the connection (Reach from anywhere was turned off, or this phone was disconnected or removed).'; }
  render();
}
let retryTimer = null;
function reconnectSoon() {
  if (retryTimer || S.conn === 'refused' || S.conn === 'code' || !S.host || document.hidden) return;
  const wait = Math.min(30000, 1500 * 2 ** S.retry++);
  retryTimer = setTimeout(() => { retryTimer = null; if (!S.ch) connect(); }, wait);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !S.ch && S.host && S.conn !== 'refused' && S.conn !== 'code') { S.retry = 0; connect(); } });
window.addEventListener('online', () => { if (!S.ch && S.host) { S.retry = 0; connect(); } });
async function phoneName() {
  const saved = await kv('name');
  if (saved) return saved;
  const p = navigator.userAgentData?.platform || (/Android/.test(navigator.userAgent) ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : '');
  return p ? `${p} phone` : 'Phone';
}
// A request to the computer: { status, json }. code: an authenticator code, for what needs one (merging).
async function ask(method, path, body, code) {
  if (!S.ch) throw new Error('Not connected to the computer');
  const r = await S.ch.request(method, path, body, code ? { code } : {});
  if (r.status >= 400) throw Object.assign(new Error(r.json?.error || `The computer answered ${r.status}`), { status: r.status, needCode: !!r.json?.needCode });
  return r.json;
}

// ---------- what the computer says ----------
async function reloadAll() {
  await Promise.all(S.desks.map(loadDesk));
  await loadWaitingEvents();
  if (S.open) await loadChat(S.open.id, S.open.client);
  render();
}
async function loadDesk(d) {
  const [list, groups] = await Promise.all([ask('GET', `/api/sessions?client=${encodeURIComponent(d.id)}`).catch(() => null), ask('GET', `/api/groups?client=${encodeURIComponent(d.id)}`).catch(() => [])]);
  if (!list) return;
  for (const [id, r] of S.rows) if (r.client === d.id) S.rows.delete(id);
  for (const r of [...(list.history || []), ...(list.live || [])]) S.rows.set(r.id, { ...r, client: r.client || d.id });
  S.groups[d.id] = (groups || []).filter((g) => !g.archived);
}
let listTimer = null;
const reloadSoon = (desk) => { clearTimeout(listTimer); listTimer = setTimeout(async () => { await Promise.all(S.desks.filter((d) => !desk || d.id === desk).map(loadDesk)); await loadWaitingEvents(); render(); }, 700); };
// The page's own test for a session that waits on the person (index.html needsYou).
function needsYou(r) {
  if (r.archived) return false;
  const opens = (r.openQ?.length || 0) + (r.asks?.length || 0);
  if (r.live) {
    const background = r.status === 'idle' && (r.heldTasks > 0 || r.background);
    return r.status === 'requires_action' || (r.unread && ((r.status === 'idle' && !background) || (r.status === 'ended' && r.lastError))) || (r.status === 'idle' && !background && opens > 0);
  }
  return !!(r.waiting || opens);
}
const waitingRows = () => [...S.rows.values()].filter(needsYou).sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
async function loadWaitingEvents() {
  const rows = waitingRows().filter((r) => r.live && r.status === 'requires_action' || r.cardOpen);
  await Promise.all(rows.slice(0, 12).map((r) => loadEvents(r.id, r.client)));
}
async function loadEvents(id, client) {
  const j = await ask('GET', `/api/sessions/${id}/events?client=${encodeURIComponent(client)}`).catch(() => null);
  if (!j) return null;
  S.events.set(id, j.events || []);
  if (j.session) S.rows.set(id, { ...S.rows.get(id), ...j.session, client: j.session.client || client });
  return j;
}
async function loadChat(id, client) {
  await loadEvents(id, client);
  ask('POST', `/api/sessions/${id}/seen?client=${encodeURIComponent(client)}`, {}).catch(() => {});
}
// Live updates from the computer, the same broadcasts its own page gets (cut to the shared desks).
function onLive(m) {
  if (m.t === 'bye' || m.t === 'ok' || m.t === 'need-code' || m.t === 'refused') return onHello(m);
  const evs = m.id && S.events.get(m.id);
  const byId = (id, k) => evs?.findIndex((e) => e.id === id && (!k || e.k === k)) ?? -1;
  switch (m.t) {
    case 'session': {
      const old = S.rows.get(m.session.id);
      S.rows.set(m.session.id, { ...old, ...m.session });
      if (m.session.status === 'requires_action' && !S.events.has(m.session.id)) loadEvents(m.session.id, m.session.client).then(render);
      break;
    }
    case 'event': if (evs) evs.push(m.ev); if (m.ev?.k === 'permission' || m.ev?.k === 'refused') loadEvents(m.id, S.rows.get(m.id)?.client).then(render); break;
    case 'delta': { const i = byId(m.evId, 'text'); if (i >= 0) evs[i] = { ...evs[i], text: (evs[i].text || '') + m.text }; break; }
    case 'replace': { const i = byId(m.ev?.id, m.ev?.k); if (i >= 0) evs[i] = m.ev; else evs?.push(m.ev); break; }
    case 'remove': { const i = byId(m.evId); if (i >= 0) evs.splice(i, 1); break; }
    case 'tool_result': { const i = byId(m.ev?.id, 'tool'); if (i >= 0) evs[i] = { ...evs[i], status: m.ev.error ? 'error' : 'done' }; break; }
    case 'permission': case 'card': { const i = byId(m.ev?.id, m.ev?.k); if (i >= 0) evs[i] = { ...evs[i], ...m.ev }; else evs?.push(m.ev); break; }
    case 'asks': { const r = S.rows.get(m.id); if (r) r.asks = m.open || []; break; }
    case 'questions': { const r = S.rows.get(m.id); if (r) r.openQ = m.open || []; break; }
    case 'waiting': { const r = S.rows.get(m.id); if (r) Object.assign(r, { waiting: m.waiting }); break; }
    case 'renamed': { const r = S.rows.get(m.id); if (r) r.title = m.title; break; }
    case 'archived': { const r = S.rows.get(m.id); if (r) r.archived = m.archived; break; }
    case 'remote-desks': S.desks = m.desks || []; reloadSoon(); break;
    case 'ended': case 'deleted': case 'groups': case 'history-ready': case 'inbox': reloadSoon(m.client); break;
    default: return;
  }
  renderSoon();
}
let frame = 0;
const renderSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };

// ---------- what waits on the person, as cards ----------
function waitingCards() {
  const cards = [];
  for (const r of waitingRows()) {
    const evs = S.events.get(r.id) || [], before = cards.length;
    for (const ev of evs) {
      if (ev.k === 'permission' && ev.state === 'pending') cards.push({ kind: ev.tool === 'AskUserQuestion' ? 'form' : 'perm', r, ev });
      if (ev.k === 'refused' && ev.card && ev.state === 'open') cards.push({ kind: 'refused', r, ev });
    }
    for (const a of r.asks || []) if (a.kind === 'merge') cards.push({ kind: 'merge', r, ask: a });
    if (cards.length === before) cards.push({ kind: 'reply', r });
  }
  return cards;
}
function cardHtml(c) {
  const r = c.r, who = `<b>${esc(r.title || 'Untitled')}</b> · ${esc(deskName(r.client))}`;
  if (c.kind === 'form') {
    const qs = c.ev.input?.questions || [], picks = S.picks[c.ev.id] ||= {};
    const body = qs.map((q, qi) => `<div class="qhead">${esc(q.question)}</div><div class="opts">${(q.options || []).map((o, oi) => {
      const on = q.multiSelect ? (picks[q.question] || []).includes(o.label) : picks[q.question] === o.label;
      return `<button class="${on ? 'pick' : ''}" data-pick="${esc(c.ev.id)}" data-q="${qi}" data-o="${oi}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ''}</button>`;
    }).join('')}</div>`).join('');
    const ready = qs.every((q) => q.multiSelect ? (picks[q.question] || []).length : picks[q.question]);
    return `<div class="card"><div class="who"><span class="kind k-q">Question</span>${who}</div>${body}
      <div class="row-btns"><button class="main-btn" data-form="${esc(c.ev.id)}" data-sid="${esc(r.id)}"${ready ? '' : ' disabled'}>Send</button><button data-open="${esc(r.id)}">Open</button></div></div>`;
  }
  if (c.kind === 'perm') {
    const input = c.ev.input?.command || c.ev.input?.file_path || c.ev.input?.url || (c.ev.input ? JSON.stringify(c.ev.input) : '');
    return `<div class="card"><div class="who"><span class="kind k-p">Permission</span>${who}</div><div class="what">${esc(c.ev.title || c.ev.label || `Wants to use ${c.ev.tool}`)}</div>
      ${input ? `<div class="cmd">${esc(String(input).slice(0, 600))}</div>` : ''}
      <div class="row-btns"><button class="main-btn" data-perm="${esc(c.ev.id)}" data-sid="${esc(r.id)}" data-allow="1">Allow</button><button data-perm="${esc(c.ev.id)}" data-sid="${esc(r.id)}" data-allow="0">Don't allow</button><button data-open="${esc(r.id)}">Open</button></div></div>`;
  }
  if (c.kind === 'refused') {
    return `<div class="card"><div class="who"><span class="kind k-p">Allow?</span>${who}</div><div class="what">${esc(c.ev.does || c.ev.why || 'Wants to take a step that was stopped:')}</div>
      ${c.ev.step ? `<div class="cmd">${esc(String(c.ev.step).slice(0, 600))}</div>` : ''}
      <div class="row-btns"><button class="main-btn" data-refused="${esc(c.ev.id)}" data-sid="${esc(r.id)}" data-act="allow">Allow once</button><button data-refused="${esc(c.ev.id)}" data-sid="${esc(r.id)}" data-act="deny">Don't allow</button></div></div>`;
  }
  if (c.kind === 'merge') {
    const prs = c.ask.waitsFor?.prs || [];
    return `<div class="card"><div class="who"><span class="kind k-m">Merge</span>${who}</div><div class="what">${prs.length ? `Pull request${prs.length > 1 ? 's' : ''} ${prs.map((n) => `#${n}`).join(', ')} ready to merge.` : 'Ready to merge.'}</div>
      <div class="row-btns"><button class="main-btn" data-merge="${esc(r.id)}">Merge</button><button data-open="${esc(r.id)}">Look first</button></div>
      <div class="muted" style="font-size:13px;margin-top:6px">Merging asks for a code from the authenticator app.</div></div>`;
  }
  const said = r.openQ?.length ? r.openQ.map((q) => `Q${q.q}: ${q.text}`).join('\n') : r.asking || r.unreadSaid || r.said || (r.lastError ? `Stopped: ${r.lastError}` : 'Waiting for your reply.');
  return `<div class="card"><div class="who"><span class="kind k-q">${r.openQ?.length ? 'Question' : 'Reply'}</span>${who}</div><div class="what" style="white-space:pre-wrap">${esc(String(said).slice(0, 400))}</div>
    <div class="row-btns"><button class="main-btn" data-open="${esc(r.id)}">Open</button></div></div>`;
}

// ---------- the screens ----------
function connHtml() {
  const name = esc(S.host?.hostName || 'Computer');
  return S.conn === 'on' ? `<span class="conn on">${name}</span>` : S.conn === 'connecting' ? `<span class="conn">Connecting…</span>` : `<span class="conn off">${name}</span>`;
}
function tabsHtml() {
  const n = waitingRows().length;
  const t = (v, ic, label, badge) => `<button data-view="${v}" class="${S.view === v ? 'on' : ''}"><span class="ic">${ic}</span>${label}${badge ? `<span class="badge">${badge}</span>` : ''}</button>`;
  return `<nav class="tabs">${t('waiting', '◉', 'Waiting', n)}${t('sessions', '☰', 'Sessions')}${t('new', '＋', 'New')}</nav>`;
}
function screenUnpaired() {
  return `<div class="top"><h1>Docket</h1></div><div class="body"><div class="card"><p><b>Pair this phone with your computer.</b></p>
    <p class="muted">On the computer with your desks, open ☰ › Desks › Remote Desks › <b>Phones</b> › <b>Add a phone</b>, and point this phone's camera at the code it shows. Or paste the link from under the code here:</p>
    <div class="field"><input id="pairLink" type="url" placeholder="https://phone.docket.center/#pair=…" autocomplete="off"></div>
    <button class="main-btn" id="pairGo">Pair</button>${S.flash ? `<p class="err">${esc(S.flash)}</p>` : ''}</div></div>`;
}
function screenPair() {
  return `<div class="top"><h1>Connect to your computer</h1></div><div class="body"><div class="card">
    <p class="muted">Type the 6-digit code your authenticator app shows for Docket.</p>
    <div class="field"><input id="code" class="big-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"></div>
    <div class="field"><label for="pname">Name for this phone</label><input id="pname" value="${esc(S.pairName || '')}" maxlength="60"></div>
    <button class="main-btn" id="codeGo" style="width:100%">Connect</button>
    ${S.need ? `<p class="err">${esc(S.need)}</p>` : ''}${S.connError ? `<p class="err">${esc(S.connError)}</p>` : ''}
    <p class="muted" style="font-size:13px">This phone stays trusted for 30 days. Merging asks for a code each time.</p></div></div>`;
}
function screenCode() {
  return `<div class="top"><h1>Code needed</h1>${connHtml()}</div><div class="body"><div class="card">
    <p>${esc(S.need || 'Type the code from the authenticator app.')}</p>
    <div class="field"><input id="code" class="big-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"></div>
    <button class="main-btn" id="codeSend" style="width:100%">Connect</button></div></div>`;
}
function screenRefused() {
  return `<div class="top"><h1>Docket</h1></div><div class="body"><div class="card"><p class="err">${esc(S.connError)}</p>
    <div class="row-btns"><button class="main-btn" id="retry">Try again</button><button id="forget">Pair again</button></div></div></div>`;
}
function screenWaiting() {
  const cards = waitingCards();
  const body = cards.length ? cards.map(cardHtml).join('') : `<p class="empty">${S.conn === 'on' ? 'Nothing waits on you.' : 'Not connected yet.'}</p>`;
  return `<div class="top"><h1>Waiting on you</h1>${connHtml()}</div><div class="body">${connBanner()}${body}</div>${tabsHtml()}`;
}
function rowDot(r) {
  if (needsYou(r)) return r.lastError ? 'd-err' : 'd-q';
  if (r.live && (r.status === 'running' || r.status === 'starting')) return 'd-run';
  return '';
}
function rowSub(r) {
  if (r.live && (r.status === 'running' || r.status === 'starting')) return r.progress || 'working…';
  if (needsYou(r)) return r.asking || r.unreadSaid || r.said || 'waiting on you';
  return r.said || '';
}
function screenSessions() {
  const rows = [...S.rows.values()].filter((r) => !r.archived && !r.quiet && (!S.deskFilter || r.client === S.deskFilter)).sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
  const working = rows.filter((r) => r.live && ['running', 'starting', 'requires_action'].includes(r.status) || needsYou(r)), rest = rows.filter((r) => !working.includes(r)).slice(0, 60);
  const chips = S.desks.length > 1 ? `<div class="chips"><button data-desk="" class="${S.deskFilter ? '' : 'on'}">All desks</button>${S.desks.map((d) => `<button data-desk="${esc(d.id)}" class="${S.deskFilter === d.id ? 'on' : ''}">${esc(d.name)}</button>`).join('')}</div>` : '';
  const row = (r) => `<button class="srow" data-open="${esc(r.id)}"><span class="dot ${rowDot(r)}"></span><span style="min-width:0"><div class="t">${esc(r.title || 'Untitled')}</div><div class="s">${esc(S.desks.length > 1 ? `${deskName(r.client)} · ` : '')}${esc(rowSub(r))}</div></span><span class="when">${ago(r.lastModified)}</span></button>`;
  const body = !rows.length ? `<p class="empty">${S.conn === 'on' ? 'No sessions yet.' : 'Not connected yet.'}</p>`
    : (working.length ? `<div class="grp">Now</div>${working.map(row).join('')}` : '') + (rest.length ? `<div class="grp">Earlier</div>${rest.map(row).join('')}` : '');
  return `<div class="top"><h1>Sessions</h1>${connHtml()}</div><div class="body">${connBanner()}${chips}${body}</div>${tabsHtml()}`;
}
// A reply's text with the little markdown sessions use: code blocks, `code`, **bold**, paragraphs.
function textHtml(t) {
  const parts = String(t || '').split(/```[^\n]*\n?/);
  return parts.map((p, i) => i % 2 ? `<pre>${esc(p.replace(/\n$/, ''))}</pre>` : p.split(/\n{2,}/).filter((x) => x.trim()).map((para) =>
    `<p>${esc(para).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>')}</p>`).join('')).join('');
}
function chatHtml(r, evs) {
  const out = [];
  let steps = [];
  const flush = () => { if (steps.length) out.push(`<div class="steps">${steps.length > 3 ? `✓ ${steps.length} steps · ` : ''}${steps.slice(-3).map((s) => `${s.status === 'error' ? '✗' : s.status === 'running' ? '…' : '✓'} ${esc(s.label || s.name)}`).join('<br>')}</div>`); steps = []; };
  for (const ev of evs) {
    if (ev.k === 'tool') { steps.push(ev); continue; }
    if (ev.k === 'permission' && ev.state === 'pending') { flush(); out.push(cardHtml({ kind: ev.tool === 'AskUserQuestion' ? 'form' : 'perm', r, ev })); continue; }
    if (ev.k === 'refused' && ev.card && ev.state === 'open') { flush(); out.push(cardHtml({ kind: 'refused', r, ev })); continue; }
    if (ev.k === 'user' && !ev.from) { flush(); out.push(`<div class="msg me">${esc(ev.text)}</div>`); continue; }
    if (ev.k === 'text' && ev.text) { flush(); out.push(`<div class="msg ai">${textHtml(ev.text)}</div>`); continue; }
    if (ev.k === 'error') { flush(); out.push(`<div class="note err">${esc(ev.text || ev.message || 'Error')}</div>`); }
  }
  flush();
  for (const a of r.asks || []) if (a.kind === 'merge') out.push(cardHtml({ kind: 'merge', r, ask: a }));
  return out.join('') || '<p class="empty">Nothing here yet.</p>';
}
function screenChat() {
  const r = S.rows.get(S.open.id) || { id: S.open.id, client: S.open.client }, evs = S.events.get(r.id) || [];
  const run = r.live && (r.status === 'running' || r.status === 'starting');
  const state = run ? `<div class="working run"><span>● Working…</span><button id="stop">Stop</button></div>` : needsYou(r) ? '<div class="working q"><span>● Waiting on you</span></div>' : '';
  return `<div class="top"><button class="back" data-back="1" aria-label="Back">‹</button><h1>${esc(r.title || 'Session')}</h1>${connHtml()}</div>
    <div class="body" id="chatBody">${connBanner()}${chatHtml(r, evs)}</div>${state}
    <div class="compose"><textarea id="msg" rows="1" placeholder="Message">${esc(S.draft || '')}</textarea><button class="main-btn" id="send" aria-label="Send">↑</button></div>`;
}
function screenNew() {
  const desk = S.newDesk && S.desks.some((d) => d.id === S.newDesk) ? S.newDesk : S.desks[0]?.id;
  const groups = S.groups[desk] || [];
  return `<div class="top"><h1>New session</h1>${connHtml()}</div><div class="body">${connBanner()}
    ${S.desks.length > 1 ? `<div class="field"><label for="nDesk">Desk</label><select id="nDesk">${S.desks.map((d) => `<option value="${esc(d.id)}"${d.id === desk ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>` : ''}
    ${groups.length ? `<div class="field"><label for="nGroup">Group</label><select id="nGroup"><option value="">No group</option>${groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}</select></div>` : ''}
    <div class="field"><label for="nText">What should it do?</label><textarea id="nText" placeholder="Tap the microphone on the keyboard to talk">${esc(S.newText || '')}</textarea></div>
    <button class="main-btn" id="nStart" style="width:100%"${S.conn === 'on' ? '' : ' disabled'}>Start</button>${S.flash ? `<p class="err">${esc(S.flash)}</p>` : ''}</div>${tabsHtml()}`;
}
function connBanner() {
  if (S.conn === 'on') return S.flash && S.view !== 'new' ? `<p class="note err">${esc(S.flash)}</p>` : '';
  return `<p class="note">${S.conn === 'connecting' ? 'Connecting to your computer…' : esc(S.connError || 'Not connected.')} ${S.conn === 'off' ? '<button id="retry" style="min-height:32px;padding:2px 12px">Connect</button>' : ''}</p>`;
}
function render() {
  const app = $('#app'), keep = document.activeElement?.id, scroll = $('#chatBody'), atEnd = scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
  const old = { msg: $('#msg')?.value, nText: $('#nText')?.value, pname: $('#pname')?.value, code: $('#code')?.value };
  if (old.msg !== undefined) S.draft = old.msg;
  if (old.nText !== undefined) S.newText = old.nText;
  if (old.pname !== undefined) S.pairName = old.pname;
  app.innerHTML = !S.host && !S.pairing ? screenUnpaired() : S.pairing ? screenPair() : S.conn === 'refused' ? screenRefused() : S.conn === 'code' ? screenCode()
    : S.open ? screenChat() : S.view === 'sessions' ? screenSessions() : S.view === 'new' ? screenNew() : screenWaiting();
  if (old.code && $('#code')) $('#code').value = old.code;
  if (keep && document.getElementById(keep)) { const el = document.getElementById(keep); el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
  const chat = $('#chatBody');
  if (chat && (atEnd || !scroll || S.scrollChat)) { chat.scrollTop = chat.scrollHeight; S.scrollChat = false; }
}

// ---------- what the person does ----------
async function act(fn) {
  if (S.busy) return;
  S.busy = true; S.flash = '';
  try { await fn(); } catch (e) { S.flash = e.message; } finally { S.busy = false; render(); }
}
// A code from the authenticator app, asked for in a sheet. Resolves the code, or null.
function askCode(why) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'sheet-scrim';
    d.innerHTML = `<div class="sheet"><h2>Code needed</h2><p class="muted">${esc(why)}</p><div class="field"><input id="sheetCode" class="big-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"></div>
      <div class="row-btns"><button class="main-btn" id="sheetOk">Merge</button><button id="sheetNo">Cancel</button></div></div>`;
    document.body.append(d);
    const done = (v) => { d.remove(); resolve(v); };
    d.querySelector('#sheetCode').focus();
    d.querySelector('#sheetOk').onclick = () => done(d.querySelector('#sheetCode').value.replace(/\D/g, '') || null);
    d.querySelector('#sheetNo').onclick = () => done(null);
    d.onclick = (e) => { if (e.target === d) done(null); };
  });
}
async function send(id, client, text, code) {
  let r = await ask('POST', `/api/sessions/${id}/send?client=${encodeURIComponent(client)}`, { text }, code);
  if (r?.coldOffer) r = await ask('POST', `/api/sessions/${id}/send?client=${encodeURIComponent(client)}`, { text, coldOk: true }, code);
  if (r?.id) {
    S.rows.set(r.id, { ...S.rows.get(id), ...r, client: r.client || client });
    if (r.id !== id && S.open?.id === id) S.open = { id: r.id, client };
    await loadEvents(r.id, client);
  }
}
async function merge(id) {
  const r = S.rows.get(id);
  const code = await askCode('Merging from a phone needs the code your authenticator app shows for Docket now.');
  if (!code) return;
  await send(id, r.client, 'merge', code);
  S.flash = '';
}
async function openChat(id) {
  const r = S.rows.get(id);
  S.open = { id, client: r?.client || S.desks[0]?.id }; S.draft = ''; S.scrollChat = true;
  render();
  await loadChat(id, S.open.client);
  S.scrollChat = true; render();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.view) { S.view = b.dataset.view; S.flash = ''; return render(); }
  if (b.dataset.back) { S.open = null; return render(); }
  if (b.dataset.open) return openChat(b.dataset.open);
  if (b.dataset.desk !== undefined) { S.deskFilter = b.dataset.desk; return render(); }
  if (b.dataset.pick) {
    const ev = [...S.events.values()].flat().find((x) => x.id === b.dataset.pick && x.k === 'permission');
    const q = ev?.input?.questions?.[Number(b.dataset.q)], o = q?.options?.[Number(b.dataset.o)];
    if (!q || !o) return;
    const picks = S.picks[ev.id] ||= {};
    if (q.multiSelect) { const l = new Set(picks[q.question] || []); l.has(o.label) ? l.delete(o.label) : l.add(o.label); picks[q.question] = [...l]; } else picks[q.question] = o.label;
    return render();
  }
  if (b.dataset.form) {
    const ev = (S.events.get(b.dataset.sid) || []).find((x) => x.id === b.dataset.form), picks = S.picks[b.dataset.form] || {};
    const answers = Object.fromEntries((ev?.input?.questions || []).map((q) => [q.question, Array.isArray(picks[q.question]) ? picks[q.question].join(', ') : picks[q.question]]));
    return act(async () => { await ask('POST', `/api/sessions/${b.dataset.sid}/permission?client=${encodeURIComponent(S.rows.get(b.dataset.sid)?.client)}`, { reqId: b.dataset.form, allow: true, answers }); await loadEvents(b.dataset.sid, S.rows.get(b.dataset.sid)?.client); });
  }
  if (b.dataset.perm) return act(async () => { await ask('POST', `/api/sessions/${b.dataset.sid}/permission?client=${encodeURIComponent(S.rows.get(b.dataset.sid)?.client)}`, { reqId: b.dataset.perm, allow: b.dataset.allow === '1' }); await loadEvents(b.dataset.sid, S.rows.get(b.dataset.sid)?.client); });
  if (b.dataset.refused) return act(async () => { await ask('POST', `/api/sessions/${b.dataset.sid}/refused-card?client=${encodeURIComponent(S.rows.get(b.dataset.sid)?.client)}`, { note: b.dataset.refused, act: b.dataset.act }); await loadEvents(b.dataset.sid, S.rows.get(b.dataset.sid)?.client); });
  if (b.dataset.merge) return act(() => merge(b.dataset.merge));
  if (b.id === 'send') {
    const text = $('#msg').value.trim(); if (!text || !S.open) return;
    const { id, client } = S.open;
    return act(async () => {
      if (/^\s*merge\b/i.test(text)) {
        const code = await askCode('Merging from a phone needs the code your authenticator app shows for Docket now.');
        if (!code) return;
        await send(id, client, text, code);
      } else await send(id, client, text);
      S.draft = ''; $('#msg').value = ''; S.scrollChat = true;
    });
  }
  if (b.id === 'stop' && S.open) return act(() => ask('POST', `/api/sessions/${S.open.id}/interrupt?client=${encodeURIComponent(S.open.client)}`, {}));
  if (b.id === 'nStart') {
    const client = $('#nDesk')?.value || S.desks[0]?.id, text = $('#nText').value.trim(), groupId = $('#nGroup')?.value || undefined;
    if (!text) { S.flash = 'Say what the session should do.'; return render(); }
    return act(async () => {
      const r = await ask('POST', '/api/sessions', { client, text, ...(groupId ? { groupId } : {}) });
      S.newText = ''; S.rows.set(r.id, { ...r, client: r.client || client });
      await openChat(r.id);
    });
  }
  if (b.id === 'retry') { S.retry = 0; S.conn = 'off'; return connect(); }
  if (b.id === 'forget') return act(async () => { await kv('host', null); S.host = null; S.conn = 'off'; S.connError = ''; });
  if (b.id === 'pairGo') {
    const p = parsePairLink($('#pairLink').value);
    if (!p) { S.flash = 'That is not a Docket pairing link. Copy it again from under the code on the computer.'; return render(); }
    return startPairing(p);
  }
  if (b.id === 'codeGo') {
    const code = $('#code').value.replace(/\D/g, ''), name = $('#pname').value.trim();
    if (code.length !== 6) { S.need = 'Type the 6 digits the authenticator app shows.'; return render(); }
    return act(async () => {
      if (name) await kv('name', name);
      if (S.ch) { await S.ch.send({ t: 'code', code }); return; } // a wrong code, typed again on the same channel
      const p = S.pairing;
      S.host = { room: p.room, hostPub: b64u(p.hostPub), hostName: '' };
      await connect({ pair: p.secret, code });
      if (S.conn === 'refused' || S.conn === 'off') S.host = (await kv('host')) || null; // not paired: the computer kept before, if any
    });
  }
  if (b.id === 'codeSend') {
    const code = $('#code').value.replace(/\D/g, '');
    if (code.length !== 6) return;
    return act(() => S.ch ? S.ch.send({ t: 'code', code }) : connect({ code }));
  }
});
document.addEventListener('change', (e) => { if (e.target.id === 'nDesk') { S.newDesk = e.target.value; render(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'code') { e.preventDefault(); ($('#codeGo') || $('#codeSend'))?.click(); } });
document.addEventListener('input', (e) => { if (e.target.id === 'msg') { e.target.style.height = 'auto'; e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px'; } });
function startPairing(p) {
  S.ch?.close(); S.ch = null; S.conn = 'off'; S.need = ''; S.connError = ''; S.flash = '';
  S.pairing = p;
  phoneName().then((n) => { S.pairName ||= n; const el = $('#pname'); if (el && !el.value) el.value = S.pairName; });
}

// ---------- start ----------
(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  S.host = (await kv('host').catch(() => null)) || null;
  const p = parsePairLink(location.hash);
  if (p) {
    // the QR code opened this page: it names this computer and a one-time secret
    if (!S.host || S.host.room !== p.room) S.pairing = p; else history.replaceState(null, '', location.pathname + location.search);
    if (S.pairing) startPairing(p);
  }
  render();
  if (S.host && !S.pairing) connect();
})();
