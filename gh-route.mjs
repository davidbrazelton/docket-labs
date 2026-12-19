// Which GitHub account one gh or git command in a session runs as (#1496): the signed-in account named like the
// owner of the repo it touches, else the desk's fallback. Docket used to pin one account per session (GH_TOKEN, from
// the starting folder), so a session started in a personal repo got 404 on every organization repo, and back.
// Docket puts gh-shim.mjs in front of gh (a gh on the session's PATH) and behind git (its GitHub credential helper);
// both ask here. No imports: the shim runs on every gh and git command, so it stays quick to load.

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ownerOk = (o) => OWNER.test(o || '') ? o : '';
// owner/repo, or [host/]owner/repo as -R takes it.
const ownerOfRepo = (v) => { const p = String(v || '').replace(/^https?:\/\//i, '').split('/').filter(Boolean); return ownerOk(p.length >= 3 ? p[p.length - 2] : p.length === 2 ? p[0] : ''); };
const ownerOfUrl = (v) => ownerOk(String(v || '').match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+)/i)?.[1]);
// The flags whose value is free text: a link in a pull request's body is not the repo the command is about.
const TEXT_FLAGS = new Set(['-b', '--body', '-t', '--title', '-F', '--body-file', '-m', '--message', '--notes', '--search', '-S', '--jq', '-q', '--template', '-c', '--comment']);

// The owner a gh command is about, from its words alone, or '' when only its folder's repo can tell
// (the caller then asks git for origin). In order: -R/--repo, GH_REPO, a link to github.com given as a whole word,
// the path of `gh api` (repos/<owner>/..., orgs/<owner>/...), owner/repo after `gh repo <verb>`, and a GraphQL query's owner.
export function ghOwnerOf(args, env = {}) {
  const a = (args || []).map(String);
  for (let i = 0; i < a.length; i++) {
    const m = a[i].match(/^(?:-R=?|--repo=)(.+)$/);
    if (m) return ownerOfRepo(m[1]);
    if (a[i] === '-R' || a[i] === '--repo') return ownerOfRepo(a[i + 1]);
  }
  if (env.GH_REPO) return ownerOfRepo(env.GH_REPO);
  const words = a.filter((w, i) => !TEXT_FLAGS.has(a[i - 1]) && !/^--(body|title|message|notes|search|jq|template|comment)=/.test(w));
  for (const w of words) { const o = ownerOfUrl(w); if (o) return o; }
  if (a[0] === 'api') {
    const p = words.slice(1).find((w) => !w.startsWith('-') && /^\/?(repos|orgs)\//.test(w));
    const m = p?.match(/^\/?(?:repos|orgs)\/([^/?\s]+)/);
    if (m && !m[1].startsWith('{')) return ownerOk(m[1]);
    for (const w of a) {
      const f = w.match(/^owner=(.+)$/); if (f) return ownerOk(f[1]);
      const q = w.match(/^query=[\s\S]*?(?:repository|organization)\(\s*(?:owner|login)\s*:\s*"([^"]+)"/); if (q) return ownerOk(q[1]);
    }
  }
  if (a[0] === 'repo' && a[1] && !a[1].startsWith('-')) {
    const w = words.slice(2).find((x) => !x.startsWith('-') && x.includes('/'));
    if (w) return ownerOfRepo(w);
  }
  return '';
}
// gh auth shows and hands out the sign-ins as they are, so it gets no token.
export const ghKeepsSignIns = (args) => args?.[0] === 'auth';
// The owner in what git hands its credential helper (protocol, host, path lines; path only with useHttpPath on).
export function credentialOwner(text) {
  const f = Object.fromEntries(String(text || '').split(/\r?\n/).map((l) => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  return { host: (f.host || '').toLowerCase(), owner: ownerOk((f.path || '').split('/').filter(Boolean)[0]) };
}
// The owner in a remote's address (https://github.com/o/r.git, git@github.com:o/r.git), or '' when not on github.com.
export const remoteOwner = (url) => ownerOk(String(url || '').trim().match(/github\.com[/:]([^/\s]+)\//i)?.[1]);
// The account for an owner: the signed-in one named like it, case ignored, else the fallback.
export function ghRoute({ owner, logins, fallback }) {
  const o = String(owner || '').toLowerCase();
  const login = o && (logins || []).find((l) => l.toLowerCase() === o);
  return login ? { login, why: `repo owner ${owner}` } : { login: fallback || '', why: owner ? `no account named ${owner}, so the fallback` : 'no repo named, so the fallback' };
}
// The session's variables that turn it on: the tokens by login (the session had one in GH_TOKEN before), the fallback,
// and git's settings for github.com through GIT_CONFIG_COUNT (after any already set): every other helper cleared, then
// this one, with the repo path handed to it. The gh on the PATH is added by the caller (platform.mjs, withPathFirst).
export function ghRouteEnv({ tokens, fallback, node, shim, real, env = {} }) {
  const fwd = (p) => String(p).replace(/\\/g, '/'); // git runs the helper through sh, also on Windows
  const set = [
    ['credential.https://github.com.helper', ''],
    ['credential.https://github.com.helper', `!"${fwd(node)}" "${fwd(shim)}" --docket-credential`],
    ['credential.https://github.com.useHttpPath', 'true'],
  ];
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  const out = { DOCKET_GH_TOKENS: JSON.stringify(tokens), DOCKET_GH_FALLBACK: fallback, DOCKET_NODE: node, DOCKET_GH_SHIM: shim, DOCKET_GH_REAL: real, GIT_CONFIG_COUNT: String(n + set.length) };
  set.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${n + i}`] = k; out[`GIT_CONFIG_VALUE_${n + i}`] = v; });
  return out;
}
// What the session is told, in its instructions and as a chat note.
export const ghRouteNote = ({ fallback, why, here }) =>
  `GitHub account for gh and git: picked for each command by the repo it touches: the signed-in account named like the repo's owner, else ${fallback} (${why}).${here ? ` This folder's repo: ${here}.` : ''}`;
export const ghRouteRule = (note) => `${note} So a 404 from GitHub means that account cannot see the repo, not that GitHub is broken; do not clear or set GH_TOKEN to work around it.`;
