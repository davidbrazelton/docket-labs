// The offer to archive done sessions (#1808) on a throwaway Docket (its own ports, state and desk list in a temp folder):
// it shows once enough sessions are done for a day, Not now holds it until the count doubles, Archive now archives
// them, and Turn on auto-archive turns on Autopilot's archive rule, which ends the offer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';
import { offerCount, OFFER_MIN } from '../autopilot.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT] = await freePorts(2);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1808-'));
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
const offer = async () => (await api('/api/archive-offer?client=t1')).count;
const act = (a) => api('/api/archive-offer', { client: 't1', act: a });
const saved = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const DAY = 864e5;
// n sessions done two days ago, one done an hour ago (too new), and one pinned (never offered)
function sessions(n) {
  const s = {};
  for (let i = 0; i < n; i++) s[`old-${i}`] = { client: 't1', title: `Old ${i}`, lastDone: true, doneAt: Date.now() - 2 * DAY };
  s.fresh = { client: 't1', title: 'Fresh', lastDone: true, doneAt: Date.now() - 3600e3 };
  s.pinned = { client: 't1', title: 'Pinned', lastDone: true, doneAt: Date.now() - 2 * DAY };
  return s;
}

test('offerCount: from OFFER_MIN, and after Not now once doubled', () => {
  assert.equal(offerCount(OFFER_MIN - 1), 0);
  assert.equal(offerCount(OFFER_MIN), OFFER_MIN);
  assert.equal(offerCount(15, 10), 0);
  assert.equal(offerCount(20, 10), 20);
});

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-home'), folder: path.join(tmp, 'work') };
  for (const d of [c.home, c.folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([c]));
  fs.writeFileSync(STATE, JSON.stringify({ sessions: sessions(12), pins: { t1: ['pinned'] }, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: STATE, PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'), PORTAL_AUTOPILOT: '{"tickMs":300}' },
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

test('the offer counts the sessions done for a day, and Not now holds it', async () => {
  assert.equal(await offer(), 12);
  assert.equal((await act('later')).count, 0);
  assert.equal(await offer(), 0);
  await waitFor('Not now saved', async () => saved().archOfferLater?.t1 === 12);
});

test('Archive now archives just the offered sessions', async () => {
  await act('archive');
  await waitFor('the archive saved', async () => saved().sessions['old-0'].archived);
  const s = saved().sessions;
  for (let i = 0; i < 12; i++) assert.equal(s[`old-${i}`].archived, true, `old-${i}`);
  assert.notEqual(s.fresh.archived, true);
  assert.notEqual(s.pinned.archived, true);
  assert.equal(await offer(), 0);
});

test('Turn on auto-archive turns on the rule, and the offer ends', async () => {
  const r = await api('/api/archive-offer', { client: 't1', act: 'nope' });
  assert.match(r.error, /Unknown answer/);
  await act('auto');
  const ap = await api('/api/autopilot?client=t1');
  assert.equal(ap.on, true);
  assert.equal(ap.rules.find((x) => x.id === 'archive').on, true);
  assert.equal(await offer(), 0);
});
