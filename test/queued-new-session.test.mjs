// New sessions that wait for a slot in queue mode (#1626): each shows its message and a title at once, and each stays its
// own session, so two started one after another never merge. Runs a throwaway Docket whose Claude Code is the stand-in
// in test-fixtures/fake-claude-hooks.mjs; its SLOW<ms> message holds the one slot.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1626-'));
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
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const view = (id) => api(`/api/sessions/${id}/events?client=t1`);
const said = (v) => v.events.filter((e) => e.k === 'user').map((e) => e.text);
const replies = (v) => v.events.filter((e) => e.k === 'text').map((e) => e.text);

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-home'), folder: path.join(tmp, 'work') };
  for (const d of [c.home, c.folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([c]));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  await startDocket();
});
async function startDocket() {
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: path.join(tmp, 'state.json'), PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_CLAUDE_SDK_EXE: path.join(ROOT, 'test-fixtures', 'fake-claude-hooks.mjs') },
  });
  await waitFor('the test Docket to start', () => api('/api/clients?quick=1'));
}

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('new sessions queued one after another each show their message and title, and each gets only its own', async () => {
  await api('/api/queue', { on: true, plugged: 1 });
  const busy = (await api('/api/sessions', { client: 't1', text: 'hold the slot SLOW4000' })).id;
  await waitFor('the slot to be taken', async () => (await api('/api/queue')).queue.working === 1);

  const a = await api('/api/sessions', { client: 't1', text: 'first queued job\nwith more lines' });
  // The second has a picture, as the one seen on 2026-12-13: its chat showed nothing, so the next message went to it.
  const b = await api('/api/sessions', { client: 't1', text: 'second queued job', attachments: [{ name: 'shot.png', type: 'image/png', data: PNG }] });
  assert.notEqual(a.id, b.id);
  const q = (await api('/api/queue')).queue;
  assert.deepEqual(q.waiting.map((x) => x.id), [a.id, b.id], 'both wait, each as itself');

  // At once, before either starts: a title from the first words, its own message, and a line saying it waits.
  for (const [s, text, title] of [[a, 'first queued job\nwith more lines', 'first queued job'], [b, 'second queued job', 'second queued job']]) {
    const v = await view(s.id);
    assert.equal(v.session.title, title, 'a plain title at once');
    assert.deepEqual(said(v), [text], 'its own message shows, once');
    assert.equal(v.events.find((e) => e.k === 'user').images.length, s === b ? 1 : 0, 'with its picture');
    assert.ok(v.events.some((e) => e.k === 'note' && /^Queued/.test(e.text)), 'a line says it waits');
    assert.equal(q.waiting.find((x) => x.id === s.id).title, title, 'the Queue panel shows the title too');
  }

  // Their turns come one at a time; each gets only its own message.
  await waitFor('the first reply', async () => replies(await view(a.id)).some((t) => t.startsWith('got: first queued job')), 20000);
  await waitFor('the second reply', async () => replies(await view(b.id)).some((t) => t.startsWith('got: second queued job')), 20000);
  const va = await view(a.id), vb = await view(b.id);
  assert.deepEqual(said(va), ['first queued job\nwith more lines'], 'the first chat shows its message once');
  assert.deepEqual(said(vb), ['second queued job'], 'the second chat shows its message once');
  assert.ok(!replies(va).some((t) => t.includes('second queued')), 'the second message never reached the first session');
  assert.ok(!replies(vb).some((t) => t.includes('first queued')), 'the first message never reached the second session');
  assert.ok(!said(await view(busy)).some((t) => /queued job/.test(t)), 'nor the working one');
  assert.equal(vb.events.find((e) => e.k === 'user').images.length, 1, 'its picture shows once');
  assert.deepEqual((await api('/api/queue')).queue.waiting, [], 'no longer waiting');
});

test('a queued new session keeps its message and title through a restart of the app', async () => {
  await api('/api/queue', { on: true, plugged: 1 });
  await api('/api/sessions', { client: 't1', text: 'hold the slot again SLOW8000' });
  await waitFor('the slot to be taken', async () => (await api('/api/queue')).queue.working === 1);
  const c = await api('/api/sessions', { client: 't1', text: 'third queued job', attachments: [{ name: 'shot.png', type: 'image/png', data: PNG }] });
  await sleep(1500); // its saved state written (a restart writes it on the way out; a kill does not)
  server.kill();
  await sleep(500);
  await startDocket(); // the runner keeps the sessions; the app reads their chats again from Claude Code, which has none of it
  // Back live, or (its process gone too) read from Claude Code's saved chats, which have nothing of it yet.
  const v = await waitFor('its chat', async () => { const x = await view(c.id); return x.events?.length ? x : null; });
  assert.ok(!v.cutOff, 'not called cut off');
  assert.deepEqual(said(v), ['third queued job'], 'its message is still in its chat');
  assert.equal(v.events.find((e) => e.k === 'user').images.length, 1, 'with its picture');
  await waitFor('its reply', async () => replies(await view(c.id)).some((t) => t.startsWith('got: third queued job')), 30000);
  const after = await view(c.id);
  assert.deepEqual(said(after), ['third queued job'], 'shown once after it starts');
  assert.equal(after.session.title, 'third queued job', 'its title kept');
});
