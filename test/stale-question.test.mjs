// Tests for a turn left marked "question" after its question form was answered (#1505): an answered form clears a
// "question" marked before it, and the last mark_turn of a turn decides, so one with no label sets the default.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { saidAfterForm, turnLabelOf } from '../reports.mjs';

const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const body = (start, end) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf(end, i)); };
const markTurn = body("tool('mark_turn',", "tool('report_progress',");
const answer = body('function answerPermission(', '\n}\n');

// What the mark_turn handler does to turnSaid: no label with an outcome or needs sets '', a label sets it.
const mark = (said, input) => { const l = turnLabelOf(input); return l ? l : (input.outcome || input.needs) ? '' : said; };

test('question, then the form answered, then mark_turn with no label: the turn is not "question" (#1505)', () => {
  let said = '';
  said = mark(said, { label: 'question' });
  assert.equal(said, 'question');
  said = saidAfterForm(said);
  assert.equal(said, '');
  said = mark(said, { outcome: 'Answered and carried on', needs: 'nothing' });
  assert.notEqual(said, 'question');
});

test('an answered form clears only "question" (#1505)', () => {
  assert.equal(saidAfterForm('question'), '');
  for (const l of ['', 'done', 'reply', 'merge']) assert.equal(saidAfterForm(l), l);
});

test('the last mark_turn decides: one with no label does not keep an older "question" (#1505)', () => {
  assert.equal(mark('question', { needs: 'nothing' }), '');
  assert.equal(mark('question', { outcome: 'Did it' }), '');
  assert.equal(mark('question', { label: 'done' }), 'done');
  assert.match(markTurn, /if \(!label && \(input\.outcome \|\| input\.needs\)\) \{ parent\.turnSaid = '';/);
  assert.doesNotMatch(markTurn, /Your row keeps the label Docket sees/);
  assert.doesNotMatch(markTurn, /at most once per turn/);
  assert.match(markTurn, /the last call decides, and one with no label sets "reply"/);
});

test('answering a question form runs saidAfterForm on the session (#1505)', () => {
  assert.match(answer, /if \(isForm && allow\) s\.turnSaid = saidAfterForm\(s\.turnSaid\);/);
});

test("the page's turnSaid for the open chat follows the same rule (#1505)", () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), i = page.indexOf('function turnSaid(evs)');
  const turnSaid = new Function(page.slice(i, page.indexOf('\nfunction ', i + 1)) + '\nreturn turnSaid;')();
  const mt = (input) => ({ k: 'tool', name: 'mcp__portal__mark_turn', input });
  const form = (state) => ({ k: 'permission', tool: 'AskUserQuestion', state });
  assert.equal(turnSaid([{ k: 'user' }, mt({ label: 'question' }), form('answered'), mt({ outcome: 'Carried on', needs: 'nothing' })]), '');
  assert.equal(turnSaid([{ k: 'user' }, mt({ label: 'question' }), form('answered')]), '');
  assert.equal(turnSaid([{ k: 'user' }, mt({ label: 'question' }), form('pending')]), 'question', 'a form still open keeps it');
  assert.equal(turnSaid([{ k: 'user' }, mt({ label: 'question' }), mt({ needs: 'nothing' })]), '', 'the last call decides');
  assert.equal(turnSaid([{ k: 'user' }, mt({ label: 'done' }), form('answered')]), 'done');
});
