// The mail slot the other way (#1349): a session on the computer with remote control on hands work to a desk on a
// computer connected to it. One throwaway Docket plays both computers: it has remote control on with T1 added (the
// host), and adds its own address as a remote desk (the computer that connects in), which offers its desk T3 for
// cards. The host cannot open a connection to it, so a card waits here until the remote desk connects and picks it up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';
import { codeAt, stepOf, remoteRoute, MAIL_BACK_POSTS } from '../remote.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT, REMOTE_PORT] = await freePorts(3);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1349-'));
const STATE = path.join(tmp, 'state.json'), DATA = path.join(tmp, 'data');
const SECRET = 'JBSWY3DPEHPK3PXP';
const HOST = os.hostname(); // what the connecting computer is called on the host
let server;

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
const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const events = async (id, desk) => (await api(`/api/sessions/${id}/events?client=${desk}`)).json.events;
const saved = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
// A tool called the way a session's tools reach Docket. The first card to a desk waits for the person's approval:
// approve: press Send on it as it shows.
async function tool(session, name, args, approve = false) {
  const call = fetch(URL_ + '/api/tools/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-docket-token': fs.readFileSync(path.join(DATA, 'tool-token'), 'utf8').trim() },
    body: JSON.stringify({ session, name, args }) }).then((r) => r.json());
  if (approve) {
    const card = await waitFor('the approval card', async () => (await events(session, 't1')).find((e) => e.k === 'cross' && e.state === 'pending'));
    assert.equal((await api(`/api/sessions/${session}/cross?client=t1`, { crossId: card.id, send: true })).status, 200);
  }
  const j = await call;
  return { error: !!j.isError || !!j.error, text: (j.content || []).map((c) => c.text).join('\n') || j.error || '' };
}
const handoffCard = async (session, id) => (await events(session, 't1')).filter((e) => e.k === 'desk-handoff' && e.id === id).at(-1);
// The id of the card sent with that title, once saved.
const sentId = (title) => waitFor('the card to be saved', async () => Object.values(saved().mailOut || {}).find((m) => m.back && m.title === title)?.id);
const inbox = async (desk) => (await api(`/api/sessions?client=${desk}`)).json.inbox || [];
let codeStep = 0;
const nextCode = () => codeAt(SECRET, codeStep = Math.max(codeStep + 1, stepOf() - 1));
// Connects the remote desk (the computer that connects in), clicking Allow on the host.
async function connect(rd) {
  const go = api(`/api/remote-desks/${rd}/connect`, { code: nextCode() });
  const ask = await waitFor('the Allow card', async () => (await api('/api/remote-control')).json.asks[0]);
  await api('/api/remote-control/answer', { id: ask.id, allow: true });
  assert.equal((await go).json?.connected, true);
}

before(async () => {
  const desks = ['t1', 't3'].map((id) => ({ id, name: id.toUpperCase(), home: path.join(tmp, id, 'claude-home'), folder: path.join(tmp, id, 'work'), grokHome: path.join(tmp, id, 'grok-home'), defaultEngine: 'grok' }));
  for (const c of desks) for (const d of [c.home, c.folder, c.grokHome]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify(desks));
  fs.writeFileSync(STATE, JSON.stringify({ sessions: {}, updates: { minutes: 0 }, remoteControl: { on: true, desks: ['t1'], secret: SECRET } }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_REMOTE_PORT: String(REMOTE_PORT),
      PORTAL_CLIENTS: path.join(tmp, 'clients.json'), PORTAL_STATE: STATE, PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: DATA,
      PORTAL_GROK_EXE: path.join(HERE, '..', 'test-fixtures', 'fake-acp-agent.mjs') },
  });
  await waitFor('the test Docket to start', async () => (await api('/api/clients?quick=1')).status === 200, 30000);
  await api('/api/remote-features', { on: true });
});

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('the requests about held cards are never desk routes: the host answers them itself', () => {
  for (const p of MAIL_BACK_POSTS) assert.equal(remoteRoute('POST', p), null, p);
});

