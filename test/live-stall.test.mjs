// A live connection that stalls without closing (#1618): partway through a turn, the app's messages stop reaching the
// page (a half-open socket), so it would keep showing the session working, its reply missing, for as long as the
// socket stays open. The page pings the app every few seconds; once a ping goes unanswered it drops the connection
// and connects again, which reloads the row and the open chat. Run in a real browser on a throwaway Docket whose
// Grok is test-fixtures/fake-acp-agent.mjs; the connection is passed through Playwright, which stops passing the
// app's messages on. Skipped where Playwright's Chromium is not installed.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1618-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
async function waitFor(what, fn, ms = 30000) {
  for (const until = Date.now() + ms; ;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > until) throw new Error('Timed out waiting for ' + what);
    await sleep(150);
  }
}
const runnerPid = () => fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).then((h) => h.pid).catch(() => null);
// This Docket's page notes in portal-events.log (the log is shared, so by port).
const notes = () => { try { return fs.readFileSync(path.join(ROOT, 'portal-events.log'), 'utf8').split('\n').filter((l) => l.includes(`port ${PORT}  page: `)); } catch { return []; } };

let chromium = null;
try { ({ chromium } = await import('playwright')); } catch {}
let browser = null, skip = false;
try { browser = await chromium.launch(); } catch { skip = 'Playwright\'s Chromium is not installed (npx playwright install chromium)'; }

let server, page, id, sockets = 0;
const pipe = { stalled: false };
before(async () => {
  if (skip) return;
  const t1 = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-1'), folder: path.join(tmp, 'work-1'), grokHome: path.join(tmp, 'grok-1'), defaultEngine: 'grok', brandsOff: ['claude'] };
  for (const d of [t1.home, t1.folder, t1.grokHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([t1]));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: path.join(tmp, 'state.json'), PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_GROK_EXE: path.join(HERE, '..', 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  await waitFor('the test Docket to start', () => api('/api/clients?quick=1'));
  ({ id } = await api('/api/sessions', { client: 't1', text: 'first', engine: 'grok' }));
  await waitFor('the first reply', async () => (await api('/api/sessions?client=t1')).live.find((s) => s.id === id)?.status === 'idle');
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(() => { if (!localStorage.getItem('client')) { localStorage.setItem('client', '"t1"'); localStorage.setItem('tourSeen', 'true'); localStorage.setItem('accentAsked', 'true'); localStorage.setItem('wnLast', '"99.0.0"'); } });
  page = await ctx.newPage();
  // Each connection the page opens goes through here; while stalled, nothing the app sends reaches the page, and
  // the socket stays open, as a half-open one does. A new connection is not stalled.
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const mine = ++sockets, app = ws.connectToServer();
    app.onMessage((m) => { if (!(pipe.stalled && mine === pipe.stalled)) ws.send(m); });
  });
  page.on('dialog', (d) => d.dismiss());
  await page.goto(URL_);
  await page.waitForSelector(`#list .row[data-id="${id}"]`);
  await page.locator(`#list .row[data-id="${id}"]`).first().click();
  await page.waitForFunction((x) => S.selected === x && S.events.length && !document.querySelector('#events > .note')?.textContent.startsWith('Loading'), id);
});

after(async () => {
  await browser?.close();
  const pid = await runnerPid();
  server?.kill();
  if (pid) stopTree(pid);
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

const rowWorking = () => page.locator(`#list .row[data-id="${id}"] .dot.running`).count();

test('a connection that stops delivering partway through a turn is dropped and the page catches up', { skip }, async () => {
  await api(`/api/sessions/${id}/send?client=t1`, { text: 'SLOW 1500\nsecond message' });
  await page.waitForFunction((x) => S.live[x]?.status === 'running', id); // the page saw the turn start
  assert.equal(await rowWorking(), 1, 'the row shows the session working');
  pipe.stalled = sockets; // from here the app's messages stop reaching the page
  const at = Date.now();
  await waitFor('the turn to end in the app', async () => (await api('/api/sessions?client=t1')).live.find((s) => s.id === id)?.status === 'idle', 15000);
  await sleep(500);
  assert.equal(await page.evaluate((x) => S.live[x]?.status, id), 'running', 'the stalled page has not heard the turn end');
  // Caught up: the row is not working, and the reply is in the open chat.
  await page.waitForFunction((x) => S.live[x]?.status === 'idle' && /got: SLOW 1500[\s\S]*second message[\s\S]*\[end of reply\]/.test(document.getElementById('events').textContent), id, { timeout: 15000 });
  const took = Date.now() - at;
  assert.equal(await rowWorking(), 0, 'the row no longer shows the session working');
  assert.ok(took < 13000, `caught up within a few seconds of the stall (${took} ms)`);
  assert.equal(sockets, 2, 'it connected again once');
  await waitFor('the page to log the stall', async () => notes().some((l) => /live connection stalled \(no answer for \d+s\); connected again/.test(l)), 5000);
});

test('a connection that answers is left alone', { skip }, async () => {
  const before = sockets, logged = notes().length;
  await sleep(10000); // over three pings
  assert.equal(sockets, before, 'no new connection');
  assert.equal(notes().length, logged, 'nothing logged');
});

// Coming back to the window (#1828): a ping sent before the page went to the background may have its answer queued
// behind the focus event. It is not judged then, so the page does not reconnect on every return.
test('coming back to the window does not count a ping from before as a stall', { skip }, async () => {
  const before = sockets, logged = notes().length;
  await page.evaluate(() => { liveBeat.pongs = true; liveBeat.heard = Date.now() - 30000; liveBeat.pinged = Date.now() - 20000; window.dispatchEvent(new Event('focus')); });
  await sleep(1500);
  assert.equal(sockets, before, 'no new connection');
  assert.equal(notes().length, logged, 'nothing logged');
});

// A reconnect reloads every desk (#1828): the rows stay in the list meanwhile instead of going blank until it lands.
test('the rows stay in the list while a reconnect reloads them', { skip }, async () => {
  const slow = /\/api\/sessions\?client=/;
  await page.route(slow, async (route) => { await sleep(2500); await route.continue().catch(() => {}); });
  const before = sockets;
  await page.evaluate(() => relive('test'));
  await waitFor('the page to connect again', async () => sockets > before, 5000);
  await sleep(800); // the reload is on its way
  const during = await page.evaluate((x) => { renderList(); return { live: !!S.live[x], row: !!document.querySelector(`#list .row[data-id="${x}"]`) }; }, id);
  assert.deepEqual(during, { live: true, row: true }, 'the row is still there while the desks reload');
  await page.waitForFunction(() => !!S.wasConnected, null, { timeout: 10000 });
  await sleep(2500);
  await page.unroute(slow);
  assert.equal(await page.locator(`#list .row[data-id="${id}"]`).count() > 0, true, 'and after');
});
