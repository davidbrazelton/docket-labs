// Tests for which replies fold into the steps as narration (#706, #1410): a short note before a step folds, an answer
// stays a reply. Runs markNarration's parts of index.html on their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const part = page.slice(page.indexOf('const BOOKKEEPING = '), page.indexOf('function markNarration(c, from) {'));
assert.ok(part.includes('function narrationOf(kinds)'), 'the narration part of index.html has moved');
const { BOOKKEEPING, isAnswer, narrationOf } = new Function(part + '\nreturn { BOOKKEEPING, isAnswer, narrationOf };')();

// A reply's rendered text, as isAnswer reads it: its text, its top-level blocks and whether it holds a heading, list or table.
const reply = (text, { blocks = 1, shaped = false } = {}) => ({ textContent: text, children: { length: blocks }, querySelector: () => (shaped ? {} : null) });
// The line a reply makes for narrationOf, as narrKind gives it.
const said = (r) => (isAnswer(r) ? 'answer' : 'say');

const REVIEW = reply('The change is sound. '.repeat(30), { blocks: 6, shaped: true });
const CLOSING = reply('Stopped the background agent; the review above is the answer.');

test('a long, multi-paragraph or structured reply is an answer; a short note is not', () => {
  assert.equal(isAnswer(REVIEW), true);
  assert.equal(isAnswer(reply('x'.repeat(400))), true, '400 characters');
  assert.equal(isAnswer(reply('Three short paragraphs.', { blocks: 3 })), true);
  assert.equal(isAnswer(reply('## Findings', { shaped: true })), true, 'a heading, list or table');
  assert.equal(isAnswer(reply('Let me check the tests.')), false);
  assert.equal(isAnswer(reply('Found it.\n\nNow fixing.', { blocks: 2 })), false);
  assert.equal(isAnswer(null), false);
});

test('stopping background work is housekeeping, like the closing tools', () => {
  for (const n of ['TaskStop', 'KillShell', 'mcp__portal__mark_turn', 'mcp__portal__present_file']) assert.match(n, BOOKKEEPING, n);
  for (const n of ['Bash', 'Agent', 'mcp__other__TaskStop', 'TaskStopper']) assert.doesNotMatch(n, BOOKKEEPING, n);
});

// The turn in #1410: a note, a step, a full review, TaskStop for a background agent, a one-line closing reply, mark_turn.
// TaskStop and mark_turn are bookkeeping steps, so narrKind gives them ''.
test('a long answer, then a TaskStop step, then a short closing line: only the note before the work folds', () => {
  const kinds = [said(reply('Let me read the diff.')), 'step', said(REVIEW), '', said(CLOSING), '', 'done'];
  assert.deepEqual(kinds, ['say', 'step', 'answer', '', 'say', '', 'done']);
  assert.deepEqual(narrationOf(kinds), [0]);
});

test('an answer stays a reply even with a working step after it', () => {
  assert.deepEqual(narrationOf(['answer', 'step', 'say', 'done']), []);
  assert.deepEqual(narrationOf(['say', 'answer', 'step', 'say']), [0], 'the note before the answer still folds');
});

test('short narration folds as before (#706, #842, #986)', () => {
  assert.deepEqual(narrationOf(['say', 'step', 'say', 'step', 'say', 'done']), [0, 2]);
  assert.deepEqual(narrationOf(['say', '', 'say', 'done']), [], 'bookkeeping steps make no narration (#842)');
  assert.deepEqual(narrationOf(['say', 'ask', 'step', 'say']), [], 'the reply before a question form stays (#986)');
  assert.deepEqual(narrationOf(['say', 'done', 'step', 'say']), [], 'a Done line ends the turn');
  assert.deepEqual(narrationOf(['say', 'say']), [], 'a running turn waits for a step');
});
