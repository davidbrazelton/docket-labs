// Docket on a phone (#1793), end to end: a throwaway Docket with Reach from anywhere on, the relay's stand-in
// (relay/desks/local.mjs), and a phone (relay/phone/channel.mjs, as the phone app uses it) pairing with the QR code's
// link and an authenticator code, then asking what another Docket may: the added desk only, merging with a code,
// cut off when removed. The desks' agent is the stand-in in test-fixtures/fake-acp-agent.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';
import { codeAt, stepOf, newRelayKey } from '../remote.mjs';
import { startRelay } from '../relay/desks/local.mjs';
import { connectPhone, newDeviceKey, parsePairLink } from '../relay/phone/channel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT, REMOTE_PORT] = await freePorts(3);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1793-'));
const STATE = path.join(tmp, 'state.json');
const SECRET = 'JBSWY3DPEHPK3PXP';
let server, relay, relayUrl;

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
const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
let codeStep = 0;
const nextCode = () => codeAt(SECRET, codeStep = Math.max(codeStep + 1, stepOf() - 1));
const savedPhones = () => JSON.parse(fs.readFileSync(STATE, 'utf8')).remoteControl.phones || [];

before(async () => {
  relay = await startRelay(0); relayUrl = `http://127.0.0.1:${relay.port}`;
  const desks = ['t1', 't2'].map((id) => ({ id, name: id.toUpperCase(), home: path.join(tmp, id, 'claude-home'), folder: path.join(tmp, id, 'work'), grokHome: path.join(tmp, id, 'grok-home'), defaultEngine: 'grok' }));
  for (const c of desks) for (const d of [c.home, c.folder, c.grokHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify(desks));
  fs.writeFileSync(STATE, JSON.stringify({ sessions: {}, updates: { minutes: 0 }, remoteControl: { on: false, desks: ['t1'], secret: SECRET, relay: { on: true, key: newRelayKey() } } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_REMOTE_PORT: String(REMOTE_PORT),
      PORTAL_RELAY_URL: relayUrl, PORTAL_PHONE_APP: 'https://phone.example.test', PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: STATE, PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: path.join(tmp, 'data'),
      PORTAL_GROK_EXE: path.join(HERE, '..', 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  await waitFor('the test Docket to start', async () => (await api('/api/clients?quick=1')).status === 200, 30000);
  await waitFor('the line to the relay', async () => (await api('/api/remote-control')).json?.relay?.connected);
});

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await relay?.close();
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

let device, pairing, phone;
const connect = (auth, dev = device) => connectPhone({ relay: relayUrl, room: pairing.room, hostPub: pairing.hostPub, device: dev, auth, WS: WebSocket });

test('Add a phone shows a QR code whose link pairs the phone once, with an authenticator code', async () => {
  const offer = (await api('/api/remote-control/phone/pair', {})).json;
  assert.match(offer.link, /^https:\/\/phone\.example\.test\/#pair=/);
  assert.match(offer.qr, /<svg/);
  pairing = parsePairLink(offer.link);
  assert.ok(pairing, 'the link reads back');
  device = await newDeviceKey();
  phone = await connect({ name: 'Pixel 9', pair: pairing.secret, code: '000000' });
  assert.equal(phone.hello.t, 'need-code', 'a wrong code is asked again');
  const ok = new Promise((r) => phone.onEvent(r));
  await phone.send({ t: 'code', code: nextCode() }); // typed again on the same channel
  const hello = await ok;
  assert.equal(hello.t, 'ok');
  assert.deepEqual(hello.desks.map((d) => d.id), ['t1'], 'only the added desk');
  await waitFor('the phone to be saved', async () => savedPhones().length === 1);
  assert.equal(savedPhones()[0].name, 'Pixel 9');
  const rc = (await api('/api/remote-control')).json;
  assert.equal(rc.phones[0].connected, true);
  assert.ok(rc.connections.some((c) => c.phone && c.name === 'Pixel 9'), 'shown under Connected now');
  // The same link again does nothing: it worked once.
  const again = await connect({ name: 'Other', pair: pairing.secret, code: '111111' }, await newDeviceKey());
  assert.equal(again.hello.t, 'refused');
  assert.equal(savedPhones().length, 1);
});

test('a paired phone asks what another Docket may, on the added desk only, and hears live updates', async () => {
  assert.deepEqual((await phone.request('GET', '/api/clients')).json.map((c) => c.id), ['t1']);
  assert.equal((await phone.request('GET', '/api/sessions?client=t1')).status, 200);
  assert.equal((await phone.request('GET', '/api/sessions?client=t2')).status, 403, 'a desk not added');
  assert.equal((await phone.request('GET', '/api/files/raw?sessionId=x&path=a.txt')).status, 403, 'no files to a phone yet');
  assert.equal((await phone.request('POST', '/api/remote-control/relay', { on: false })).status, 403, 'nothing of the setup');
  const heard = [];
  phone.onEvent((m) => heard.push(m));
  const s = (await phone.request('POST', '/api/sessions', { client: 't1', text: 'hello from the phone', engine: 'grok', settings: { permissionMode: 'bypassPermissions' } })).json;
  assert.ok(s.id, 'a session started from the phone');
  await waitFor('the session to answer', async () => (await phone.request('GET', `/api/sessions/${s.id}/events?client=t1`)).json.events.some((e) => e.k === 'text'));
  await waitFor('a live update about it', async () => heard.some((m) => m.id === s.id || m.session?.id === s.id));
  const merge = await phone.request('POST', `/api/sessions/${s.id}/send`, { text: 'merge' });
  assert.equal(merge.status, 403);
  assert.equal(merge.json.needCode, true, 'merging asks for a code');
  assert.equal((await phone.request('POST', `/api/sessions/${s.id}/send`, { text: 'merge' }, { code: '000000' })).json.needCode, true);
  assert.equal((await phone.request('POST', `/api/sessions/${s.id}/send`, { text: 'merge' }, { code: nextCode() })).status, 200, 'with a code it goes');
});

test('the phone comes back without a code while trusted, needs one after the authenticator is set up again, and once removed is refused', async () => {
  const second = await connect({ name: 'Pixel 9' });
  assert.equal(second.hello.t, 'ok', 'trusted: no code needed');
  second.close();
  const stranger = await connect({ name: 'Stranger' }, await newDeviceKey());
  assert.equal(stranger.hello.t, 'refused', 'a phone never paired');
  // Trust runs out after 30 days; the test can't wait, but setting up the authenticator again does the same at once,
  // and ends the phone's connection.
  const closed = new Promise((r) => phone.onClose(r));
  const setup = (await api('/api/remote-control/authenticator', {})).json;
  assert.equal((await api('/api/remote-control/authenticator/confirm', { code: codeAt(setup.key.replace(/ /g, ''), stepOf()) })).status, 200);
  await closed;
  const lapsed = await connect({ name: 'Pixel 9' });
  assert.equal(lapsed.hello.t, 'need-code');
  lapsed.close();
  await api('/api/remote-control/phone/remove', { id: savedPhones()[0].id });
  await waitFor('the phone to be forgotten', async () => savedPhones().length === 0);
  const back = await connect({ name: 'Pixel 9' });
  assert.equal(back.hello.t, 'refused');
});
