// What updates.docket.center decides (#1438), shared by the Cloudflare Worker (src/index.js) and the stand-in on this
// computer (local.mjs): which files it serves, and who may read the private copy's.
// Files: GET /v1/<copy>/latest.json and the bundle it names (docket-<commit>.bundle), and release.json and the archive
// it names (docket-<commit>.zip, #1439), for copy local, labs or private;
// GET /v1/git/latest.json and the PortableGit it names. Every one is signed by the publish (publish/bundle.mjs), so the
// server is trusted for nothing but being there. The public copies' files are open; the private copy's need a
// per-install token: POST /v1/register with a GitHub token that can read the private repo gives one (the GitHub token
// is checked once with GitHub and never kept). A token is <id>.<HMAC of id>, so nothing is stored per install; an id
// in REVOKED (comma-separated) is turned away.
export const COPIES = ['local', 'labs', 'private', 'git'];
const FILE = /^(latest\.json|release\.json|docket-[0-9a-f]{12}\.(bundle|zip)|PortableGit-[\w.-]+\.7z\.exe)$/;

// The request in words: { kind: 'file', copy, key } (key: the stored object's name), { kind: 'register' },
// { kind: 'home' }, or null for anything else.
export function routeOf(method, pathname) {
  if (method === 'GET' && pathname === '/') return { kind: 'home' };
  if (method === 'POST' && pathname === '/v1/register') return { kind: 'register' };
  const m = pathname.match(/^\/v1\/([a-z]+)\/([^/]+)$/);
  if (method !== 'GET' || !m || !COPIES.includes(m[1]) || !FILE.test(m[2])) return null;
  return { kind: 'file', copy: m[1], key: `v1/${m[1]}/${m[2]}` };
}

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}
export const newTokenId = () => b64url(crypto.getRandomValues(new Uint8Array(12)));
export async function tokenFor(secret, id) { return `${id}.${await hmac(secret, `docket-update:${id}`)}`; }
// Whether an Authorization header carries a good token for the private copy.
export async function tokenOk(secret, header, revoked = '') {
  const t = String(header || '').match(/^Bearer\s+([\w-]+)\.([\w-]+)$/);
  if (!secret || !t) return false;
  if (String(revoked).split(',').map((x) => x.trim()).includes(t[1])) return false;
  const want = await hmac(secret, `docket-update:${t[1]}`);
  return want.length === t[2].length && [...want].every((c, i) => c === t[2][i]);
}
// Whether a GitHub token can read the private repo (owner/name), asked of GitHub with it.
export async function githubCanRead(repo, header, fetchFn = fetch) {
  const t = String(header || '').match(/^Bearer\s+(\S+)$/)?.[1];
  if (!t || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')) return false;
  const r = await fetchFn(`https://api.github.com/repos/${repo}`, { headers: { Authorization: `Bearer ${t}`, 'User-Agent': 'docket-updates', Accept: 'application/vnd.github+json' } });
  if (!r.ok) return false;
  const j = await r.json().catch(() => ({}));
  return !!j.permissions?.pull;
}
// One request, answered: get(key) gives { body, size } or null. env: { TOKEN_KEY, REVOKED, PRIVATE_REPO }.
export async function answer(request, env, get, fetchFn = fetch) {
  const url = new URL(request.url);
  const route = routeOf(request.method, url.pathname);
  const text = (status, body) => new Response(body, { status, headers: { 'content-type': 'text/plain' } });
  if (!route) return text(404, 'Not a Docket update file\n');
  if (route.kind === 'home') return text(200, 'Docket updates. Nothing to see here.\n');
  if (route.kind === 'register') {
    if (!env.TOKEN_KEY || !env.PRIVATE_REPO) return text(503, 'Registration is not set up\n');
    if (!(await githubCanRead(env.PRIVATE_REPO, request.headers.get('authorization'), fetchFn))) return text(403, 'That GitHub sign-in cannot read the private repo\n');
    const id = newTokenId();
    return new Response(JSON.stringify({ token: await tokenFor(env.TOKEN_KEY, id), id }), { headers: { 'content-type': 'application/json' } });
  }
  if (route.copy === 'private' && !(await tokenOk(env.TOKEN_KEY, request.headers.get('authorization'), env.REVOKED))) return text(401, 'The private copy needs this install\'s update token\n');
  const obj = await get(route.key);
  if (!obj) return text(404, 'Not there (yet)\n');
  return new Response(obj.body, { headers: { 'content-type': route.key.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'content-length': String(obj.size), 'cache-control': /(latest|release)\.json$/.test(route.key) ? 'no-store' : 'public, max-age=31536000, immutable' } });
}