test('a desk offered by a computer connected here gets a card that waits until it is picked up, and reports come back (#1349)', async () => {
  const s = (await api('/api/sessions', { client: 't1', text: 'hello', engine: 'grok', settings: { permissionMode: 'bypassPermissions' } })).json.id;
  await waitFor('the session on t1 to answer', async () => (await events(s, 't1')).some((e) => e.k === 'text'));
  const target = `T3 on ${HOST}`;

  // The computer that connects in: added here by its address, offering nothing yet.
  const check = (await api('/api/remote-control')).json.check;
  const rd = (await api('/api/remote-desks', { name: 'Desk PC', address: `127.0.0.1:${REMOTE_PORT}`, check })).json.id;
  // Every desk of its own is offered by default (#1372), with no choice made there.
  assert.deepEqual((await api('/api/remote-desks')).json.find((x) => x.id === rd).offer, ['t1', 't3']);
  await connect(rd);
  const offered = () => (Object.values(saved().mailIn || {})[0]?.desks || []).map((x) => x.id).join();
  await waitFor('the default offer to reach the host', async () => offered() === 't1,t3');
  let r = await tool(s, 'propose_to_desk', { desk: 'Nowhere', title: 'x', brief: 'y' });
  assert.match(r.text, new RegExp(`T1 on ${HOST} \\(another computer\\)`), 'listed with no setup');

  // Turning T1 off there (a choice made on that computer); the host then lists only T3.
  const v = (await api(`/api/remote-desks/${rd}/offer`, { desks: ['t3', 'nope'] })).json;
  assert.deepEqual(v.offer, ['t3'], 'only a desk of its own');
  await waitFor('the offer to reach the host', async () => offered() === 't3');
  r = await tool(s, 'propose_to_desk', { desk: 'Nowhere', title: 'x', brief: 'y' });
  assert.ok(!r.text.includes(`T1 on ${HOST}`), 'a desk turned off is not listed');
  assert.match(r.text, new RegExp(`T3 on ${HOST} \\(another computer\\)`), 'named among the desks it can reach');
  r = await tool(s, 'ask_desk', { desk: target, question: 'What?' });
  assert.match(r.text, /only propose_to_desk/, 'ask_desk does not reach it');

  // Not connected: the card waits here, and the tool says so.
  await api(`/api/remote-desks/${rd}/disconnect`, {});
  await waitFor('the host to see it gone', async () => !(await api('/api/remote-control')).json.connections.length);
  r = await tool(s, 'propose_to_desk', { desk: target, title: 'Research', brief: 'Find out X. '.repeat(1000) }, true);
  assert.ok(!r.error, r.text);
  assert.match(r.text, /not connected now: the card waits on this computer/);
  const id = await sentId('Research');
  assert.equal((await handoffCard(s, id)).held, true, 'the chat card says it waits to be picked up');
  assert.deepEqual(await inbox('t3'), [], 'nothing on T3 yet');

  // It connects: the card is picked up, under the same id, from that computer, never for the autopilot.
  await connect(rd);
  const it = await waitFor('the card on T3', async () => (await inbox('t3')).find((x) => x.id === id));
  assert.equal(it.mailFrom.computer, 'Desk PC');
  assert.equal(it.fromName, `T1 on Desk PC`);
  assert.equal(it.brief.length, 'Find out X. '.repeat(1000).trim().length, 'a brief longer than the old 8000');
  await waitFor('the chat card to stop waiting', async () => !(await handoffCard(s, id)).held);
  assert.ok((await events(s, 't1')).some((e) => e.k === 'note' && /picked up "Research"/.test(e.text)));

  // A person there starts it: the start and its closing reply come back to the session here.
  const child = (await api(`/api/inbox/${id}/start?client=t3`, {})).json.id;
  assert.ok(child, 'started on T3');
  const done = await waitFor('the closing reply to come back', async () => { const c = await handoffCard(s, id); return c.state === 'done' && c; });
  assert.ok(done.startedAt, 'its start came back first');
  assert.ok(done.text, 'with its closing reply');
  assert.equal(done.childId || '', '', 'no session to open here: it is on the other computer');
  assert.ok((await events(s, 't1')).some((e) => e.k === 'note' && /started "Research"/.test(e.text)));

  // Take it back while it still waits here: it never reaches T3.
  await api(`/api/remote-desks/${rd}/disconnect`, {});
  await waitFor('the host to see it gone', async () => !(await api('/api/remote-control')).json.connections.length);
  r = await tool(s, 'propose_to_desk', { desk: target, title: 'Second', brief: 'Something else.' });
  assert.ok(!r.error, r.text);
  const id2 = await sentId('Second');
  const card2 = await handoffCard(s, id2);
  assert.equal((await api(`/api/inbox/${id2}/withdraw?client=${card2.to}`, {})).status, 200);
  assert.equal((await handoffCard(s, id2)).state, 'withdrawn');
  await connect(rd);
  await sleep(1500);
  assert.ok(!(await inbox('t3')).some((x) => x.id === id2), 'a card taken back is not picked up');

  // Picked up, then taken back from here: that computer drops it on its next pickup, and says so.
  r = await tool(s, 'propose_to_desk', { desk: target, title: 'Third', brief: 'And this.' });
  const id3 = await sentId('Third');
  await waitFor('the third card on T3', async () => (await inbox('t3')).some((x) => x.id === id3));
  assert.equal((await api(`/api/inbox/${id3}/withdraw?client=${(await handoffCard(s, id3)).to}`, {})).status, 200);
  await waitFor('it to leave T3', async () => !(await inbox('t3')).some((x) => x.id === id3));
  await waitFor('the chat card to say taken back', async () => (await handoffCard(s, id3)).state === 'withdrawn');

  // Offering nothing again: the host no longer lists it.
  await api(`/api/remote-desks/${rd}/offer`, { desks: [] });
  await waitFor('the offer to end', async () => !Object.keys(saved().mailIn || {}).length);
  r = await tool(s, 'propose_to_desk', { desk: target, title: 'x', brief: 'y' });
  assert.match(r.text, /There is no desk/);
});

