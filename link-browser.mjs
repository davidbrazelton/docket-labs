// Each desk opens its links in its own browser and profile (#1862): the browsers found on this computer with their
// profiles, the profile that matches a desk's email, and a desk's saved choice checked against what is there now.
// Where browsers live and how one is started are in platform.mjs (linkBrowserPlaces, linkOpenCommand).
import fs from 'node:fs';
import path from 'node:path';
import { linkBrowserPlaces } from './platform.mjs';

// A Chromium color number (signed ARGB) as #rrggbb, or '' when there is none.
const hexColor = (n) => (typeof n === 'number' ? '#' + ((n >>> 0) & 0xffffff).toString(16).padStart(6, '0') : '');

// A Chromium browser's profiles from its Local State file: profile.info_cache has each profile's folder (the key), the
// name the browser shows, the account it is signed in to (user_name) and its color. In the browser's own order when it
// keeps one, else Default first.
export function chromiumProfiles(localState) {
  const cache = localState?.profile?.info_cache;
  if (!cache || typeof cache !== 'object') return [];
  const order = Array.isArray(localState.profile.profiles_order) ? localState.profile.profiles_order : [];
  const rank = (dir) => { const i = order.indexOf(dir); return i < 0 ? order.length + (dir === 'Default' ? 0 : 1) : i; };
  return Object.entries(cache).map(([dir, p]) => ({ dir, name: String(p?.name || dir), email: String(p?.user_name || ''),
    color: hexColor(p?.profile_highlight_color ?? p?.default_avatar_fill_color) }))
    .sort((a, b) => rank(a.dir) - rank(b.dir) || a.dir.localeCompare(b.dir, undefined, { numeric: true }));
}

// Firefox's profiles from profiles.ini: one [ProfileN] section each, started by its Name. Firefox keeps no account there.
export function firefoxProfiles(ini) {
  const out = []; let cur = null;
  for (const raw of String(ini || '').split(/\r?\n/)) {
    const line = raw.trim();
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) { cur = /^Profile\d+$/i.test(sec[1]) ? {} : null; if (cur) out.push(cur); continue; }
    const kv = /^([^=]+)=(.*)$/.exec(line);
    if (cur && kv && kv[1].trim() === 'Name') cur.name = kv[2].trim();
  }
  return out.filter((p) => p.name).map((p) => ({ dir: p.name, name: p.name, email: '', color: '' }));
}

// The browsers installed here, each with its profiles. exists and read are for tests.
export function findLinkBrowsers({ platform = process.platform, env = process.env, home = '', exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const out = [];
  for (const b of linkBrowserPlaces(platform, env, home)) {
    const exe = b.exes.find((x) => { try { return exists(x); } catch { return false; } });
    if (!exe) continue;
    let profiles = [];
    const join = platform === 'win32' ? path.win32.join : path.posix.join;
    try { profiles = b.kind === 'firefox' ? firefoxProfiles(read(b.data)) : chromiumProfiles(JSON.parse(read(join(b.data, 'Local State')))); } catch {}
    out.push({ id: b.id, name: b.name, kind: b.kind, exe, profiles });
  }
  return out;
}

// A saved choice as Docket keeps it: { browser, profile }, or null for the system's default browser.
export function cleanLinkBrowser(v) {
  if (!v || typeof v !== 'object') return null;
  const browser = String(v.browser || '').trim(), profile = String(v.profile || '').trim();
  return /^[a-z]+$/.test(browser) && profile ? { browser, profile } : null;
}

// The profile signed in to this email, in any browser, or null.
export function suggestLinkBrowser(email, browsers) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return null;
  for (const b of browsers) for (const p of b.profiles) if (p.email && p.email.toLowerCase() === e) return { browser: b.id, profile: p.dir };
  return null;
}

// What a desk's choice opens with now: { browser, profile } found here, or why not ('browser' gone, 'profile' gone).
// A profile that is gone still opens in that browser, which then uses its last-used profile.
export function resolveLinkBrowser(choice, browsers) {
  const c = cleanLinkBrowser(choice);
  if (!c) return null;
  const b = browsers.find((x) => x.id === c.browser);
  if (!b) return { missing: 'browser' };
  const p = b.profiles.find((x) => x.dir === c.profile);
  return { exe: b.exe, kind: b.kind, profile: c.profile, browserName: b.name, profileName: p?.name || '', ...(p ? {} : { missing: 'profile' }) };
}

// Whether the setup wizard needs its Browser step: more than one place a link could go.
export const browserChoiceWorthAsking = (browsers) => browsers.reduce((n, b) => n + Math.max(1, b.profiles.length), 0) > 1;

// Only web addresses are opened this way: anything else could be read by the browser as a switch.
export const isWebAddress = (url) => /^https?:\/\/[^\s]+$/i.test(String(url || ''));
