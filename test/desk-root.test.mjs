// A desk's root (#1785) on a throwaway Docket: a desk list shaped like today's loads, runs and saves exactly as before;
// a desk with a root gets <root>\<brand> for every brand it does not name and <root>\gh for gh; the file keeps only
// what the root does not give; a desk made in the wizard with a root makes only the homes of the brands it uses.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT] = await freePorts(2);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1785-'));
const at = (...p) => path.join(tmp, ...p);
let server;

const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  return Array.isArray(j) ? j : { status: r.status, ...j };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const runnerPid = () => fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).then((h) => h.pid).catch(() => null);
const FILE = at('clients.json');
const saved = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const vars = async (id) => (await api(`/api/clients/${id}/terminal-env`)).vars;

// Today's shape: named homes in three naming styles, gh in the Claude home.
const acme = { id: 'acme', name: 'Acme', home: at('Claude', 'Acme', 'claude-home'), folder: at('work', 'acme'), grokHome: at('grok_home', 'Acme'), codexHome: at('codex_home', 'Acme') };
const bolt = { id: 'bolt', name: 'Bolt', home: at('Claude', 'Bolt', 'claude-home'), folder: at('work', 'bolt'), codexHome: at('codex_home', 'Bolt'), brandsOff: ['codex'] };
// The new shape: a root and nothing else; and a root with one home named outright.
const nova = { id: 'nova', name: 'Nova', root: at('desks', 'nova'), folder: at('work', 'nova') };
const mix = { id: 'mix', name: 'Mix', root: at('desks', 'mix'), home: at('Claude', 'Mix', 'claude-home'), folder: at('work', 'mix') };
const START = JSON.stringify([acme, bolt, nova, mix], null, 2) + '\n';

before(async () => {
  fs.writeFileSync(FILE, START);
  fs.mkdirSync(path.join(acme.home, 'gh-config'), { recursive: true });
  fs.mkdirSync(path.join(nova.root, 'gh'), { recursive: true });
  fs.mkdirSync(path.join(mix.home, 'gh-config'), { recursive: true }); // no <root>\gh yet: its gh-config is kept
  fs.writeFileSync(at('state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: FILE,
      PORTAL_STATE: at('state.json'), PORTAL_SCHEDULES: at('schedules.json'), PORTAL_DATA: at('data'),
      PORTAL_CLAUDE_EXE: at('no-such-claude.exe'),
      PORTAL_CODEX_EXE: path.join(ROOT, 'test-fixtures', 'fake-codex.mjs'), PORTAL_GROK_EXE: path.join(ROOT, 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  for (const until = Date.now() + 30000; ; await sleep(150)) {
    if (await fetch(URL_ + '/api/clients?quick=1').then((r) => r.ok).catch(() => false)) break;
    if (Date.now() > until) throw new Error('the test Docket did not start');
  }
});

after(async () => {
  const pid = await runnerPid();
  server?.kill();
  if (pid) stopTree(pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('loading the list changes nothing in the file', () => {
  assert.equal(fs.readFileSync(FILE, 'utf8'), START);
});

test('a desk shaped like today\'s runs with the same homes and gh sign-in as before', async () => {
  const v = await vars('acme');
  assert.equal(v.CLAUDE_CONFIG_DIR, acme.home);
  assert.equal(v.GROK_HOME, acme.grokHome);
  assert.equal(v.CODEX_HOME, acme.codexHome);
  assert.equal(v.GH_CONFIG_DIR, path.join(acme.home, 'gh-config'));
  const b = await vars('bolt');
  assert.equal(b.GROK_HOME, '', 'no Grok home: Grok\'s own default');
  assert.equal(b.CODEX_HOME, bolt.codexHome);
  assert.equal(b.GH_CONFIG_DIR, process.env.GH_CONFIG_DIR || '', 'no gh-config: gh as the computer has it');
});

test('a desk with a root runs on <root>\\<brand>, and gh on <root>\\gh', async () => {
  const v = await vars('nova');
  assert.equal(v.CLAUDE_CONFIG_DIR, path.join(nova.root, 'claude'));
  assert.equal(v.GROK_HOME, path.join(nova.root, 'grok'));
  assert.equal(v.CODEX_HOME, path.join(nova.root, 'codex'));
  assert.equal(v.GH_CONFIG_DIR, path.join(nova.root, 'gh'));
  const m = await vars('mix');
  assert.equal(m.CLAUDE_CONFIG_DIR, mix.home, 'the home it names wins');
  assert.equal(m.GROK_HOME, path.join(mix.root, 'grok'));
  assert.equal(m.GH_CONFIG_DIR, path.join(mix.home, 'gh-config'), 'the gh-config it has, until <root>\\gh is there');
  const all = await api('/api/clients/edit');
  const row = all.find((c) => c.id === 'nova');
  assert.equal(row.home, path.join(nova.root, 'claude'), 'the Desks screen shows the homes filled in');
});

test('saving the Desks screen as it came back writes the same entries', async () => {
  const all = await api('/api/clients/edit');
  const r = await api('/api/clients/edit', { clients: all });
  assert.ok(!r.error, r.error);
  const after = saved();
  assert.deepEqual(after.find((c) => c.id === 'acme'), acme);
  assert.deepEqual(after.find((c) => c.id === 'bolt'), bolt);
  assert.deepEqual(after.find((c) => c.id === 'nova'), nova, 'no home the root gives is written');
  assert.deepEqual(after.find((c) => c.id === 'mix'), mix);
});

test('a new desk from the wizard with a root: its file entry, its folders and its brands', async () => {
  const root = at('desks', 'orbit');
  // As the wizard sends it with Claude and Codex picked: every home under the root, Grok's empty.
  const r = await api('/api/clients/save-one', { name: 'Orbit', root, home: path.join(root, 'claude'), folder: at('work', 'orbit'), email: '',
    grokHome: '', codexHome: path.join(root, 'codex'), brandsOff: [], defaultEngine: '' });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.id, 'orbit');
  const c = saved().find((x) => x.id === 'orbit');
  assert.equal(c.root, root);
  assert.equal(c.home, undefined, 'the root gives it');
  assert.equal(c.codexHome, undefined, 'the root gives it');
  assert.deepEqual(c.brandsOff, ['grok'], 'Grok not picked: left out, though the root would give it a home');
  assert.deepEqual(c.madeFolders, [root], 'Remove later recycles the one folder');
  assert.ok(fs.existsSync(path.join(root, 'claude')) && fs.existsSync(path.join(root, 'codex')));
  assert.ok(!fs.existsSync(path.join(root, 'grok')), 'no folder for a brand it does not use');
  const row = Object.values(await api('/api/clients?quick=1')).find((x) => x?.id === 'orbit');
  assert.deepEqual(row.brands.map((b) => b.engine), ['claude', 'codex']);
  const v = await vars('orbit');
  assert.equal(v.CODEX_HOME, path.join(root, 'codex'));
});

test('the folders a new desk goes in include the desks root', async () => {
  const roots = await api('/api/clients/home-roots');
  assert.equal(roots.desks, path.join(os.homedir(), 'Docket desks'));
});
