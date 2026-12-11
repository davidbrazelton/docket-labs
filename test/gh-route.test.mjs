// Each gh and git command in a session runs as the GitHub account for the repo it touches (#1496).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghKeepsSignIns, ghOwnerOf, credentialOwner, remoteOwner, ghRoute, ghRouteEnv, ghRouteNote, ghRouteRule } from '../gh-route.mjs';
import { realGh, withPathFirst, ghShimName, ghShimSh, GH_SHIM_CS, cscPath } from '../platform.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHIM = path.join(ROOT, 'gh-shim.mjs');

test('the owner a gh command is about, from its words', () => {
  assert.equal(ghOwnerOf(['pr', 'view', '12', '-R', 'Acme-Works/standards']), 'Acme-Works');
  assert.equal(ghOwnerOf(['pr', 'list', '--repo=jdoe/docket']), 'jdoe');
  assert.equal(ghOwnerOf(['pr', 'list', '-Racme/x']), 'acme');
  assert.equal(ghOwnerOf(['issue', 'list', '-R', 'github.com/acme/x']), 'acme'); // HOST/OWNER/REPO
  assert.equal(ghOwnerOf(['pr', 'view', 'https://github.com/acme/x/pull/3']), 'acme');
  assert.equal(ghOwnerOf(['api', 'repos/acme/x/pulls']), 'acme');
  assert.equal(ghOwnerOf(['api', '/repos/acme/x', '--jq', '.name']), 'acme');
  assert.equal(ghOwnerOf(['api', 'orgs/acme/repos', '--paginate']), 'acme');
  assert.equal(ghOwnerOf(['api', 'repos/{owner}/{repo}/pulls']), ''); // gh fills it from the folder's repo
  assert.equal(ghOwnerOf(['api', 'graphql', '-f', 'query=query { repository(owner: "acme", name: "x") { id } }']), 'acme');
  assert.equal(ghOwnerOf(['api', 'graphql', '-F', 'owner=acme', '-f', 'query=query($owner:String!) { x }']), 'acme');
  assert.equal(ghOwnerOf(['repo', 'clone', 'acme/x']), 'acme');
  assert.equal(ghOwnerOf(['repo', 'view', 'acme/x', '--json', 'name']), 'acme');
  assert.equal(ghOwnerOf(['pr', 'view', '12'], { GH_REPO: 'acme/x' }), 'acme');
  // A link in free text is not the repo the command is about: the folder's repo decides.
  assert.equal(ghOwnerOf(['pr', 'create', '--title', 'x', '--body', 'https://github.com/other/y/issues/1']), '');
  assert.equal(ghOwnerOf(['pr', 'create', '--body=https://github.com/other/y']), '');
  assert.equal(ghOwnerOf(['pr', 'list']), '');
  assert.equal(ghOwnerOf([]), '');
  assert.equal(ghKeepsSignIns(['auth', 'status']), true); // gh auth gets no token: the sign-ins as they are
  assert.equal(ghKeepsSignIns(['pr', 'list']), false);
  assert.equal(ghOwnerOf(['pr', 'list', '-R', '../../x']), ''); // not an owner name
});

test('the owner git hands its credential helper, and a remote\'s owner', () => {
  assert.deepEqual(credentialOwner('protocol=https\nhost=github.com\npath=acme/x.git\n'), { host: 'github.com', owner: 'acme' });
  assert.deepEqual(credentialOwner('protocol=https\r\nhost=GitHub.com\r\n'), { host: 'github.com', owner: '' }); // no path: the folder's repo
  assert.equal(remoteOwner('https://github.com/acme/x.git\n'), 'acme');
  assert.equal(remoteOwner('git@github.com:acme/x.git'), 'acme');
  assert.equal(remoteOwner('https://dev.azure.com/org/proj/_git/repo'), '');
});

