// A child closed while its Claude Code still ran does not wake its parent later (#1696). Closing ends its input, and
// Claude Code may then finish its background jobs and run one last turn with no tools; that turn's report reached the
// parent and woke it, which had already said it was done. Runs a throwaway Docket whose Claude Code is the stand-in in
// test-fixtures/fake-claude-hooks.mjs; its LATE<ms> message runs that last turn after the input closes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reportIsNews, lateFromClosed, noticeDropped } from '../reports.mjs';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT] = await freePorts(2);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1696-'));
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
const replies = (v) => v.events.filter((e) => e.k === 'text').map((e) => e.text);
const reports = (v) => v.events.filter((e) => e.k === 'child-report');

test('reportIsNews: a report from a closed child is always news, never a wake', () => {
  assert.equal(reportIsNews({ closed: true }), true);
  assert.equal(reportIsNews({ closed: true, error: true }), true, 'even a failed turn');
  assert.equal(reportIsNews({ closed: true, cause: 'agreed', lastOpen: true }), true, 'even the last open child saying ready to close');
  assert.equal(reportIsNews({ closed: true, lowGear: true }), true, 'even on a lower gear');
  assert.equal(reportIsNews({ closed: false }), false, 'an open child with no cause still wakes it');
});

test('lateFromClosed: only an archived or deleted session no longer run under its id', () => {
  assert.equal(lateFromClosed({ archived: true, current: false }), true);
  assert.equal(lateFromClosed({ deleted: true, current: false }), true);
  assert.equal(lateFromClosed({ archived: true, current: true }), false, 'resumed or still running: its messages count');
  assert.equal(lateFromClosed({ archived: false, current: false }), false, 'replaced by a restart or reload, not closed');
  assert.equal(lateFromClosed({}), false);
});

test("noticeDropped: Docket's notice never brings back a closed session", () => {
  assert.equal(noticeDropped({ archived: true }), true);
  assert.equal(noticeDropped({ deleted: true }), true);
  assert.equal(noticeDropped({ archived: true, running: true }), false, 'one still running takes it as usual');
  assert.equal(noticeDropped({ archived: true, byPerson: true }), false, 'what the person did in it still goes');
  assert.equal(noticeDropped({}), false, 'an open session gets it, resumed if need be');
});

before(async () => {
  const c = { id: 't1', name: 'T1', home: path.join(tmp, 'claude-home'), folder: path.join(tmp, 'work') };
  for (const d of [c.home, c.folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify([c]));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_REPORT_DEBOUNCE: '{"quietMs":0,"maxMs":0}', PORTAL_STATE: path.join(tmp, 'state.json'), PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_CLAUDE_SDK_EXE: path.join(ROOT, 'test-fixtures', 'fake-claude-hooks.mjs') },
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

test("a child closed while its Claude Code still runs never wakes its parent with a late turn", async () => {
  const parent = await api('/api/sessions', { client: 't1', text: 'parent job' });
  await waitFor("the parent's reply", async () => replies(await view(parent.id)).some((t) => t.startsWith('got: parent job')));
  const child = await api('/api/sessions', { client: 't1', parentId: parent.id, text: 'child job LATE2500' });
  await waitFor("the child's reply", async () => replies(await view(child.id)).some((t) => t.startsWith('got: child job')));
  // Its finished turn reports to the parent and wakes it, as usual.
  await waitFor('the first report and the turn it woke', async () => {
    const v = await view(parent.id);
    return reports(v).length === 1 && v.session.status === 'idle' && replies(v).length >= 2;
  });
  const before = await view(parent.id);

  await api(`/api/sessions/${child.id}/archive`, { client: 't1', archived: true }); // as close_session does
  await sleep(6000); // the late turn comes 2.5 s after the input closed, and a wake would follow at once

  const v = await view(parent.id);
  assert.equal(reports(v).length, 1, 'no second report: the late turn never reached the parent');
  assert.equal(replies(v).length, replies(before).length, 'the parent ran no further turn');
  assert.ok(!v.events.some((e) => /Items 4 and 5/.test(e.text || '')), 'its words are nowhere in the parent');
});
