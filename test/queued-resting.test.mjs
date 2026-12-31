// A message that waits in the queue for a resting session shows once in its chat and is sent once (#1658): waking it
// carries the message to the new process, which must not queue and show it a second time. Runs a throwaway Docket
// whose Claude Code is the stand-in in test-fixtures/fake-claude-hooks.mjs; its SLOW<ms> message holds the one slot, and
// a faked memory shortage rests the idle session within a check (30 s).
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1658-'));
let server;

const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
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
const view = (id) => api(`/api/sessions/${id}/events?client=t1`);
const said = (v) => v.events.filter((e) => e.k === 'user').map((e) => e.text);
const replies = (v) => v.events.filter((e) => e.k === 'text').map((e) => e.text);

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-home'), folder: path.join(tmp, 'work') };
  for (const d of [c.home, c.folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([c]));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: path.join(tmp, 'state.json'), PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_CLAUDE_SDK_EXE: path.join(ROOT, 'test-fixtures', 'fake-claude-hooks.mjs'),
      PORTAL_FREE_MEM: '1', PORTAL_LOW_MEMORY: JSON.stringify({ floorDoneMin: 0.01, floorMin: 0.01 }) },
  });
  await waitFor('the test Docket to start', () => api('/api/clients?quick=1'));
});

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('a message queued for a resting session shows once and is sent once', async () => {
  const a = (await api('/api/sessions', { client: 't1', text: 'first job' })).id;
  await waitFor('its reply', async () => replies(await view(a)).some((t) => t.startsWith('got: first job')), 20000);
  await waitFor('it to rest', async () => (await view(a)).session.resting, 45000);

  await api('/api/queue', { on: true, plugged: 1 });
  await api('/api/sessions', { client: 't1', text: 'hold the slot SLOW4000' });
  await waitFor('the slot to be taken', async () => (await api('/api/queue')).queue.working === 1);
  await api(`/api/sessions/${a}/send?client=t1`, { text: 'second job' });
  assert.deepEqual((await api('/api/queue')).queue.waiting.map((x) => x.id), [a], 'it waits for the slot');
  assert.deepEqual(said(await view(a)), ['first job', 'second job'], 'shown at once, once');

  await waitFor('its second reply', async () => replies(await view(a)).some((t) => t.startsWith('got: second job')), 30000);
  await sleep(1500); // a second copy, if any, would have come by now
  const v = await view(a);
  assert.deepEqual(said(v), ['first job', 'second job'], 'shown once after it woke');
  assert.equal(replies(v).filter((t) => t.startsWith('got: second job')).length, 1, 'sent once');
  assert.deepEqual((await api('/api/queue')).queue.waiting, [], 'no longer waiting');
});
