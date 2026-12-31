// Switching a session's brand mid-session (#1669): brand-switch.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { switchTargets, switchWhen, switchedGear, switchEntry, switchLine, turnsOf, handoverBrief } from '../brand-switch.mjs';

test('the targets are the desk\'s other brands, none on a one-brand desk', () => {
  assert.deepEqual(switchTargets(['claude', 'codex', 'grok'], 'claude'), ['codex', 'grok']);
  assert.deepEqual(switchTargets(['claude', 'codex'], 'codex'), ['claude']);
  assert.deepEqual(switchTargets(['claude'], 'claude'), []);
  assert.deepEqual(switchTargets(['claude', 'codex'], undefined), ['codex']); // no engine on the record is Claude
});

test('a switch waits for the turn boundary', () => {
  assert.equal(switchWhen({ status: 'idle' }), 'now');
  assert.equal(switchWhen({ status: 'ended' }), 'now');
  for (const status of ['starting', 'running', 'requires_action']) assert.equal(switchWhen({ status }), 'wait');
  assert.equal(switchWhen({ status: 'idle', asks: 1 }), 'wait');
  assert.equal(switchWhen({ status: 'idle', runningJobs: 2 }), 'wait');
  assert.equal(switchWhen({ status: 'idle', heldTurn: true }), 'wait');
});

test('a Shift session lands on the matching gear of the new brand', () => {
  assert.equal(switchedGear({ from: 'claude', to: 'codex', gear: 'claude-opus-5-5', shift: true }), 'gpt-6.2-astra'); // top to top
  assert.equal(switchedGear({ from: 'claude', to: 'codex', gear: 'claude-haiku-5-5', shift: true }), 'gpt-6-luna');
  assert.equal(switchedGear({ from: 'codex', to: 'claude', gear: 'gpt-6.2-sol', shift: true }), 'claude-sonnet-5-5');
  assert.equal(switchedGear({ from: 'claude', to: 'grok', gear: 'claude-haiku-5-5', shift: true }), 'grok-4.7'); // one gear: it
  assert.equal(switchedGear({ from: 'claude', to: 'codex', gear: '', shift: true }), 'gpt-6.2-astra'); // no gear known: the top
  assert.equal(switchedGear({ from: 'claude', to: 'codex', gear: 'claude-opus-5-5', shift: false }), null);
});

test('a switch entry and its line', () => {
  const e = switchEntry({ from: 'claude', to: 'codex', at: Date.UTC(2026, 11, 14, 14, 2), fromModel: 'claude-opus-5-5', toModel: '' });
  assert.deepEqual(Object.keys(e).sort(), ['at', 'by', 'from', 'fromModel', 'to']);
  assert.equal(switchLine(e, { claude: 'Claude', codex: 'Codex' }, () => '14:02'), 'Claude → Codex at 14:02');
});

const ev = (k, text, extra = {}) => ({ k, text, ...extra });
const chat = (n) => Array.from({ length: n }, (_, i) => [
  ev('user', `Message ${i + 1}: please do step ${i + 1}`),
  { k: 'tool', name: 'Edit' }, { k: 'tool', name: 'Edit' }, { k: 'tool', name: 'mcp__portal__mark_turn' },
  ev('note', 'a Docket note'),
  ev('text', `Did step ${i + 1}.`),
  { k: 'result' },
]).flat();

test('the chat cuts into turns, notes left out', () => {
  const turns = turnsOf([ev('note', 'before anything'), ...chat(2)]);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].user, 'Message 1: please do step 1');
  assert.deepEqual(turns[0].texts, ['Did step 1.']);
  assert.deepEqual(turns[0].tools, { Edit: 2, mcp__portal__mark_turn: 1 });
});

test('the brief has the goal, older turns summarized, the last word for word, and the facts', () => {
  const turns = turnsOf([ev('user', 'Fix the login bug in auth.js and open a pull request'), ev('text', 'Looking.'), ...chat(5)]);
  const b = handoverBrief({ from: 'Claude', to: 'Codex', title: 'Login fix', cwd: 'C:/work/app', branch: 'fix-login', turns,
    files: ['C:/work/app/auth.js'], questions: [{ q: 4, text: 'Merge now or wait for review?' }], task: { id: 'T2', title: 'Fix login', plan: 'Q4 bugs', state: 'claimed' } });
  assert.match(b, /switched from Claude to Codex/);
  assert.match(b, /Goal \(the first message of the session\)\nFix the login bug in auth\.js/);
  assert.match(b, /Earlier turns, summarized \(3\)/);
  assert.match(b, /1\. Asked: Fix the login bug .* — Claude answered: Looking\./);
  assert.match(b, /tools: Edit ×2, mark_turn/);
  assert.match(b, /The last 3 turns, word for word/);
  assert.match(b, /### Claude replied\nDid step 5\./);
  assert.match(b, /Git branch: fix-login/);
  assert.match(b, /Plan task: T2 "Fix login" of plan "Q4 bugs" \(claimed\)\. It is still claimed for this session: do not claim it again\./);
  assert.match(b, /- C:\/work\/app\/auth\.js/);
  assert.match(b, /- Q4: Merge now or wait for review\?/);
  assert.ok(b.indexOf('Did step 3.') < b.indexOf('Did step 5.'), 'oldest verbatim turn first');
});

test('a long chat stays near the budget, and the newest turn is never the one cut', () => {
  const big = 'x'.repeat(30000);
  const turns = turnsOf([ev('user', 'Goal'), ev('text', big), ev('user', 'Next'), ev('text', big), ev('user', 'Last one'), ev('text', 'The final answer.')]);
  const b = handoverBrief({ from: 'Codex', to: 'Claude', turns, budget: 12000 });
  assert.ok(b.length < 16000, `brief is ${b.length} characters`);
  assert.match(b, /The final answer\./);
  assert.match(b, /### Codex replied/);
});

test('a session with no messages yet still gets a brief', () => {
  const b = handoverBrief({ from: 'Claude', to: 'Grok', turns: [] });
  assert.match(b, /\(no message yet\)/);
  assert.doesNotMatch(b, /word for word/);
});

test('the goal is the person\'s first message, not a report from another session', () => {
  const turns = turnsOf([ev('user', 'Report from child', { from: 'session' }), ev('user', 'Build the export')]);
  assert.match(handoverBrief({ from: 'Claude', to: 'Codex', turns }), /Goal \(the first message of the session\)\nBuild the export/);
});