// The Ask desk? and Hand over? cards from another computer (#1394): Don't send and Send pressed on the desk's tab there
// (here, the remote desk's tab for T1) reach the waiting call, which gets the same answer as at this computer. The
// call's answer begins at once, so the tools program's fetch does not give up on a card left waiting five minutes.
test('Send and Don\'t send on a Hand over? card work from another computer (#1394)', async () => {
  const rd = (await api('/api/remote-desks')).json[0].id; // the remote desk the test above added
  if (!(await api('/api/remote-control')).json.connections.length) await connect(rd);
  const tab = `${rd}-t1`;
  const s = (await api('/api/sessions', { client: 't1', text: 'hello', engine: 'grok', settings: { permissionMode: 'bypassPermissions' } })).json.id;
  await waitFor('the session on t1 to answer', async () => (await events(s, 't1')).some((e) => e.k === 'text'));
  const propose = async (title, send) => {
    const call = fetch(URL_ + '/api/tools/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-docket-token': fs.readFileSync(path.join(DATA, 'tool-token'), 'utf8').trim() },
      body: JSON.stringify({ session: s, name: 'propose_to_desk', args: { desk: 'T3', title, brief: 'Look into it.' } }) });
    const begun = await Promise.race([call, sleep(10000).then(() => null)]);
    assert.ok(begun, 'the answer begins while the card waits');
    assert.equal(begun.status, 200);
    const card = await waitFor('the approval card', async () => (await events(s, 't1')).find((e) => e.k === 'cross' && e.state === 'pending'));
    const r = await api(`/api/sessions/${s}/cross?client=${tab}`, { crossId: card.id, send });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const j = await begun.json();
    return (j.content || []).map((c) => c.text).join('\n');
  };
  assert.match(await propose('Not this', false), /chose not to hand this to T3\. Nothing was sent/);
  assert.ok(!(await inbox('t3')).some((x) => x.title === 'Not this'), 'nothing reached T3');
  assert.doesNotMatch(await propose('This one', true), /chose not|could not/);
  await waitFor('the card on T3', async () => (await inbox('t3')).some((x) => x.title === 'This one'));
  // A card no longer waiting answers in words.
  const gone = await api(`/api/sessions/${s}/cross?client=${tab}`, { crossId: 'cross_nope', send: true });
  assert.equal(gone.status, 404);
  assert.match(gone.json.error, /no longer waiting/);
});
