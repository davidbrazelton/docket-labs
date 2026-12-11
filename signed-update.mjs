// Signed updates (#1438): when GitHub can't be reached, Docket updates from a git bundle of its copy, from
// updates.docket.center or from a shared folder. Trust comes from the signature, not from where the files came from:
// the publish signs a small manifest (the bundle's commit, version, time, size and SHA-256) with an Ed25519 key whose
// private half is only in the repo's Actions secret UPDATE_SIGNING_KEY; Docket checks it against the public halves
// below, then the bundle against the manifest. Kept apart from server.mjs so it can be tested, and so
// publish/bundle.mjs signs with the same code.
import crypto from 'node:crypto';

// The public halves (SPKI DER, base64) of the keys that sign updates. To change keys: add the new one here and let it
// reach every install, then change the secret, then take the old one out.
export const UPDATE_KEYS = ['MCowBQYDK2VwAyEA9mCSlCJHSprrIEZ5RmS3VXY1SCmPImrB3SGHsdMNYeE='];
// Where installs find signed updates. PORTAL_UPDATES_URL points a test copy at a stand-in on its own computer.
export const UPDATES_URL = 'https://updates.docket.center';
// Which copy an install is (edition.json from publish/build.mjs): each public copy, or a clone of the private repo.
export const copyOf = (edition) => (edition?.edition === 'labs' || edition?.edition === 'local' ? edition.edition : 'private');
// A copy's files, at the same path on updates.docket.center and in a shared folder: v1/<copy>/latest.json (the signed
// manifest) and the bundle it names. The private copy's need a per-install token on updates.docket.center.
export const routePath = (copy, file) => `v1/${copy}/${file}`;

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const keyOf = (k) => (k instanceof crypto.KeyObject ? k : String(k).includes('BEGIN') ? crypto.createPublicKey(k) : crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }));

// The signed document: the manifest as the exact JSON text that was signed, and its signature.
export function signManifest(manifest, privateKey) {
  const text = JSON.stringify(manifest);
  const key = privateKey instanceof crypto.KeyObject ? privateKey : crypto.createPrivateKey(privateKey);
  return { manifest: text, signature: crypto.sign(null, Buffer.from(text), key).toString('base64') };
}
// The manifest of a signed document, or why it is refused. kind: what it must be ('docket-bundle', 'docket-git');
// copy: the copy it must be for, when it names one.
export function readSigned(doc, { keys = UPDATE_KEYS, kind, copy } = {}) {
  let d = doc;
  if (Buffer.isBuffer(d)) d = d.toString('utf8');
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return { why: 'its manifest is not readable' }; } }
  if (!d || typeof d.manifest !== 'string') return { why: 'its manifest is not readable' };
  if (!d.signature) return { why: 'it is not signed' };
  const sig = Buffer.from(String(d.signature), 'base64');
  const good = keys.some((k) => { try { return crypto.verify(null, Buffer.from(d.manifest), keyOf(k), sig); } catch { return false; } });
  if (!good) return { why: "its signature does not match Docket's signing key, so it was changed or not made by the Docket publish" };
  let m;
  try { m = JSON.parse(d.manifest); } catch { return { why: 'its manifest is not readable' }; }
  if (kind && m.kind !== kind) return { why: `it is a ${m.kind || 'file of no known kind'}, not a ${kind}` };
  if (copy && m.copy && m.copy !== copy) return { why: `it is for the ${m.copy} copy of Docket, not this one (${copy})` };
  return { manifest: m };
}
// The keys this install trusts: Docket's own, and on a test copy the public half in PORTAL_UPDATE_KEY (a file).
export function trustedKeys(env = process.env, read) {
  const extra = env.PORTAL_UPDATE_KEY ? [String(read(env.PORTAL_UPDATE_KEY))] : [];
  return [...UPDATE_KEYS, ...extra];
}

// a < b: -1, equal: 0, a > b: 1, for versions like 1.308.0.
export function compareVersions(a, b) {
  const p = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}
// Why a signed update would take this install backwards, '' when it would not: signed before the last signed update
// taken here (last: { at, version, commit }), or an older version than the one running.
export function olderWhy(m, { version = '', last = null } = {}) {
  const when = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  if (!Number.isFinite(m.at)) return 'it has no signed time';
  if (last?.at && m.at < last.at) return `it was signed ${when(m.at)}, before the last signed update taken here (${when(last.at)}), so it would go backwards`;
  if (version && m.version && compareVersions(m.version, version) < 0) return `it is v${m.version}, older than this install's v${version}`;
  return '';
}

// One signed route (#1438): read(file) gives a file of this copy from updates.docket.center or the shared folder (a
// Buffer; throws with why it could not). git(args) runs git in the Docket folder; save(buf) writes the bundle to a
// file and gives its path. head: this folder's commit. Gives { upToDate, manifest } or { theirs, manifest } with
// theirs fetched into this folder (FETCH_HEAD); throws with why the route was refused.
export async function bundleRoute({ read, git, save, copy, head, version, last, keys = UPDATE_KEYS }) {
  const doc = await read('latest.json');
  const s = readSigned(doc, { keys, kind: 'docket-bundle', copy });
  if (s.why) throw new Error(`refused: ${s.why}`);
  const m = s.manifest, short = String(m.commit || '').slice(0, 7);
  if (!/^[0-9a-f]{40}$/.test(m.commit || '') || !m.file || !m.ref) throw new Error('refused: its manifest names no commit or bundle');
  if (m.commit === head) return { upToDate: true, manifest: m };
  const older = olderWhy(m, { version, last });
  if (older) throw new Error(`refused: ${older}`);
  if ((await git(['merge-base', '--is-ancestor', m.commit, head])).code === 0) throw new Error(`refused: its commit ${short} is behind this install's ${head.slice(0, 7)}, so it would go backwards`);
  if (/[\\/]|^\./.test(m.file)) throw new Error('refused: its manifest names a bundle outside its folder');
  const buf = await read(m.file);
  if (buf.length !== m.size || sha256(buf) !== m.sha256) throw new Error(`refused: ${m.file} does not match its signed SHA-256 and size, so it was changed or cut short`);
  const file = await save(buf);
  const f = await git(['fetch', '--no-tags', file, m.ref]);
  if (f.code !== 0) throw new Error(`git could not read the bundle: ${String(f.out).trim().split('\n').pop()}`);
  const got = (await git(['rev-parse', 'FETCH_HEAD'])).out.trim();
  if (got !== m.commit) throw new Error(`refused: the bundle holds ${got.slice(0, 7)}, not the signed ${short}`);
  return { theirs: m.commit, manifest: m };
}
// What ☰ says about a check's routes: the one it came from, and why each one before it failed.
export function routesText({ route, tried = [] }) {
  const lines = tried.map((t) => `${t.route}: ${t.why}`);
  return [route && tried.length ? `From ${route}, since the routes before it failed:` : '', ...lines].filter(Boolean).join('\n');
}
