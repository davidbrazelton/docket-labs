// The gh in front of the real one, and git's credential helper for github.com, in a session (#1496): each command
// runs as the signed-in account that matches the repo it touches (gh-route.mjs), not one account for the whole session.
// Docket sets DOCKET_GH_TOKENS (login -> token), DOCKET_GH_FALLBACK and DOCKET_GH_REAL (the real gh) for the session.
// Anything unexpected goes on to the real gh with the session's variables as they are, so gh always runs.
import { spawn, spawnSync } from 'node:child_process';
import { ghOwnerOf, credentialOwner, remoteOwner, ghRoute, ghKeepsSignIns } from './gh-route.mjs';

const env = process.env;
const tokens = (() => { try { return JSON.parse(env.DOCKET_GH_TOKENS || '{}') || {}; } catch { return {}; } })();
const tokenFor = (owner) => tokens[ghRoute({ owner, logins: Object.keys(tokens), fallback: env.DOCKET_GH_FALLBACK }).login] || '';
// The folder's repo, when the command names none: as gh does with no -R.
const originOwner = () => {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return r.status === 0 ? remoteOwner(r.stdout) : '';
};

if (process.argv[2] === '--docket-credential') {
  // git: `get` answers with the account's token; `store` and `erase` have nothing to keep.
  if (process.argv[3] !== 'get') process.exit(0);
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { text += d; });
  process.stdin.on('end', () => {
    const { host, owner } = credentialOwner(text);
    const token = host === 'github.com' && tokenFor(owner || originOwner());
    if (token) process.stdout.write(`username=x-access-token\npassword=${token}\n`);
  });
} else {
  const args = process.argv.slice(2);
  if (!env.DOCKET_GH_REAL) { process.stderr.write('gh: Docket could not find the real gh (DOCKET_GH_REAL is not set)\n'); process.exit(1); }
  let childEnv = env;
  if (!ghKeepsSignIns(args)) {
    try {
      const token = tokenFor(ghOwnerOf(args, env) || originOwner());
      if (token) { childEnv = { ...env, GH_TOKEN: token }; delete childEnv.GITHUB_TOKEN; }
    } catch { /* the session's variables as they are */ }
  }
  process.on('SIGINT', () => {}); // Ctrl+C reaches gh too; this one waits for it to finish
  const child = spawn(env.DOCKET_GH_REAL, args, { stdio: 'inherit', env: childEnv });
  child.on('error', (e) => { process.stderr.write(`gh: ${e.message}\n`); process.exit(1); });
  child.on('exit', (code) => process.exit(code ?? 1));
}
