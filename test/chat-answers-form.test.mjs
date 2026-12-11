// A message sent while a question form is open answers the form (#1503): the send box, Talk and talkSendTo all reach
// sendAsPerson, which closes the form with the message as its answer (chatAnswersForm) instead of queueing it behind
// the form. The cases are messages people typed while a form waited, found in earlier sessions' transcripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatFormAnswers } from '../questions.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const fnBody = (src, name) => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf('\n}', i)); };

const form = (...qs) => qs.map((question) => ({ question, header: 'Pick', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }));

test('a spoken go-ahead answers a one-question form, quoted, as an answer from the chat', () => {
  const a = chatFormAnswers(form('Q2: What should happen to the background-jobs mark?'), "  Okay, let's go ahead and drop it in. ");
  assert.deepEqual(Object.keys(a), ['Q2: What should happen to the background-jobs mark?']);
  const v = a['Q2: What should happen to the background-jobs mark?'];
  assert.ok(v.includes(`"Okay, let's go ahead and drop it in."`), 'the message, trimmed and quoted');
  assert.ok(v.startsWith('The user answered in the chat instead of the form, for the whole form'));
  assert.ok(!/declin|refus|deny/i.test(v), 'it reads as an answer, not a refusal');
});

test('a question about the form, typed while it waits, still closes it, and Claude is told to ask again', () => {
  const v = Object.values(chatFormAnswers(form('Q1: Build it now?'), "show me the options, is this a mock or what? I don't have any context here"))[0];
  assert.ok(v.includes('ask again in plain text about any it leaves open'));
});

test('several questions: the first carries the message once, the rest point to it', () => {
  const a = chatFormAnswers(form('Q5: How should the card offer this?', 'Q6: Keep the old one?', 'Q7: Show it on every desk?'), 'skip the card, keep the old one, every desk');
  const vals = Object.values(a);
  assert.equal(vals.length, 3);
  assert.equal(vals.filter((v) => v.includes('skip the card, keep the old one, every desk')).length, 1, 'quoted once');
  for (const v of vals.slice(1)) assert.equal(v, 'Answered by the same chat message (see the first question).');
});

test('with attachments the message follows, so the answer points to it; a note for Claude rides along', () => {
  const [v] = Object.values(chatFormAnswers(form('Q3: Which layout?'), 'like this one', { follows: true }));
  assert.ok(v.includes('in the message that follows (it has attachments)') && !v.includes('like this one'));
  const [n] = Object.values(chatFormAnswers(form('Q3: Which layout?'), 'Q3 B', { note: 'Side chat on Q3: asked about spacing.' }));
  assert.ok(n.endsWith('\n\nSide chat on Q3: asked about spacing.'));
  assert.deepEqual(chatFormAnswers([], 'hi'), {});
  assert.deepEqual(chatFormAnswers(undefined, 'hi'), {});
});

test("the person's messages answer the form; messages from sessions never do", () => {
  const src = read('server.mjs');
  assert.ok(fnBody(src, 'sendAsPerson').includes('if (!chatAnswersForm(target, b)) sendToSession(target, b);'), 'the send box and Talk');
  assert.ok(!fnBody(src, 'sendToSession').includes('chatAnswersForm'), 'reports, send_to_session and briefs go straight to sendToSession');
  assert.ok(!fnBody(src, 'deliverToSession').includes('chatAnswersForm'));
  const body = fnBody(src, 'chatAnswersForm');
  assert.ok(body.includes("a.ev.tool === 'AskUserQuestion'"), 'only question forms; an Allow/Deny prompt is left alone');
  assert.ok(body.includes("behavior: 'allow'") && !body.includes("behavior: 'deny'"), 'an answer, not a refusal');
  assert.ok(body.includes("ask.ev.state = 'chat'"), 'shown as answered in the chat');
  assert.equal(body.match(/addEvent\(s, \{ k: 'user'/g)?.length, 1, 'the chat shows the message once');
  assert.ok(body.indexOf('if (follows) return false;') < body.indexOf("addEvent(s, { k: 'user'"), 'with attachments sendToSession shows and sends it');
  assert.ok(body.includes('s.turnSaid = saidAfterForm(s.turnSaid);'), 'a "question" marked before the form goes, as with Submit (#1505)');
});

test('the page draws a form answered in the chat as answered', () => {
  const html = read('index.html');
  assert.ok(html.includes("chat: ' · answered in the chat'"));
  assert.ok(html.includes("${ok || ev.state === 'chat' ? '✓ ' : ''}"));
  assert.ok(html.includes("ev.tool === 'AskUserQuestion' && ['answered', 'chat'].includes(ev.state) && said === 'question'"), 'and clears the row\'s "question" (#1505)');
});
