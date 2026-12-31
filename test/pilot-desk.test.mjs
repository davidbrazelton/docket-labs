// What is left of the autopilot since its guessing was retired (#1423), on a throwaway Docket (its own ports, state and
// desk list in a temp folder) whose Grok is the stand-in agent in test-fixtures/fake-acp-agent.mjs. It starts from a
// state of the old shape (#875: the autopilot on, with its own Autopilot desk), which still moves to per desk once
// (#973). Then: nothing starts a pilot run, even with a prompt its old rules would have answered; its past runs stay
// in Autopilot's log (#1469); and the retired routes are gone, its old rules page among them.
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
const [PORT, RUNNER_PORT, REMOTE_PORT] = await freePorts(3);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1423-'));
const DATA = path.join(tmp, 'data'), CLIENTS = path.join(tmp, 'clients.json'), STATE = path.join(tmp, 'state.json');
let server;

const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 30000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) throw new Error('Timed out waiting for ' + what);
    await sleep(150);
  }
}
const events = async (id, desk) => (await api(`/api/sessions/${id}/events?client=${desk}`)).json.events;
const desks = () => JSON.parse(fs.readFileSync(CLIENTS, 'utf8'));
const savedState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const saved = (id) => savedState().sessions?.[id];
const AP = path.join(tmp, 'Autopilot');

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 't1', 'claude-home'), folder: path.join(tmp, 't1', 'work'), grokHome: path.join(tmp, 't1', 'grok-home'), defaultEngine: 'grok' };
  // The old Autopilot desk (#875), first in the list, with a run of its own and one finished run on T1 (#914).
  const ap = { id: 'apd', name: 'Autopilot', home: path.join(AP, 'claude-home'), folder: AP, grokHome: path.join(tmp, 'grok_home', 'Autopilot'), defaultEngine: 'grok' };
  for (const x of [c, ap]) for (const d of [x.home, x.folder, x.grokHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(AP, 'keep.txt'), 'kept');
  fs.writeFileSync(CLIENTS, JSON.stringify([ap, c]));
  const now = Date.now();
  fs.writeFileSync(STATE, JSON.stringify({ updates: { minutes: 0 },
    sessions: { old1: { client: 'apd', title: 'Autopilot run 09:00', createdAt: now - 3600e3, pilotRun: 't1' }, old2: { client: 'apd', title: 'Autopilot run 09:30', createdAt: now - 1800e3 },
      run0: { client: 't1', title: 'Autopilot run 10:00', createdAt: now - 600e3, pilotRun: 't1' } },
    // An autopilot that was enabled and engaged on T1, as an older Docket left it.
    pilot: { on: true, desk: 'apd', brand: 'grok', engaged: { t1: now - 7200e3 }, runs: [{ id: 'run0', at: now - 600e3, desk: 't1', host: 't1', brand: 'grok', gear: 'full', items: 1, ended: now - 590e3 }] },
    remoteControl: { on: false, desk: null, secret: null, pilotKeys: [{ id: 'pk_1', name: 'OFFICE', desk: 't1', expires: now + 86400e3, hash: '0'.repeat(64) }] } }));
  fs.mkdirSync(DATA, { recursive: true });
  // Its rules from before: permission prompts allowed, plans at the old learning level, and a desk's own rule.
  fs.writeFileSync(path.join(DATA, 'pilot-rules.json'), JSON.stringify({ version: 3, kinds: { permission: 'allow', plan: 'suggest' }, stops: { delete: 'deny' }, desks: { t1: { kinds: { offer: 'allow' } } } }));
  // What run0 answered, in the log.
  fs.writeFileSync(path.join(DATA, 'pilot-log.jsonl'), JSON.stringify({ at: now - 595e3, id: 'permission:x', kind: 'permission', desk: 't1', session: 's9', title: 'Some work', what: 'Bash: npm test', answer: 'allow', ok: true, why: 'the rules say allow', run: 'run0' }) + '\n');
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_REMOTE_PORT: String(REMOTE_PORT), PORTAL_CLIENTS: CLIENTS,
      PORTAL_STATE: STATE, PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: DATA, FAKE_ACP_SIGNED_IN: '1',
      PORTAL_GROK_EXE: path.join(HERE, '..', 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  await waitFor('the test Docket to start', async () => (await api('/api/clients?quick=1')).status === 200, 30000);
});

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('the move to per desk (#973) still runs once: the Autopilot desk archived and gone, its folders and the runs kept', async () => {
  await waitFor('the move', async () => !desks().some((d) => d.id === 'apd'));
  assert.deepEqual(desks().map((d) => d.id), ['t1'], 'the Autopilot desk left the desk list');
  assert.ok(fs.existsSync(path.join(AP, 'keep.txt')) && fs.existsSync(path.join(AP, 'claude-home')), 'its folders stay on disk');
  await waitFor('its sessions to be saved archived', async () => saved('old1').archived && saved('old2').archived); // the state file is saved a moment after the desk list
  assert.deepEqual([saved('old1').archived, saved('old2').archived], [true, true], 'its sessions archived');
  assert.deepEqual([saved('run0').archived, saved('run0').client], [undefined, 't1'], 'a run on a desk is left as it is');
  const st = savedState();
  assert.deepEqual([st.pilot.desk, st.pilot.brand, st.remoteControl.pilotKeys], [undefined, undefined, undefined], 'the brand and the pilot keys are gone');
});

