// A session in Auto stays in Auto in Shift (#1718). Claude Code runs Auto on some models only: on a Bedrock desk not on
// Sonnet 4.6, which this computer took as its top gear on a new-model card. Moved onto it, a session leaves Auto for Ask
// before acting by itself, with no error, while the page went on showing Auto. Now a session in Auto starts, shifts up,
// is shifted and is raised only onto gears that run Auto, a switch to Auto moves a Shift session off one that can't, a
// mode Claude Code refuses is not left showing, and the page shows the mode Claude Code reports.
// Runs a throwaway Docket whose Claude Code is test-fixtures/fake-claude-hooks.mjs, which refuses Auto on a Sonnet 4.6
// model as the real one does on Bedrock, and whose desks list that gear with auto: false (Claude Code's supportsAutoMode).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { freePorts, stopTree, TEST_DOCKET_ENV } from './free-port.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const [PORT, RUNNER_PORT] = await freePorts(2);
const URL_ = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-1718-'));
const DATA = path.join(tmp, 'data');
let server;

const api = async (p, body) => {
  const r = await fetch(URL_ + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json()) };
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
const view = (id, desk) => api(`/api/sessions/${id}/events?client=${desk}`);
const idle = (id, desk) => waitFor(`${id} to be idle`, async () => (await view(id, desk)).session.status === 'idle');
const notes = async (id, desk) => (await view(id, desk)).events.filter((e) => e.k === 'note').map((e) => e.text);
// What the fake Claude says it has now: SHOWMODE gives { mode, setModeCount }, WHICHMODEL { model, setModelCount }.
async function fake(id, desk, word) {
  const prefix = word === 'SHOWMODE' ? 'mode: ' : 'model: ';
  const said = async () => (await view(id, desk)).events.filter((e) => e.k === 'text' && e.text.startsWith(prefix));
  const n = (await said()).length;
  await idle(id, desk);
  await api(`/api/sessions/${id}/send?client=${desk}`, { text: word });
  const t = await waitFor(`${word} reply`, async () => { const x = await said(); return x.length > n ? x.at(-1).text : null; });
  await idle(id, desk);
  return JSON.parse(t.slice(prefix.length));
}
async function start(desk, permissionMode) {
  const { id } = await api('/api/sessions', { client: desk, text: 'hello', settings: { permissionMode } });
  await waitFor('the first reply', async () => (await view(id, desk)).events.some((e) => e.k === 'text' && e.text.startsWith('got: hello')));
  await idle(id, desk);
  return id;
}
const toolToken = () => fs.readFileSync(path.join(DATA, 'tool-token'), 'utf8').trim();
const callTool = (session, name, args) => fetch(URL_ + '/api/tools/call', { method: 'POST', headers: { 'content-type': 'application/json', 'x-docket-token': toolToken() }, body: JSON.stringify({ session, name, args }) }).then((r) => r.json());
const text = (r) => r.content.map((c) => c.text).join('');
const uuidIn = (t) => t.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0];
// The plugin hook's question before an edit (plugin/hooks/shift-first-edit.mjs), as Claude Code would send it.
const shiftUp = async (id) => {
  const r = await fetch(URL_ + '/api/hooks/shift-up', { method: 'POST', headers: { 'content-type': 'application/json', 'x-docket-token': createHmac('sha256', toolToken()).update('hook:' + id).digest('hex') },
    body: JSON.stringify({ session: id, tool: 'Edit', input: { file_path: 'a.txt', old_string: 'a', new_string: 'b' }, toolUseId: `toolu_${id.slice(0, 8)}` }) });
  return r.json();
};

