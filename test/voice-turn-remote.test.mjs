// Read aloud takes turns across computers (#1681), end to end: two throwaway Dockets, X with remote control on and Y
// connected to it as a remote desk (and, in the last test, X connected back to Y too). Each one's page asks its own app
// for the turn (POST /api/talk/turn), as talk.mjs does before each line.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';
import { codeAt, stepOf } from '../remote.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const SECRET = 'JBSWY3DPEHPK3PXP';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1681-'));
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
let codeStep = 0;
const nextCode = () => codeAt(SECRET, codeStep = Math.max(codeStep + 1, stepOf() - 1));

const [X, Y] = await Promise.all(['x', 'y'].map(async (name) => {
  const [port, runner, remote] = await freePorts(3);
  return { name, port, runner, remote, dir: path.join(tmp, name) };
}));
const api = (s) => async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${s.port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const turn = (s, b) => api(s)('/api/talk/turn', b).then((r) => r.json);
function start(s) {
  const desk = { id: `${s.name}1`, name: `${s.name.toUpperCase()}1`, home: path.join(s.dir, 'claude-home'), folder: path.join(s.dir, 'work') };
  fs.mkdirSync(desk.home, { recursive: true }); fs.mkdirSync(desk.folder, { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'clients.json'), JSON.stringify([desk]));
  fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 }, remoteControl: { on: true, desks: [desk.id], secret: SECRET } }));
  s.proc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(s.port), DOCKET_RUNNER_PORT: String(s.runner), PORTAL_REMOTE_PORT: String(s.remote),
      PORTAL_CLIENTS: path.join(s.dir, 'clients.json'), PORTAL_STATE: path.join(s.dir, 'state.json'), PORTAL_SCHEDULES: path.join(s.dir, 'schedules.json'), PORTAL_DATA: path.join(s.dir, 'data') },
  });
  return waitFor(`Docket ${s.name} to start`, async () => (await api(s)('/api/clients?quick=1')).status === 200).then(() => api(s)('/api/remote-features', { on: true }));
}
// from adds to as a remote desk and connects, someone on to clicking Allow.
async function connect(from, to) {
  const check = (await api(to)('/api/remote-control')).json.check;
  const rd = (await api(from)('/api/remote-desks', { name: `PC ${to.name}`, address: `127.0.0.1:${to.remote}`, check })).json.id;
  const go = api(from)(`/api/remote-desks/${rd}/connect`, { code: nextCode() });
  const ask = await waitFor('the Allow card', async () => (await api(to)('/api/remote-control')).json.asks[0]);
  await api(to)('/api/remote-control/answer', { id: ask.id, allow: true });
  assert.equal((await go).json?.connected, true);
  await sleep(1500); // its live updates connect
  return rd;
}
async function stop(s) {
  const runner = await fetch(`http://127.0.0.1:${s.runner}/health`).then((r) => r.json()).catch(() => null);
  s.proc?.kill();
  if (runner?.pid) stopTree(runner.pid);
}

before(async () => { await Promise.all([start(X), start(Y)]); });
after(async () => {
  await Promise.all([stop(X), stop(Y)]);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('alone, a computer always has the turn', async () => {
  assert.equal((await turn(Y, { about: 's0:q' })).go, true);
  await turn(Y, { release: true });
});

test('connected one way: one speaks at a time, either way round, and a line said on one is not said on the other', async () => {
  await connect(Y, X); // Y connects to X
  assert.equal((await turn(Y, { about: 's1:q' })).go, true, 'Y speaks');
  const w = await turn(X, { about: 's2:q' });
  assert.ok(w.wait, 'X waits for Y');
  assert.equal((await turn(Y, { renew: true })).go, true, 'Y renews while it speaks');
  assert.ok((await turn(X, { about: 's2:q' })).wait);
  // Y's next line: X asked meanwhile, so X goes first
  assert.ok((await turn(Y, { about: 's3:q' })).wait, 'Y lets X go');
  assert.equal((await turn(X, { about: 's2:q' })).go, true, 'X speaks');
  assert.ok((await turn(Y, { about: 's3:q' })).wait, 'and Y waits for X');
  await turn(X, { release: true });
  assert.equal((await turn(Y, { about: 's3:q' })).go, true);
  await turn(Y, { release: true });
  // the same line on both: said on Y, dropped on X; said on X, dropped on Y
  const d = await turn(X, { about: 's1:q' });
  assert.equal(d.drop, true, 'Y said it'); assert.ok(d.who);
  assert.equal((await turn(X, { about: 's4:merge' })).go, true);
  await turn(X, { release: true });
  assert.equal((await turn(Y, { about: 's4:merge' })).drop, true, 'X said it');
});

test('a turn not given back ends by itself', async () => {
  assert.equal((await turn(Y, { about: 's5:q' })).go, true); // and Y's page closes without a word
  const t0 = Date.now();
  await waitFor('X to get the turn', async () => (await turn(X, { about: 's6:q' })).go, 20000);
  assert.ok(Date.now() - t0 < 14000, `within the turn's time (${Date.now() - t0} ms)`);
  await turn(X, { release: true });
});

test('connected both ways: two computers with lines to say at the same moment take turns, never overlapping', async () => {
  await connect(X, Y); // and X connects to Y too
  // Each one says three lines as talk.mjs does: ask until it gets the turn (a little apart), speak, ask for the next.
  const spans = [];
  const speaker = async (s) => {
    for (let i = 0; i < 3; i++) {
      for (;;) {
        const a = await turn(s, { about: `${s.name}${i}:q` });
        if (a.go) break;
        assert.ok(a.wait, JSON.stringify(a));
        await sleep(Math.min(a.wait, 1500) + Math.random() * 300);
      }
      const from = Date.now();
      await sleep(700); // the line
      spans.push({ who: s.name, from, to: Date.now() });
    }
    await turn(s, { release: true });
  };
  await Promise.all([speaker(X), speaker(Y)]);
  spans.sort((a, b) => a.from - b.from);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i].from >= spans[i - 1].to, `overlap: ${JSON.stringify(spans)}`);
  assert.equal(spans.length, 6);
  const order = spans.map((x) => x.who).join('');
  assert.ok(!/xxx|yyy/.test(order), `they take turns: ${order}`);
});

test('the other computer gone: no long wait', async () => {
  await stop(X);
  const t0 = Date.now();
  assert.equal((await turn(Y, { about: 's9:q' })).go, true);
  assert.ok(Date.now() - t0 < 2500, `asked in ${Date.now() - t0} ms`);
  const t1 = Date.now();
  await turn(Y, { release: true });
  assert.equal((await turn(Y, { about: 's10:q' })).go, true);
  assert.ok(Date.now() - t1 < 500, `and at once after (${Date.now() - t1} ms)`);
});