test('nothing starts a pilot run: a prompt its old rules would have answered waits for the person', async () => {
  const s = (await api('/api/sessions', { client: 't1', text: 'CALL other__thing {}', engine: 'grok', settings: { permissionMode: 'default' } })).json;
  const card = await waitFor('the prompt', async () => (await events(s.id, 't1')).find((e) => e.k === 'permission'));
  await sleep(4000); // longer than a batch used to fill
  const now = (await events(s.id, 't1')).find((e) => e.k === 'permission' && e.id === card.id);
  assert.equal(now.state, 'pending', 'still waiting on the person');
  assert.equal(now.by, undefined);
  const runs = Object.entries(savedState().sessions).filter(([id, r]) => r.pilotRun && !['old1', 'run0'].includes(id));
  assert.deepEqual(runs, [], 'no new pilot run session');
  await api(`/api/sessions/${s.id}/archive?client=t1`, {});
});

test("the old autopilot's runs stay readable in Autopilot's log, which starts with every rule off", async () => {
  const v = (await api('/api/autopilot?client=t1')).json;
  assert.equal(v.desk.name, 'T1');
  assert.equal(v.on, false);
  assert.deepEqual(v.rules.map((r) => [r.id, r.on]), [['start', false], ['archive', false], ['nudge', false]]);
  const lines = v.days.flatMap((d) => d.lines);
  assert.deepEqual(lines.map((l) => [l.rule, l.session]), [['run', 'run0']], 'its past run on this desk');
  assert.equal((await api('/api/autopilot?client=nope')).status, 400);
});

test('the retired routes are gone: no Settings panel, engage, suggestions, learning or feed', async () => {
  for (const [p, body] of [['/api/pilot'], ['/api/pilot', { on: true }], ['/api/pilot/kind', { desk: 't1', kind: 'plan', level: 'allow' }], ['/api/pilot/accept', { id: 'x' }],
    ['/api/pilot/promote', { desk: 't1', kind: 'plan' }], ['/api/pilot/miss', { id: 'x' }], ['/api/pilot/offer', { act: 'later' }], ['/api/pilot/busy', { id: 'x' }],
    ['/api/pilot/history', {}], ['/api/pilot/events'], ['/api/pilot/desks'], ['/api/pilot/desk?client=t1'], ['/api/pilot/cap', { desk: 't1', cap: 1 }], ['/api/talk/pilot?client=t1']]) {
    const r = await api(p, body);
    assert.equal(r.status, 404, `${body ? 'POST' : 'GET'} ${p}`);
  }
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.ok(!/tool\('pilot_/.test(server), 'no pilot tools');
});