before(async () => {
  // t1 starts sessions on the top gear, t2 on Haiku. Both list Sonnet 4.6, the top gear here, as running no Auto.
  const desk = (id, extra = {}) => ({ id, name: id.toUpperCase(), home: path.join(tmp, `home-${id}`), folder: path.join(tmp, `work-${id}`), ...extra });
  const desks = [desk('t1'), desk('t2', { startGear: { claude: 'haiku' } })];
  for (const c of desks) for (const d of [c.home, c.folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'clients.json'), JSON.stringify(desks));
  const list = { at: Date.now(), models: [{ id: 'claude-haiku-5-5', name: 'Haiku 5.5', auto: true }, { id: 'claude-opus-5-5', name: 'Opus 5.5', auto: true }, { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', auto: false }] };
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, updates: { minutes: 0 },
    gearOverrides: { claude: { top: { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', key: 'claude-sonnet-4-6' } } },
    modelLists: { desks: { t1: { claude: list }, t2: { claude: list } }, seen: {}, answers: {} } }));
  await startApp();
});
// The app, started again by the restart test; the runner and its sessions stay up meanwhile.
async function startApp() {
  server = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ...TEST_DOCKET_ENV, PORTAL_PORT: String(PORT), DOCKET_RUNNER_PORT: String(RUNNER_PORT), PORTAL_CLIENTS: path.join(tmp, 'clients.json'),
      PORTAL_STATE: path.join(tmp, 'state.json'), PORTAL_SCHEDULES: path.join(tmp, 'schedules.json'), PORTAL_DATA: DATA,
      PORTAL_CLAUDE_SDK_EXE: path.join(ROOT, 'test-fixtures', 'fake-claude-hooks.mjs') },
  });
  await waitFor('the test Docket to start', () => api('/api/clients?quick=1').then((r) => r.status === 200));
}

after(async () => {
  const runner = await fetch(`http://127.0.0.1:${RUNNER_PORT}/health`).then((r) => r.json()).catch(() => null);
  server?.kill();
  if (runner?.pid) stopTree(runner.pid);
  await sleep(300);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
});

test('a new Shift session in Auto starts on the highest gear that runs Auto; in another mode on the top gear', async () => {
  const auto = await start('t1', 'auto');
  assert.deepEqual(await fake(auto, 't1', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 0 });
  assert.deepEqual(await fake(auto, 't1', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });
  assert.equal((await view(auto, 't1')).session.settings.permissionMode, 'auto');
  const edits = await start('t1', 'acceptEdits');
  assert.deepEqual(await fake(edits, 't1', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 0 });
  assert.deepEqual(await fake(edits, 't1', 'SHOWMODE'), { mode: 'acceptEdits', setModeCount: 0 });
});

