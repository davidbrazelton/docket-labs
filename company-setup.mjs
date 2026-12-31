// A company's setup page (#1319): a company publishes, on a page of its own (a wiki page read through the desk's
// connector), a setup block in the format docs/company-setup.md describes. A session hands it to Docket with the
// company_setup tool; Docket checks it here, shows every change on a card, and applies it on the person's click.
// Docket knows no company: only this format. The pure parts live here so the tests can try them: reading and checking
// the block, the difference between two versions, and what applying it would change (nothing, once applied).
import crypto from 'node:crypto';
import { ruleError } from './terminal-commands.mjs';

export const FORMAT = 1;
export const GEAR_KEYS = ['opus', 'sonnet', 'haiku'];
// The variables a desk's own env sets a gear's model ID with, when Claude is not reached through a gateway.
export const MODEL_ENV = { opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL', sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL', haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL' };
const GEAR_NAME = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const MAX_TEXT = 200, MAX_MD = 20000, MAX_LIST = 50;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const plainText = (v) => typeof v === 'string' || typeof v === 'number';
const isFull = (p) => /^([a-zA-Z]:[\\/]|[\\/]|~([\\/]|$))/.test(p);
const httpsUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:'; } catch { return false; } };

// ---------- finding the block ----------
const decode = (s) => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
// The setup block out of what a session read: the block itself (an object or its JSON text), or a whole page holding
// it in a fenced code block (Markdown), a code macro (Confluence's storage format) or a <pre>/<code> element. The
// block is the JSON object with "docketSetup". -> { block } or { error }.
export function findBlock(input) {
  if (isObj(input)) return { block: input };
  const text = String(input ?? '').replace(/^﻿/, '').trim();
  if (!text) return { error: 'The setup block is empty.' };
  const tries = [text];
  for (const m of text.matchAll(/```[\w-]*[^\S\n]*\r?\n([\s\S]*?)```/g)) tries.push(m[1]);
  for (const m of text.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) tries.push(m[1]);
  for (const m of text.matchAll(/<(pre|code)\b[^>]*>([\s\S]*?)<\/\1>/gi)) tries.push(decode(m[2]));
  let bad = '';
  for (const t of tries) {
    let j; try { j = JSON.parse(t.trim()); } catch (e) { if (/"docketSetup"/.test(t)) bad ||= e.message; continue; }
    if (isObj(j) && 'docketSetup' in j) return { block: j };
  }
  return { error: bad ? `The setup block is not valid JSON: ${bad}` : 'No setup block found: it is a JSON object with "docketSetup": 1, in a code block on the page.' };
}

// ---------- secrets ----------
// A setup page is read by everyone who can open it, so it holds nothing secret: each person signs in themselves.
// Values that look like keys, tokens or passwords are refused, as are fields named like one (an MCP server's
// variable may name one as ${NAME}, filled in from the person's own environment).
const SECRET_NAME = /secret|passw(or)?d|\bpwd\b|token|api[-_]?key|apikey|private[-_]?key|credential|access[-_]?key|session[-_]?key|bearer|cookie|^authorization$/i;
const SECRET_VALUE = [
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY/, 'a private key'],
  [/\b(sk|rk)-[A-Za-z0-9_-]{16,}/, 'an API key'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}/, 'a GitHub token'],
  [/\bxox[abposr]-[\w-]{10,}/, 'a Slack token'],
  [/\bglpat-[\w-]{16,}/, 'a GitLab token'],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\./, 'a signed token (JWT)'],
  [/^[a-z][\w+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i, 'an address with a password in it'],
  [/\bbearer\s+\S{12,}/i, 'a bearer token'],
  [/[?&](token|key|sig|signature|password|secret|code|access_token)=[^&\s#]{8,}/i, 'an address with a key in it'],
];
const REFERENCE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
// A run of 32 or more letters and digits, with capitals, small letters and digits all in it: a key, not a word or an ID.
const randomRun = (s) => String(s).split(/[\s"',;]+/).some((w) => w.length >= 32 && /^[A-Za-z0-9+/_=-]+$/.test(w) && /[A-Z]/.test(w) && /[a-z]/.test(w) && /\d/.test(w));
export function findSecrets(v, at = '') {
  const out = [];
  const walk = (x, where, key) => {
    if (Array.isArray(x)) return x.forEach((y, i) => walk(y, `${where}[${i}]`, key));
    if (isObj(x)) return Object.entries(x).forEach(([k, y]) => walk(y, where ? `${where}.${k}` : k, k));
    if (!plainText(x)) return;
    const s = String(x).trim();
    if (!s || REFERENCE.test(s)) return;
    if (key && SECRET_NAME.test(key)) return out.push(`${where} is named like a secret`);
    const hit = SECRET_VALUE.find(([re]) => re.test(s));
    if (hit) return out.push(`${where} looks like ${hit[1]}`);
    if (randomRun(s)) out.push(`${where} looks like a key or token`);
  };
  walk(v, at);
  return out;
}

// ---------- checking the block ----------
// Each level's known fields; anything else is refused, so a typo is not quietly ignored.
const FIELDS = {
  '': ['docketSetup', 'name', 'version', 'contact', 'claude', 'plugins', 'rules', 'mcpServers'],
  claude: ['aws', 'gateway', 'models'],
  'claude.aws': ['profile', 'region', 'ssoStartUrl', 'ssoRegion', 'accountId', 'roleName'],
  'claude.gateway': ['url'],
  'claude.models': GEAR_KEYS,
  plugins: ['marketplaces', 'install'],
  marketplace: ['name', 'source', 'subfolder'],
  rules: ['claudeMd', 'allow', 'autoModeAllow', 'trustedFolders'],
  mcp: ['type', 'url', 'headers', 'command', 'args', 'env'],
};
const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
const NAME = /^[\w.-]{1,64}$/;

// The block checked and tidied: { setup } or { error, errors }. input: as findBlock takes it.
export function parseSetup(input) {
  const found = findBlock(input);
  if (found.error) return { error: found.error, errors: [found.error] };
  const b = found.block, errors = [];
  const unknown = (o, level, at = level) => { for (const k of Object.keys(o)) if (!FIELDS[level].includes(k)) errors.push(`${at ? at + '.' : ''}${k} is not a setup field (known here: ${FIELDS[level].join(', ')})`); };
  const text = (v, at, { need = false, max = MAX_TEXT } = {}) => {
    if (v === undefined || v === null || v === '') { if (need) errors.push(`${at} is missing`); return undefined; }
    if (!plainText(v)) { errors.push(`${at} must be text`); return undefined; }
    const s = String(v).trim();
    if (s.length > max) { errors.push(`${at} is longer than ${max} characters`); return undefined; }
    if (max <= MAX_TEXT && /[\r\n]/.test(s)) { errors.push(`${at} must be on one line`); return undefined; }
    return s || (need ? (errors.push(`${at} is missing`), undefined) : undefined);
  };
  const list = (v, at, check) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) { errors.push(`${at} must be a list`); return undefined; }
    if (v.length > MAX_LIST) { errors.push(`${at} has more than ${MAX_LIST} entries`); return undefined; }
    const out = [];
    v.forEach((x, i) => { const s = text(x, `${at}[${i}]`, { need: true, max: 500 }); if (s === undefined) return; const bad = check?.(s); if (bad) errors.push(`${at}[${i}]: ${bad}`); else if (!out.includes(s)) out.push(s); });
    return out.length ? out : undefined;
  };
  const obj = (v, at) => { if (v === undefined) return undefined; if (!isObj(v)) { errors.push(`${at} must be an object`); return undefined; } return v; };

  unknown(b, '');
  if (b.docketSetup !== FORMAT) errors.push(`docketSetup must be ${FORMAT} (the format version this Docket reads)${b.docketSetup > FORMAT ? '; this setup is for a newer Docket: update Docket first' : ''}`);
  const setup = { docketSetup: FORMAT, name: text(b.name, 'name', { need: true }), version: text(b.version, 'version', { need: true }) };
  const contact = text(b.contact, 'contact', { max: 500 });
  if (contact) setup.contact = contact;

  const c = obj(b.claude, 'claude');
  if (c) {
    unknown(c, 'claude');
    const claude = {};
    const aws = obj(c.aws, 'claude.aws'), gw = obj(c.gateway, 'claude.gateway');
    if (aws && gw) errors.push('claude has both aws and gateway: Claude is reached one way, so give one of them');
    if (aws) {
      unknown(aws, 'claude.aws');
      const a = { profile: text(aws.profile, 'claude.aws.profile', { need: true }), region: text(aws.region, 'claude.aws.region', { need: true }) };
      if (a.profile && !NAME.test(a.profile)) errors.push('claude.aws.profile: letters, digits, dot, dash and underscore only');
      if (a.region && !REGION.test(a.region)) errors.push(`claude.aws.region: ${a.region} is not an AWS region, like us-east-1`);
      const sso = ['ssoStartUrl', 'ssoRegion', 'accountId', 'roleName'], given = sso.filter((k) => aws[k] !== undefined && aws[k] !== '');
      if (given.length && given.length < sso.length) errors.push(`claude.aws: give all of ${sso.join(', ')} for Docket to write the profile, or none of them when each person sets the profile up themselves (missing: ${sso.filter((k) => !given.includes(k)).join(', ')})`);
      else if (given.length) {
        for (const k of sso) a[k] = text(aws[k], `claude.aws.${k}`, { need: true });
        if (a.ssoStartUrl && !httpsUrl(a.ssoStartUrl)) errors.push('claude.aws.ssoStartUrl must be an https:// address');
        if (a.ssoRegion && !REGION.test(a.ssoRegion)) errors.push(`claude.aws.ssoRegion: ${a.ssoRegion} is not an AWS region`);
        if (a.accountId && !/^\d{12}$/.test(a.accountId)) errors.push('claude.aws.accountId is the 12-digit AWS account number');
        if (a.roleName && !/^[\w+=,.@-]{1,64}$/.test(a.roleName)) errors.push('claude.aws.roleName is not an AWS role name');
      }
      claude.aws = a;
    }
    if (gw) {
      unknown(gw, 'claude.gateway');
      const url = text(gw.url, 'claude.gateway.url', { need: true });
      if (url && !httpsUrl(url)) errors.push('claude.gateway.url must be an https:// address');
      claude.gateway = { url: url && url.replace(/\/+$/, '') };
    }
    const m = obj(c.models, 'claude.models');
    if (m) {
      unknown(m, 'claude.models');
      const models = {};
      for (const k of GEAR_KEYS) { const v = text(m[k], `claude.models.${k}`); if (v && /\s/.test(v)) errors.push(`claude.models.${k} is a model ID, with no spaces`); else if (v) models[k] = v; }
      if (Object.keys(models).length) claude.models = models;
    }
    if (Object.keys(claude).length) setup.claude = claude;
  }

  const p = obj(b.plugins, 'plugins');
  if (p) {
    unknown(p, 'plugins');
    const plugins = {};
    if (p.marketplaces !== undefined) {
      if (!Array.isArray(p.marketplaces)) errors.push('plugins.marketplaces must be a list');
      else {
        const ms = [];
        p.marketplaces.forEach((x, i) => {
          const at = `plugins.marketplaces[${i}]`;
          if (!isObj(x)) return errors.push(`${at} must be an object with name and source`);
          unknown(x, 'marketplace', at);
          const name = text(x.name, `${at}.name`, { need: true }), source = text(x.source, `${at}.source`, { need: true }), sub = text(x.subfolder, `${at}.subfolder`);
          if (name && !NAME.test(name)) errors.push(`${at}.name: the marketplace's own name (from its marketplace.json), letters, digits, dot, dash and underscore`);
          if (source && !(httpsUrl(source) || /^[\w.-]+\/[\w.-]+$/.test(source) || /^git@[\w.-]+:[\w./-]+$/.test(source))) errors.push(`${at}.source: an https:// git address, owner/repo on GitHub, or git@host:path (a folder on one computer can't be shared)`);
          if (sub && (/^[\\/]|\.\./.test(sub))) errors.push(`${at}.subfolder: a folder inside the repo, like plugins/market`);
          if (name && ms.some((y) => y.name === name)) errors.push(`${at}: ${name} is listed twice`);
          else if (name && source) ms.push({ name, source, ...(sub ? { subfolder: sub.replace(/\\/g, '/') } : {}) });
        });
        if (ms.length) plugins.marketplaces = ms;
      }
    }
    const install = list(p.install, 'plugins.install', (s) => /^[\w.-]+@[\w.-]+$/.test(s) ? '' : 'a plugin is named plugin@marketplace');
    if (install) plugins.install = install;
    if (Object.keys(plugins).length) setup.plugins = plugins;
  }

  const r = obj(b.rules, 'rules');
  if (r) {
    unknown(r, 'rules');
    const rules = {};
    const md = text(r.claudeMd, 'rules.claudeMd', { max: MAX_MD });
    if (md) rules.claudeMd = md;
    const allow = list(r.allow, 'rules.allow', ruleError);
    if (allow) rules.allow = allow;
    const auto = list(r.autoModeAllow, 'rules.autoModeAllow', (s) => /[\r\n]/.test(s) || s.length > 300 ? 'one line of plain words, under 300 characters' : '');
    if (auto) rules.autoModeAllow = auto;
    const folders = list(r.trustedFolders, 'rules.trustedFolders', (s) => isFull(s) ? '' : 'a full path, or one starting with ~/ for the person\'s home folder');
    if (folders) rules.trustedFolders = folders.map((f) => f.replace(/(?<=[^:\\/])[\\/]+$/, ''));
    if (Object.keys(rules).length) setup.rules = rules;
  }

  const ms = obj(b.mcpServers, 'mcpServers');
  if (ms) {
    const servers = {};
    for (const [name, e] of Object.entries(ms)) {
      const at = `mcpServers.${name}`;
      if (!NAME.test(name) || name === 'portal' || name === 'playwright') { errors.push(`${at}: a server name is letters, digits, dot, dash and underscore, and not portal or playwright (Docket's own)`); continue; }
      if (!isObj(e)) { errors.push(`${at} must be an object`); continue; }
      unknown(e, 'mcp', at);
      const n = mcpEntry(e, at, errors, text);
      if (n) servers[name] = n;
    }
    if (Object.keys(servers).length) setup.mcpServers = servers;
  }

  errors.push(...findSecrets(b).map((s) => `${s}: a setup page holds no secrets, since everyone who can open it can read them; each person signs in themselves`));
  if (errors.length) return { error: `The setup block was refused:\n- ${errors.join('\n- ')}`, errors };
  return { setup };
}
function mcpEntry(e, at, errors, text) {
  const type = text(e.type, `${at}.type`) || (e.url ? 'http' : 'stdio');
  if (!['stdio', 'http', 'sse'].includes(type)) { errors.push(`${at}.type is stdio, http or sse`); return null; }
  if (type === 'stdio') {
    const command = text(e.command, `${at}.command`, { need: true });
    if (e.url !== undefined || e.headers !== undefined) errors.push(`${at}: a stdio server has a command, not a url or headers`);
    const args = e.args === undefined ? [] : Array.isArray(e.args) && e.args.every(plainText) ? e.args.map(String) : (errors.push(`${at}.args must be a list of text`), []);
    const env = e.env === undefined ? {} : isObj(e.env) && Object.values(e.env).every(plainText) ? Object.fromEntries(Object.entries(e.env).map(([k, v]) => [k, String(v)])) : (errors.push(`${at}.env must be names and text values`), {});
    return command ? { type, command, args, env } : null;
  }
  const url = text(e.url, `${at}.url`, { need: true });
  if (url && !httpsUrl(url)) errors.push(`${at}.url must be an https:// address`);
  if (e.command !== undefined || e.args !== undefined || e.env !== undefined) errors.push(`${at}: an ${type} server has a url, not a command`);
  const headers = e.headers === undefined ? {} : isObj(e.headers) && Object.values(e.headers).every(plainText) ? Object.fromEntries(Object.entries(e.headers).map(([k, v]) => [k, String(v)])) : (errors.push(`${at}.headers must be names and text values`), {});
  return url ? { type, url, ...(Object.keys(headers).length ? { headers } : {}) } : null;
}

// The same entry as Claude Code keeps it in .claude.json, tidied the way mcpEntry tidies one, for comparing.
export function sameMcp(have, want) {
  if (!isObj(have)) return false;
  const errs = [], n = mcpEntry({ ...have, ...(have.type ? {} : { type: have.url ? 'http' : 'stdio' }) }, '', errs, (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim()));
  return !!n && stable(n) === stable(want);
}

// A key for a setup, to tell two versions apart whatever order the page wrote its fields in.
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const setupHash = (setup) => crypto.createHash('sha256').update(stable(setup)).digest('hex').slice(0, 16);

// ---------- the difference between two versions ----------
// What changed from the setup applied before (a) to the one on the page now (b), as plain lines for the card.
export function diffSetups(a, b) {
  if (!a) return [];
  const out = [];
  const val = (label, x, y) => { if (stable(x) !== stable(y)) out.push(x === undefined ? `${label}: ${y} (new)` : y === undefined ? `${label}: ${x} taken out` : `${label}: ${x} → ${y}`); };
  const items = (label, x = [], y = [], gone = 'taken out') => {
    for (const v of y) if (!x.includes(v)) out.push(`New ${label}: ${v}`);
    for (const v of x) if (!y.includes(v)) out.push(`${label[0].toUpperCase() + label.slice(1)} ${gone}: ${v}`);
  };
  val('Version', a.version, b.version);
  val('Name', a.name, b.name);
  const conn = (s) => s.claude?.aws ? `AWS profile ${s.claude.aws.profile} (${s.claude.aws.region})` : s.claude?.gateway ? `gateway ${s.claude.gateway.url}` : undefined;
  val('How Claude is reached', conn(a), conn(b));
  if (a.claude?.aws && b.claude?.aws && a.claude.aws.profile === b.claude.aws.profile) {
    for (const k of ['ssoStartUrl', 'ssoRegion', 'accountId', 'roleName']) val(`AWS profile ${k}`, a.claude.aws[k], b.claude.aws[k]);
  }
  for (const k of GEAR_KEYS) val(`${GEAR_NAME[k]} model ID`, a.claude?.models?.[k], b.claude?.models?.[k]);
  const mName = (s) => (s.plugins?.marketplaces || []).map((m) => m.name);
  items('plugin marketplace', mName(a), mName(b), 'no longer listed (left installed)');
  for (const m of b.plugins?.marketplaces || []) { const o = a.plugins?.marketplaces?.find((x) => x.name === m.name); if (o && stable(o) !== stable(m)) out.push(`Plugin marketplace ${m.name} moved: ${o.source} → ${m.source}`); }
  items('plugin', a.plugins?.install, b.plugins?.install, 'no longer listed (left installed)');
  if ((a.rules?.claudeMd || '') !== (b.rules?.claudeMd || '')) out.push(!a.rules?.claudeMd ? 'New CLAUDE.md text' : !b.rules?.claudeMd ? 'CLAUDE.md text taken out' : 'CLAUDE.md text changed');
  items('allow rule', a.rules?.allow, b.rules?.allow);
  items('Auto mode allow rule', a.rules?.autoModeAllow, b.rules?.autoModeAllow);
  items('trusted folder', a.rules?.trustedFolders, b.rules?.trustedFolders);
  const sa = a.mcpServers || {}, sb = b.mcpServers || {};
  for (const k of Object.keys(sb)) if (!sa[k]) out.push(`New MCP server: ${k}`); else if (stable(sa[k]) !== stable(sb[k])) out.push(`MCP server ${k} changed`);
  for (const k of Object.keys(sa)) if (!sb[k]) out.push(`MCP server no longer listed (left as it is): ${k}`);
  val('Who to ask', a.contact, b.contact);
  return out;
}

// ---------- what applying changes ----------
// A list kept in step with the page: what the page listed before and no longer does comes out, what it lists now goes
// in, and what the person added themselves stays.
export function follow(current = [], wanted = [], before = []) {
  const drop = before.filter((x) => !wanted.includes(x));
  return [...current.filter((x) => !drop.includes(x)), ...wanted.filter((x) => !current.includes(x))];
}
export const expandHome = (p, home, sep = '/') => p.replace(/^~(?=[\\/]|$)/, home).replace(/[\\/]/g, sep);

// The ~/.aws/config profile the setup writes, as text; '' when it names a profile each person sets up themselves.
export function awsBlock(aws) {
  if (!aws?.ssoStartUrl) return '';
  return [aws.profile === 'default' ? '[default]' : `[profile ${aws.profile}]`, `sso_start_url = ${aws.ssoStartUrl}`, `sso_region = ${aws.ssoRegion}`,
    `sso_account_id = ${aws.accountId}`, `sso_role_name = ${aws.roleName}`, `region = ${aws.region}`].join('\n') + '\n';
}
// The AWS config text with that profile in it: a new section at the end, or, for a profile already there, its five
// settings set in place (anything else in it stays). The same text when it is there already.
export function awsConfigWith(text, aws) {
  const block = awsBlock(aws);
  if (!block) return text;
  const nl = /\r\n/.test(text) ? '\r\n' : '\n', lines = text.split(/\r?\n/);
  const head = (l) => l.match(/^\s*\[\s*(?:profile\s+)?([^\]]+?)\s*\]/)?.[1];
  const start = lines.findIndex((l) => head(l) === aws.profile && !/^\s*\[\s*(sso-session|services)\s/.test(l));
  if (start < 0) {
    const body = text.replace(/\s+$/, '');
    return (body ? body + nl + nl : '') + block.replace(/\n/g, nl);
  }
  let end = lines.findIndex((l, i) => i > start && head(l) !== undefined);
  if (end < 0) end = lines.length;
  const want = Object.fromEntries(block.trim().split('\n').slice(1).map((l) => l.split(' = ')));
  const sec = lines.slice(start + 1, end);
  for (const [k, v] of Object.entries(want)) {
    const i = sec.findIndex((l) => new RegExp(`^\\s*${k}\\s*=`).test(l));
    if (i >= 0) { if (sec[i].split('=').slice(1).join('=').trim() !== v) sec[i] = `${k} = ${v}`; }
    else { let at = sec.length; while (at > 0 && !sec[at - 1].trim()) at--; sec.splice(at, 0, `${k} = ${v}`); }
  }
  return [...lines.slice(0, start + 1), ...sec, ...lines.slice(end)].join(nl);
}

// The company's text in the desk's CLAUDE.md sits between these two lines, so a later version replaces it and the
// person's own text around it stays.
export const MD_START = '<!-- company setup (Docket): start -->', MD_END = '<!-- company setup (Docket): end -->';
export function claudeMdWith(text, md) {
  const nl = /\r\n/.test(text) ? '\r\n' : '\n';
  const re = new RegExp(`${MD_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MD_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`);
  const block = md ? [MD_START, ...md.split(/\r?\n/), MD_END].join(nl) + nl : '';
  if (re.test(text)) return text.replace(re, () => block).replace(/(\r?\n){3,}$/, nl);
  if (!block) return text;
  const body = text.replace(/\s+$/, '');
  return (body ? body + nl + nl : '') + block;
}

// The desk's own fields the setup sets: the connection, model IDs (env, or the gateway's names), trusted folders and
// Auto mode allow rules. prev: the setup applied before, so what it set and this one drops comes out. home: the
// person's home folder, for ~ in trusted folders; sep: the path separator.
export function deskWith(desk, setup, prev, { home, sep = '/' } = {}) {
  const out = { ...desk }, c = setup.claude || {};
  if (c.aws) {
    out.awsProfile = c.aws.profile; out.awsRegion = c.aws.region;
    if (out.gateway && (out.gateway.brands || ['claude']).includes('claude')) delete out.gateway;
  } else if (c.gateway) {
    delete out.awsProfile; delete out.awsRegion;
    const g = out.gateway?.url === c.gateway.url ? out.gateway : {};
    const models = c.models ? { ...(g.models || {}), claude: { ...c.models } } : g.models;
    out.gateway = { ...g, url: c.gateway.url, brands: [...new Set([...(g.brands || []), 'claude'])], ...(models ? { models } : {}) };
    if (!models) delete out.gateway.models;
  }
  if (!c.gateway) {
    const env = { ...(desk.env || {}) };
    for (const k of GEAR_KEYS) {
      const want = c.models?.[k], had = prev?.claude?.models?.[k];
      if (want) env[MODEL_ENV[k]] = want;
      else if (had && env[MODEL_ENV[k]] === had) delete env[MODEL_ENV[k]];
    }
    if (Object.keys(env).length) out.env = env; else delete out.env;
  }
  const folders = (s) => (s?.rules?.trustedFolders || []).map((f) => expandHome(f, home, sep));
  const tf = follow(desk.trustedFolders, folders(setup), folders(prev));
  if (tf.length) out.trustedFolders = tf; else delete out.trustedFolders;
  const am = follow(desk.autoModeAllow, setup.rules?.autoModeAllow, prev?.rules?.autoModeAllow);
  if (am.length) out.autoModeAllow = am; else delete out.autoModeAllow;
  return out;
}
const DESK_KEYS = ['awsProfile', 'awsRegion', 'gateway', 'env', 'trustedFolders', 'autoModeAllow'];

// Everything applying the setup would change on this desk, worked out from what is there now, so a setup already
// applied gives no changes. now: { desk, awsConfig (text), claudeMd (text), allow (permissions.allow), markets (names
// of the plugin marketplaces the desk has), installed (plugin@marketplace keys), mcp (the desk's user MCP servers) }.
// -> { changes: [{ key, label, detail? }], next: { desk, awsConfig, claudeMd, allow }, markets, install, mcp }.
export function planSetup(setup, prev, now, { home, sep = '/', awsFile = '~/.aws/config', mdFile = 'CLAUDE.md' } = {}) {
  const changes = [], c = setup.claude || {};
  const desk = deskWith(now.desk, setup, prev, { home, sep });
  const awsConfig = awsConfigWith(now.awsConfig || '', c.aws);
  if (awsConfig !== (now.awsConfig || '')) changes.push({ key: 'aws-config', label: `${new RegExp(`\\[\\s*(profile\\s+)?${c.aws.profile.replace(/\./g, '\\.')}\\s*\\]`).test(now.awsConfig || '') ? 'Update' : 'Add'} the AWS profile ${c.aws.profile} in ${awsFile}`, detail: awsBlock(c.aws) });
  const same = (k) => stable(now.desk[k]) === stable(desk[k]);
  if (c.aws && !(same('awsProfile') && same('awsRegion') && same('gateway'))) changes.push({ key: 'connection', label: `Run Claude on Amazon Bedrock with the AWS profile ${c.aws.profile} in ${c.aws.region}${now.desk.gateway && !desk.gateway ? ', in place of the gateway' : ''}` });
  if (c.gateway && !(same('awsProfile') && same('gateway'))) changes.push({ key: 'connection', label: `Reach Claude through the gateway ${c.gateway.url}${now.desk.awsProfile ? `, in place of the AWS profile ${now.desk.awsProfile}` : ''}${c.models ? `, with the model IDs ${GEAR_KEYS.filter((k) => c.models[k]).map((k) => `${GEAR_NAME[k]} ${c.models[k]}`).join(', ')}` : ''}` });
  if (!c.gateway && !same('env')) {
    const set = GEAR_KEYS.filter((k) => desk.env?.[MODEL_ENV[k]] !== now.desk.env?.[MODEL_ENV[k]]);
    if (set.length) changes.push({ key: 'models', label: `Model IDs: ${set.map((k) => `${GEAR_NAME[k]} ${desk.env?.[MODEL_ENV[k]] || '(back to the default)'}`).join(', ')}` });
  }
  const listChange = (key, label, was = [], is = []) => {
    const add = is.filter((x) => !was.includes(x)), drop = was.filter((x) => !is.includes(x));
    if (add.length) changes.push({ key, label: `${label}: ${add.join(' · ')}` });
    if (drop.length) changes.push({ key, label: `${label}, no longer: ${drop.join(' · ')}` });
  };
  listChange('trusted', 'Trusted folders', now.desk.trustedFolders, desk.trustedFolders);
  listChange('auto', 'Auto mode is fine with', now.desk.autoModeAllow, desk.autoModeAllow);
  const allow = follow(now.allow, setup.rules?.allow, prev?.rules?.allow);
  listChange('allow', 'Allowed without asking (permissions.allow in the desk\'s settings.json)', now.allow, allow);
  const claudeMd = claudeMdWith(now.claudeMd || '', setup.rules?.claudeMd || '');
  if (claudeMd !== (now.claudeMd || '')) changes.push({ key: 'claude-md', label: setup.rules?.claudeMd ? `${(now.claudeMd || '').includes(MD_START) ? 'Update' : 'Add'} the company's text in ${mdFile}` : `Take the company's text out of ${mdFile}`, ...(setup.rules?.claudeMd ? { detail: setup.rules.claudeMd } : {}) });
  const markets = (setup.plugins?.marketplaces || []).filter((m) => !(now.markets || []).includes(m.name));
  for (const m of markets) changes.push({ key: 'marketplace', label: `Add the plugin marketplace ${m.name} from ${m.source}${m.subfolder ? ` (${m.subfolder})` : ''}` });
  const install = (setup.plugins?.install || []).filter((p) => !(now.installed || []).includes(p));
  for (const p of install) changes.push({ key: 'plugin', label: `Install the plugin ${p}` });
  const mcp = {};
  for (const [name, e] of Object.entries(setup.mcpServers || {})) {
    if (sameMcp(now.mcp?.[name], e)) continue;
    mcp[name] = e;
    changes.push({ key: 'mcp', label: `${now.mcp?.[name] ? 'Change' : 'Add'} the MCP server ${name}: ${e.url || [e.command, ...e.args].join(' ')}` });
  }
  const deskChanged = DESK_KEYS.some((k) => !same(k));
  return { changes, next: { desk: deskChanged ? desk : now.desk, awsConfig, claudeMd, allow }, markets, install, mcp, deskChanged };
}