test('the account: named like the owner, else the fallback', () => {
  const logins = ['jdoe', 'jdoework'];
  assert.equal(ghRoute({ owner: 'JDoe', logins, fallback: 'jdoework' }).login, 'jdoe');
  assert.equal(ghRoute({ owner: 'Acme-Works', logins, fallback: 'jdoework' }).login, 'jdoework');
  assert.equal(ghRoute({ owner: '', logins, fallback: 'jdoework' }).login, 'jdoework');
  assert.match(ghRouteNote({ fallback: 'w', why: 'the desk default', here: 'acme, so w' }), /picked for each command.*else w \(the desk default\)\. This folder's repo: acme, so w\./);
  assert.match(ghRouteRule('x'), /not that GitHub is broken/);
});

test('the session variables: git settings added after any already set', () => {
  const e = ghRouteEnv({ tokens: { a: 't1' }, fallback: 'a', node: 'C:\\n\\node.exe', shim: 'C:\\d\\gh-shim.mjs', real: 'C:\\gh\\gh.exe', env: { GIT_CONFIG_COUNT: '1' } });
  assert.equal(e.GIT_CONFIG_COUNT, '4');
  assert.equal(e.GIT_CONFIG_KEY_1, 'credential.https://github.com.helper');
  assert.equal(e.GIT_CONFIG_VALUE_1, ''); // every helper before it cleared
  assert.equal(e.GIT_CONFIG_VALUE_2, '!"C:/n/node.exe" "C:/d/gh-shim.mjs" --docket-credential'); // forward slashes: git runs it through sh
  assert.equal(e.GIT_CONFIG_KEY_3, 'credential.https://github.com.useHttpPath');
  assert.deepEqual(JSON.parse(e.DOCKET_GH_TOKENS), { a: 't1' });
  assert.equal(ghRouteEnv({ tokens: {}, fallback: 'a', node: 'n', shim: 's', real: 'r' }).GIT_CONFIG_KEY_0, 'credential.https://github.com.helper');
});

test('Docket\'s gh goes first on the PATH, and the real gh is found past it, on both platforms', () => {
  assert.deepEqual(withPathFirst({ Path: 'C:\\a;C:\\b' }, 'C:\\shim', 'win32'), { Path: 'C:\\shim;C:\\a;C:\\b' }); // Windows' own name for it
  assert.deepEqual(withPathFirst({ PATH: '/usr/bin' }, '/shim', 'darwin'), { PATH: '/shim:/usr/bin' });
  assert.deepEqual(withPathFirst({}, '/shim', 'darwin'), { PATH: '/shim' });
  const win = new Set(['C:\\Shim\\gh.exe', 'C:\\Program Files\\GitHub CLI\\gh.exe']);
  assert.equal(realGh({ env: { Path: 'C:\\shim;C:\\Program Files\\GitHub CLI' }, platform: 'win32', skip: 'C:\\Shim', exists: (f) => win.has(f) }), 'C:\\Program Files\\GitHub CLI\\gh.exe');
  const mac = new Set(['/shim/gh', '/opt/homebrew/bin/gh']);
  assert.equal(realGh({ env: { PATH: '/shim:/usr/bin:/opt/homebrew/bin' }, platform: 'darwin', skip: '/shim', exists: (f) => mac.has(f) }), '/opt/homebrew/bin/gh');
  assert.equal(realGh({ env: { PATH: '/usr/bin' }, platform: 'darwin', exists: () => false }), '');
  assert.equal(ghShimName('win32'), 'gh.exe');
  assert.equal(ghShimName('darwin'), 'gh');
  assert.match(ghShimSh(), /^#!\/bin\/sh\nexec "\$DOCKET_NODE" "\$DOCKET_GH_SHIM" "\$@"/);
});

// The real gh stood in for by node: it prints the GH_TOKEN it got. `--` ends node's own options, so the rest are gh's.
const shimEnv = (more = {}) => {
  const { GH_TOKEN, GITHUB_TOKEN, ...env } = process.env;
  return { ...env, DOCKET_GH_TOKENS: JSON.stringify({ personal: 'tok-personal', work: 'tok-work' }), DOCKET_GH_FALLBACK: 'work', DOCKET_GH_REAL: process.execPath, ...more };
};
const asGh = (args, opts = {}) => spawnSync(process.execPath, [SHIM, '-e', 'console.log(process.env.GH_TOKEN || "none")', '--', ...args], { encoding: 'utf8', env: shimEnv(), ...opts });

test('gh-shim hands each gh command the token for its repo', () => {
  assert.equal(asGh(['-R', 'personal/docket']).stdout.trim(), 'tok-personal');
  assert.equal(asGh(['-R', 'Acme-Works/x']).stdout.trim(), 'tok-work');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-route-'));
  try {
    spawnSync('git', ['init', '-q', dir]);
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/personal/docket.git']);
    assert.equal(asGh([], { cwd: dir }).stdout.trim(), 'tok-personal'); // no repo named: the folder's
    assert.equal(asGh(['-R', 'acme/x'], { cwd: dir }).stdout.trim(), 'tok-work'); // a named repo beats the folder's
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // The real gh's exit code comes back.
  assert.equal(spawnSync(process.execPath, [SHIM, '-e', 'process.exit(3)'], { env: shimEnv() }).status, 3);
});

test('git asks gh-shim for github.com and gets the account for the repo', () => {
  const env = { ...shimEnv(), GIT_TERMINAL_PROMPT: '0', ...ghRouteEnv({ tokens: { personal: 'tok-personal', work: 'tok-work' }, fallback: 'work', node: process.execPath, shim: SHIM, real: process.execPath, env: {} }) };
  delete env.GIT_ASKPASS; delete env.SSH_ASKPASS;
  const fill = (p) => spawnSync('git', ['credential', 'fill'], { input: `protocol=https\nhost=github.com\npath=${p}\n\n`, encoding: 'utf8', env }).stdout;
  assert.match(fill('personal/docket.git'), /password=tok-personal/);
  assert.match(fill('Acme-Works/standards.git'), /password=tok-work/);
});

test('the Windows gh.exe hands its arguments on untouched, line breaks too', { skip: process.platform !== 'win32' || !fs.existsSync(cscPath()) }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-exe-'));
  try {
    fs.writeFileSync(path.join(dir, 'gh.cs'), GH_SHIM_CS);
    const exe = path.join(dir, 'gh.exe');
    spawnSync(cscPath(), ['/nologo', '/target:exe', '/out:' + exe, path.join(dir, 'gh.cs')]);
    const echo = path.join(dir, 'echo.mjs');
    fs.writeFileSync(echo, 'console.log(JSON.stringify(process.argv.slice(2)))');
    const args = ['pr', 'create', '--body', 'line one\nline two', 'a&b', '50%', 'say "hi"', ''];
    const r = spawnSync(exe, args, { encoding: 'utf8', env: { ...process.env, DOCKET_NODE: process.execPath, DOCKET_GH_SHIM: echo } });
    assert.deepEqual(JSON.parse(r.stdout), args);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