test('shift-up before an edit goes to the highest gear that runs Auto for a session in Auto, and to the top gear otherwise', async () => {
  const auto = await start('t2', 'auto');
  assert.deepEqual(await fake(auto, 't2', 'WHICHMODEL'), { model: 'claude-haiku-5-5', setModelCount: 0 });
  assert.deepEqual(await shiftUp(auto), { deny: 'Docket shifted this session up to Opus 5.5 before this change, because it was chosen on a lower gear, so it was not made. Check it and make it again now; this step runs on Opus 5.5.' });
  assert.deepEqual(await fake(auto, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(auto, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });
  assert.equal((await view(auto, 't2')).session.settings.permissionMode, 'auto');

  const edits = await start('t2', 'acceptEdits');
  assert.deepEqual(await shiftUp(edits), { deny: 'Docket shifted this session up to Sonnet 4.6 before this change, because it was chosen on a lower gear, so it was not made. Check it and make it again now; this step runs on Sonnet 4.6.' });
  assert.deepEqual(await fake(edits, 't2', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 1 });
  assert.deepEqual(await fake(edits, 't2', 'SHOWMODE'), { mode: 'acceptEdits', setModeCount: 0 });
});

test('shift_gear turns down a gear that cannot run Auto for a session in Auto, and shifts to one that can', async () => {
  const id = await start('t2', 'auto');
  const no = await callTool(id, 'shift_gear', { to: 'claude-sonnet-4-6', reason: 'hard part' });
  assert.equal(no.isError, true);
  assert.equal(text(no), "Not shifted: Sonnet 4.6 can't run in Auto mode on this desk, and this session is in Auto, which it would drop to Ask before acting there. The highest gear it can use in Auto is opus (Opus 5.5).");
  assert.deepEqual(await fake(id, 't2', 'WHICHMODEL'), { model: 'claude-haiku-5-5', setModelCount: 0 });
  const yes = await callTool(id, 'shift_gear', { to: 'opus', reason: 'hard part' });
  assert.equal(text(yes), 'Shifted to Opus 5.5. It applies from your next step.');
  assert.deepEqual(await fake(id, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(id, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });
  const edits = await start('t2', 'acceptEdits');
  assert.equal(text(await callTool(edits, 'shift_gear', { to: 'claude-sonnet-4-6', reason: 'hard part' })), 'Shifted to Sonnet 4.6. It applies from your next step.', 'not in Auto: any shown gear');
  assert.deepEqual(await fake(edits, 't2', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 1 });
});

test('the page shows the mode Claude Code reports, and a mode Claude Code refuses is not left showing', async () => {
  const id = await start('t2', 'auto');
  // The person picks Sonnet 4.6 for it in the model menu: Claude Code leaves Auto by itself, and the page follows.
  assert.equal((await api(`/api/sessions/${id}/settings?client=t2`, { model: 'claude-sonnet-4-6' })).status, 200);
  await waitFor('the mode Claude Code reports', async () => (await view(id, 't2')).session.settings.permissionMode === 'default');
  assert.deepEqual(await fake(id, 't2', 'SHOWMODE'), { mode: 'default', setModeCount: 0 });
  assert.equal((await notes(id, 't2')).filter((t) => t.startsWith('Claude Code put this session')).join('\n'), "Claude Code put this session in Ask before acting: Sonnet 4.6 can't run in Auto mode on this desk");
  // Back to Auto on that model: refused, and the page keeps the mode it is really in.
  const r = await api(`/api/sessions/${id}/settings?client=t2`, { permissionMode: 'auto' });
  assert.deepEqual(r, { status: 400, error: 'Cannot set permission mode to auto: auto mode unavailable for this model' });
  assert.equal((await view(id, 't2')).session.settings.permissionMode, 'default');
  assert.deepEqual(await fake(id, 't2', 'SHOWMODE'), { mode: 'default', setModeCount: 1 });

  // A session started in Auto on that model, as the person picked it: Claude Code starts it in Ask before acting.
  const { id: picked } = await api('/api/sessions', { client: 't2', text: 'hello', settings: { permissionMode: 'auto', model: 'claude-sonnet-4-6' } });
  await waitFor('the mode it started in', async () => (await view(picked, 't2')).session.settings.permissionMode === 'default');
  await idle(picked, 't2');
  assert.deepEqual(await fake(picked, 't2', 'SHOWMODE'), { mode: 'default', setModeCount: 0 });
  assert.equal((await notes(picked, 't2')).filter((t) => t.startsWith('Claude Code put this session')).join('\n'), "Claude Code put this session in Ask before acting: Sonnet 4.6 can't run in Auto mode on this desk");

  // Out of Auto for another reason, on a model that runs it: the page follows, with no line about the model.
  const other = await start('t2', 'auto');
  await api(`/api/sessions/${other}/send?client=t2`, { text: 'GOMODE default' });
  await waitFor('the mode it left Auto for', async () => (await view(other, 't2')).session.settings.permissionMode === 'default');
  assert.deepEqual((await notes(other, 't2')).filter((t) => t.startsWith('Claude Code put this session')), []);
  // A change between other modes on the model that can't run Auto (a plan approved): followed, with no line either.
  const plan = await start('t1', 'plan');
  await api(`/api/sessions/${plan}/send?client=t1`, { text: 'GOMODE acceptEdits' });
  await waitFor('the mode after the plan', async () => (await view(plan, 't1')).session.settings.permissionMode === 'acceptEdits');
  assert.deepEqual(await fake(plan, 't1', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 0 });
  assert.deepEqual((await notes(plan, 't1')).filter((t) => t.startsWith('Claude Code put this session')), []);
});

test('a Shift session switched to Auto on a gear that cannot run it moves to the highest that can first', async () => {
  const id = await start('t1', 'acceptEdits');
  assert.deepEqual(await fake(id, 't1', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 0 });
  const r = await api(`/api/sessions/${id}/settings?client=t1`, { permissionMode: 'auto' });
  assert.equal(r.status, 200);
  assert.equal(r.settings.permissionMode, 'auto');
  assert.deepEqual(await fake(id, 't1', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(id, 't1', 'SHOWMODE'), { mode: 'auto', setModeCount: 1 });
  assert.equal((await notes(id, 't1')).filter((t) => t.startsWith('Shifted to')).join('\n'), "Shifted to Opus 5.5: Sonnet 4.6 can't run in Auto mode on this desk");

  // A session in Auto on a model the person picked, switched to Shift: onto the highest gear that runs Auto, not the top one.
  const { id: picked } = await api('/api/sessions', { client: 't1', text: 'hello', settings: { permissionMode: 'auto', model: 'claude-opus-5-5' } });
  await waitFor('its first reply', async () => (await view(picked, 't1')).events.some((e) => e.k === 'text' && e.text.startsWith('got: hello')));
  await idle(picked, 't1');
  assert.equal((await api(`/api/sessions/${picked}/settings?client=t1`, { model: 'shift' })).status, 200);
  assert.deepEqual(await fake(picked, 't1', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(picked, 't1', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });
});

test("a child of a session in Auto starts on a gear that runs Auto, and its parent can't raise it onto one that doesn't", async () => {
  const parent = await start('t2', 'auto');
  const child = async (title, gear) => {
    const r = await callTool(parent, 'start_session', { title, prompt: `${title} brief`, initiation: 'user_asked', start_gear: gear });
    const id = text(r).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0];
    assert.ok(id, text(r));
    await waitFor(`${title} to answer`, async () => (await view(id, 't2')).events.some((e) => e.k === 'text' && e.text.startsWith('got: ')));
    await idle(id, 't2');
    return id;
  };
  const top = await child('On the top gear', 'claude-sonnet-4-6');
  assert.equal((await view(top, 't2')).session.settings.permissionMode, 'auto', "the parent's mode");
  assert.deepEqual(await fake(top, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 0 });
  assert.deepEqual(await fake(top, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });

  const low = await child('On Haiku', 'haiku');
  const no = await callTool(parent, 'send_to_session', { id: low, message: 'once more', gear: 'claude-sonnet-4-6' });
  assert.equal(no.isError, true);
  assert.equal(text(no), "Not sent: Sonnet 4.6 can't run in Auto mode on this desk, and that session is in Auto, which it would drop to Ask before acting there. Send it again with gear set to opus (Opus 5.5), the highest it can use in Auto, or without gear.");
  assert.deepEqual(await fake(low, 't2', 'WHICHMODEL'), { model: 'claude-haiku-5-5', setModelCount: 0 });
  const yes = await callTool(parent, 'send_to_session', { id: low, message: 'once more', gear: 'opus' });
  assert.match(text(yes), /^Sent, after raising it to Opus 5\.5\./);
  await waitFor('the message after the raise', async () => (await view(low, 't2')).events.some((e) => e.k === 'text' && e.text.startsWith('got: once more')));
  assert.deepEqual(await fake(low, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(low, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });

  const editsParent = await start('t2', 'acceptEdits');
  const r = await callTool(editsParent, 'start_session', { title: 'Not in Auto', prompt: 'Not in Auto brief', initiation: 'user_asked', start_gear: 'haiku' });
  const kid = text(r).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)[0];
  await waitFor('the child to answer', async () => (await view(kid, 't2')).events.some((e) => e.k === 'text' && e.text.startsWith('got: ')));
  await idle(kid, 't2');
  assert.match(text(await callTool(editsParent, 'send_to_session', { id: kid, message: 'once more', gear: 'claude-sonnet-4-6' })), /^Sent, after raising it to Sonnet 4\.6\./, 'not in Auto: raised onto it');
});

test('while Ask me for this step holds a session in Ask before acting, it shifts up and starts children as in Auto', async () => {
  const id = await start('t2', 'auto');
  await api(`/api/sessions/${id}/send?client=t2`, { text: 'ASKSTEP' });
  const note = await waitFor('the refused command', async () => (await view(id, 't2')).events.find((e) => e.k === 'refused' && /SLOW5000/.test(e.step || '')));
  await idle(id, 't2');
  const r = await api(`/api/sessions/${id}/refused-ask?client=t2`, { note: note.id });
  assert.equal(r.status, 200);
  assert.equal(r.settings.permissionMode, 'default', 'in Ask before acting for the step');
  // While its turn on the step's notice runs: an edit shifts it to the highest gear that runs Auto, not the top one...
  assert.deepEqual(await shiftUp(id), { deny: 'Docket shifted this session up to Opus 5.5 before this change, because it was chosen on a lower gear, so it was not made. Check it and make it again now; this step runs on Opus 5.5.' });
  // ...shift_gear keeps it off the gear that can't run Auto...
  assert.equal(text(await callTool(id, 'shift_gear', { to: 'claude-sonnet-4-6', reason: 'hard part' })), "Not shifted: Sonnet 4.6 can't run in Auto mode on this desk, and this session is in Auto, which it would drop to Ask before acting there. The highest gear it can use in Auto is opus (Opus 5.5).");
  // ...and a child it starts is in Auto, on a gear that runs it.
  const kid = uuidIn(text(await callTool(id, 'start_session', { title: 'During the step', prompt: 'During the step brief', initiation: 'user_asked', start_gear: 'claude-sonnet-4-6' })));
  assert.equal((await view(id, 't2')).session.settings.permissionMode, 'default', 'still in the step');
  assert.equal((await view(kid, 't2')).session.settings.permissionMode, 'auto');
  // The turn over, it goes back to Auto, which its gear runs.
  await waitFor('back in Auto', async () => (await view(id, 't2')).session.settings.permissionMode === 'auto');
  assert.deepEqual(await fake(id, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(id, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 2 });
  await waitFor('the child to answer', async () => (await view(kid, 't2')).events.some((e) => e.k === 'text' && e.text.startsWith('got: ')));
  assert.deepEqual(await fake(kid, 't2', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 0 });
  assert.deepEqual(await fake(kid, 't2', 'SHOWMODE'), { mode: 'auto', setModeCount: 0 });
});

test('a running session Docket still records in Auto but finds on a gear that cannot run it is moved and put back in Auto after a restart', async () => {
  // As before this fix: shifted onto Sonnet 4.6, Claude Code left Auto for Ask before acting, and the record kept Auto.
  const id = await start('t1', 'default');
  assert.deepEqual(await fake(id, 't1', 'WHICHMODEL'), { model: 'claude-sonnet-4-6', setModelCount: 0 });
  await sleep(1500); // the record is saved
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8'));
  assert.equal(saved.sessions[id].gear, 'claude-sonnet-4-6');
  saved.sessions[id].settings.permissionMode = 'auto';
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify(saved));
  await startApp();
  await waitFor('the session picked up again', async () => (await notes(id, 't1')).some((t) => t.startsWith('Shifted to')));
  assert.equal((await notes(id, 't1')).filter((t) => t.startsWith('Shifted to')).join('\n'), "Shifted to Opus 5.5: Sonnet 4.6 can't run in Auto mode on this desk");
  assert.deepEqual(await fake(id, 't1', 'WHICHMODEL'), { model: 'claude-opus-5-5', setModelCount: 1 });
  assert.deepEqual(await fake(id, 't1', 'SHOWMODE'), { mode: 'auto', setModeCount: 1 });
  assert.equal((await view(id, 't1')).session.settings.permissionMode, 'auto');
});
