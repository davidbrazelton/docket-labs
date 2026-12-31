// A desk's session list re-reads only the conversation files that changed (session-rows.mjs, #1601), and gives exactly what
// the SDK's listSessions({}) gives, checked against the real SDK on a made-up Claude home. Run with: npm test
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listSessions, getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { savedSessionList, REREAD_MAX } from '../session-rows.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-rows-'));
const before = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = home;
after(() => {
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
  fs.rmSync(home, { recursive: true, force: true });
});

const folder = (name) => { const d = path.join(home, 'projects', name); fs.mkdirSync(d, { recursive: true }); return d; };
const acme = folder('C--Work-acme'), beta = folder('C--Work-beta');
let clock = Date.parse('2026-10-01T10:00:00Z');
const line = (id, o) => JSON.stringify({ parentUuid: null, isSidechain: false, cwd: 'C:\\Work\\acme', sessionId: id, uuid: randomUUID(), timestamp: new Date(clock += 60000).toISOString(), ...o }) + '\n';
const ask = (id, text, o = {}) => line(id, { type: 'user', message: { role: 'user', content: text }, ...o });
const reply = (id, text) => line(id, { type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const touch = (f) => { const t = new Date(clock += 60000); fs.utimesSync(f, t, t); };
function session(dir, text, id = randomUUID()) {
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, ask(id, text) + reply(id, 'Done.'));
  touch(f);
  return { id, f };
}

let reads = 0, lists = 0;
const rows = savedSessionList({
  listSessions: (o) => { lists++; return listSessions(o); },
  getSessionInfo: (id) => { reads++; return getSessionInfo(id); },
});
async function same(expect) {
  reads = 0; lists = 0;
  const got = await rows('acme', home);
  assert.deepEqual(got, await listSessions({}));
  assert.deepEqual({ reads, lists }, expect);
  return got;
}

const a = session(acme, 'Fix the invoice export'), b = session(acme, 'Write the release notes'), c = session(beta, 'Plan the move');

test('the first build is the SDK listing itself', async () => {
  assert.equal((await same({ reads: 0, lists: 1 })).length, 3);
});

test('nothing changed: no file is read', async () => {
  await same({ reads: 0, lists: 0 });
});

test('a conversation that grew is the only one read again', async () => {
  fs.appendFileSync(a.f, ask(a.id, 'Now the CSV too') + reply(a.id, 'Added.'));
  touch(a.f);
  await same({ reads: 1, lists: 0 });
});

test('a rename kept beside the file (custom-title.json) is picked up though the file did not change', async () => {
  fs.mkdirSync(path.join(acme, b.id), { recursive: true });
  fs.writeFileSync(path.join(acme, b.id, 'custom-title.json'), JSON.stringify({ customTitle: 'Release notes v2' }));
  const got = await same({ reads: 1, lists: 0 });
  assert.equal(got.find((r) => r.sessionId === b.id).customTitle, 'Release notes v2');
});

test('a rename written into the file, a new session, a deleted one and a sidechain file', async () => {
  fs.appendFileSync(c.f, line(c.id, { type: 'custom-title', customTitle: 'The move' }));
  touch(c.f);
  const d = session(beta, 'Check the backups');
  fs.writeFileSync(path.join(beta, `${randomUUID()}.jsonl`), ask('x', 'side work', { isSidechain: true }));
  fs.rmSync(a.f);
  const got = await same({ reads: 3, lists: 0 });
  assert.deepEqual(got.map((r) => r.sessionId).sort(), [b.id, c.id, d.id].sort());
});

test('a session id in two project folders takes the full listing', async () => {
  const dup = session(acme, 'Older copy');
  await same({ reads: 1, lists: 0 });
  session(beta, 'Newer copy', dup.id);
  await same({ reads: 0, lists: 1 });
  await same({ reads: 0, lists: 1 }); // still there: every time
  fs.rmSync(path.join(beta, `${dup.id}.jsonl`));
  await same({ reads: 1, lists: 0 }); // gone: the one left is read again
});

test('a conversation that continued in another takes the full listing while it is there', async () => {
  const old = session(acme, 'Long job'), next = session(acme, 'Long job, continued');
  await same({ reads: 2, lists: 0 });
  fs.appendFileSync(old.f, line(old.id, { type: 'continued-in', continuedInSessionId: next.id }));
  touch(old.f);
  await same({ reads: 1, lists: 1 });
  await same({ reads: 0, lists: 1 });
  fs.rmSync(old.f);
  await same({ reads: 0, lists: 0 });
});

test(`more than ${REREAD_MAX} changed files take one full listing`, async () => {
  for (let i = 0; i <= REREAD_MAX; i++) session(beta, `Batch job ${i}`);
  await same({ reads: 0, lists: 1 });
  await same({ reads: 0, lists: 0 });
});
