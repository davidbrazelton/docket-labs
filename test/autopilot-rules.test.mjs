// Autopilot's three rules (#1469) on a throwaway Docket (its own ports, state and desk list in a temp folder) whose Grok
// is the stand-in agent in test-fixtures/fake-acp-agent.mjs, which calls Docket's tools when told to. With everything
// off nothing happens; with each rule on it acts once, shows in the log with a link to the session, and the session's
// record says what Autopilot did.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1469-'));
const STATE = path.join(tmp, 'state.json');
let server;

const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 20000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) throw new Error('Timed out waiting for ' + what);
    await sleep(150);
  }
}
const view = (id) => api(`/api/sessions/${id}/events?client=t1`);
const texts = async (id) => (await view(id)).events.filter((e) => e.k === 'text').map((e) => e.text);
const idle = (id) => waitFor(`${id} to be idle`, async () => (await view(id)).session.status === 'idle');
const saved = (id) => JSON.parse(fs.readFileSync(STATE, 'utf8')).sessions?.[id];
async function newSession(text) {
  const id = (await api('/api/sessions', { client: 't1', text, engine: 'grok', settings: { permissionMode: 'bypassPermissions' } })).id;
  await waitFor(`the reply in ${id}`, async () => (await texts(id)).length > 0);
  await idle(id);
  return id;
}
const log = async () => (await api('/api/autopilot?client=t1')).days.flatMap((d) => d.lines);
const set = (change) => api('/api/autopilot', { client: 't1', ...change });

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-home'), folder: path.join(tmp, 'work'), grokHome: path.join(tmp, 'grok-home'), defaultEngine: 'grok' };
  for (const d of [c.home, c.folder, c.grokHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([c]));
  fs.writeFileSync(STATE, JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_REPORT_DEBOUNCE: '{"quietMs":0,"maxMs":0}', PORTAL_STATE: STATE, PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_AUTOPILOT: '{"tickMs":300,"graceMs":300,"idleMs":500}', PORTAL_GROK_EXE: path.join(HERE, '..', 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  await waitFor('the test Docket to start', () => api('/api/clients?quick=1'), 30000);
});

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

let proposer, done;
test('with everything off nothing happens: the card stays open and the done session stays', async () => {
  proposer = await newSession(`CALL portal__start_session ${JSON.stringify({ title: 'Proposed kid', prompt: 'do the kid work', initiation: 'own_initiative' })}`);
  done = await newSession('CALL portal__mark_turn {"label":"done"}');
  await waitFor('the done session marked done', async () => saved(done)?.lastDone && Number.isFinite(saved(done).doneAt));
  // the rules on, the main switch off: still nothing
  await set({ rule: 'start', ruleOn: true }); await set({ rule: 'archive', ruleOn: true }); await set({ hours: 0.0001 });
  await sleep(2000);
  const card = (await view(proposer)).events.find((e) => e.k === 'proposal');
  assert.equal(card.state, 'open');
  assert.equal(saved(done).archived, undefined);
  assert.deepEqual(await log(), []);
});

test('on: a suggested session is started and a done one archived, once each, in the log with links', async () => {
  const v = await set({ on: true });
  assert.equal(v.on, true);
  const started = await waitFor('the start', async () => (await log()).find((l) => l.rule === 'start'));
  const card = (await view(proposer)).events.find((e) => e.k === 'proposal');
  assert.deepEqual([card.state, card.by, card.startedId], ['started', 'autopilot', started.session]);
  assert.deepEqual([started.title, started.from], ['Proposed kid', proposer]);
  assert.equal((await view(started.session)).session.autopilot?.did, 'start', 'its chat says Autopilot started it');

  const archived = await waitFor('the archive', async () => (await log()).find((l) => l.rule === 'archive' && l.session === done));
  await waitFor('the archive saved', async () => saved(done)?.archived === true && saved(done).autopilot?.did === 'archive');
  assert.match(archived.note, /^done .* ago$/);
  await sleep(1500);
  const lines = await log();
  assert.equal(lines.filter((l) => l.rule === 'start').length, 1, 'started once');
  assert.equal(lines.filter((l) => l.session === done).length, 1, 'archived once');
  assert.deepEqual((await api('/api/autopilot?client=t1')).today, { start: 1, archive: lines.filter((l) => l.rule === 'archive').length, nudge: 0 });

  // restored by the person: no longer Autopilot's, and kept
  await api(`/api/sessions/${done}/archive?client=t1`, { archived: false });
  await waitFor('restored', async () => saved(done).archived === false);
  assert.equal(saved(done).autopilot, undefined);
  await sleep(1500);
  assert.equal(saved(done).archived, false, 'a session the person restored is not archived again');
});

test("nudge: a task's session that went quiet without settling its task is woken once", async () => {
  await set({ rule: 'start', ruleOn: false }); await set({ rule: 'archive', ruleOn: false }); await set({ rule: 'nudge', ruleOn: true });
  const plan = { title: 'Ship it', tasks: [{ title: 'Build the thing', kind: 'build', brief: 'Build the thing and set the task done.' }] };
  const coord = await newSession(`CALL portal__plan_create ${JSON.stringify(plan)}`);
  const nudged = await waitFor('the nudge', async () => (await log()).find((l) => l.rule === 'nudge'), 30000);
  assert.notEqual(nudged.session, coord);
  assert.match(nudged.note, /^T1 went quiet before it was done$/);
  await waitFor('the nudge in its chat', async () => (await texts(nudged.session)).some((t) => t.includes('Autopilot: task T1')), 20000);
  await sleep(2000);
  assert.equal((await log()).filter((l) => l.rule === 'nudge').length, 1, 'nudged once');
});

test('the page refuses nonsense and a desk it does not know', async () => {
  assert.match((await set({ rule: 'merge', ruleOn: true })).error, /Unknown rule/);
  assert.match((await set({ hours: 0 })).error, /hours/);
  assert.match((await api('/api/autopilot', { client: 'nope', on: true })).error, /Unknown desk/);
});
