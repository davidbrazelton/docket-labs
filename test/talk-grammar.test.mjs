// Tests for talk mode's words (#1105): commands, spoken names, read-back text and priming. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, parse, route, clauses, READ_LEVELS, OLD_LEVELS, NEEDS_YOU, readLevelOf, levelAtLeast, missed, elsewhere, whyOf, turnWhy, holdBack, lineKey, SAY_AGAIN_MS, needsNothing, newsOf, askLine, outcomeLine, cleanTail, OUTCOMES_SAID, whoLine, spokenLines, recheck, actedOn, actName, signinAct, LINE_QUIET_MS, nameScore, bestMatch, speakable, sentences, sayNumbers, labelNumber, sayPaths, saySymbols, sayTitle, sayAs, sayAsText, parseSayAs, sayAloud, sayUnits, SAY_AS, builtInSayAs, pause, pauseMs, plainText, DESK_PAUSE_MS, DETAIL_PAUSE_MS, readback, primeText, isNoise, COMMAND_WORDS, spokenNumber, mergeTarget, mergeFirst,parseNew, leadDesk, sessionTarget, shownLine, agoText, nextPart, PART_CHARS, readyLine, notDoneYet, laterLine } from '../talk-grammar.mjs';
import { migrate, mayVoice, fixesOn, deskNameOn, sayAsList, bandLine } from '../talk.mjs';

test('normalize: punctuation, number words and Q numbers', () => {
  assert.equal(normalize('Go to the ACME desk.'), 'go to the acme desk');
  assert.equal(normalize('Q7, yes.'), 'q7 yes');
  assert.equal(normalize('Q 12 the second one'), 'q12 the second one');
  assert.equal(normalize('queue seven yes'), 'q7 yes');
  assert.equal(normalize('cue twenty three no'), 'q23 no');
  assert.equal(normalize("What's waiting?"), 'whats waiting');
});

test('navigation commands', () => {
  assert.deepEqual(parse('Go to the Acme desk.'), { kind: 'desk', name: 'acme' });
  assert.deepEqual(parse('Northwind desk'), { kind: 'desk', name: 'northwind' });
  assert.deepEqual(parse('Open the session about relay fix.'), { kind: 'open', name: 'relay fix' });
  assert.deepEqual(parse('Open relay fix'), { kind: 'open', name: 'relay fix' });
  assert.deepEqual(parse('show me the invoice one'), { kind: 'open', name: 'invoice' });
  assert.deepEqual(parse('Next waiting.'), { kind: 'next' });
  assert.deepEqual(parse("What's waiting?"), { kind: 'next' });
  assert.deepEqual(parse('Scroll down.'), { kind: 'scroll', dir: 'down' });
  assert.deepEqual(parse('scroll up'), { kind: 'scroll', dir: 'up' });
  assert.deepEqual(parse('Top.'), { kind: 'scroll', dir: 'top' });
  assert.deepEqual(parse('go to the bottom'), { kind: 'scroll', dir: 'bottom' });
  assert.equal(parse('up').kind, 'none', 'a lone "up" is not a scroll');
});

test('reading commands', () => {
  assert.equal(parse('Read it.').kind, 'read');
  assert.equal(parse('read again').kind, 'read');
  assert.equal(parse("Say that again").kind, "repeat", "not a dictation of \"that again\""); // the last announcement (#1374)
  assert.equal(parse('More.').kind, 'more');
  for (const t of ['Repeat.', 'repeat that', 'What was that?', 'Come again?', 'say it again', 'repeat the last announcement']) assert.equal(parse(t).kind, 'repeat', t); // #1374
  for (const t of ['repeat', 'what was that']) assert.equal(route(t, parse(t)).via, 'local', t);
  assert.equal(parse('read it again').kind, 'read', "the open session's reply, not the announcement");
  assert.match(COMMAND_WORDS, /\brepeat\b/);
  assert.equal(parse('Stop.').kind, 'stop');
  assert.equal(parse('skip').kind, 'stop');
});

test('dictation keeps what was said, with its own capitals', () => {
  assert.deepEqual(parse('Tell it use the second option.'), { kind: 'dictate', text: 'Use the second option.' });
  assert.deepEqual(parse('tell it to merge after the tests pass'), { kind: 'dictate', text: 'To merge after the tests pass' });
  assert.deepEqual(parse('Reply, looks good to me.'), { kind: 'dictate', text: 'Looks good to me.' });
  assert.deepEqual(parse('Tell the session that the API key is in the vault'), { kind: 'dictate', text: 'The API key is in the vault' });
  assert.equal(parse('tell it').kind, 'none', 'nothing to say');
});

test('answers by question number', () => {
  assert.deepEqual(parse('Q7, yes.'), { kind: 'answer', n: 7, text: 'yes.' });
  assert.deepEqual(parse('Q9 the second one'), { kind: 'answer', n: 9, text: 'the second one' });
  assert.deepEqual(parse('queue seven keep the CSV export'), { kind: 'answer', n: 7, text: 'keep the CSV export' });
  assert.equal(parse('Q7').kind, 'none', 'a number with no answer');
});

test('acting commands are risky; send and cancel are not', () => {
  assert.deepEqual(parse('Merge.'), { kind: 'merge', risky: true });
  assert.deepEqual(parse('Merge it'), { kind: 'merge', risky: true });
  assert.deepEqual(parse('Archive this one.'), { kind: 'archive', risky: true });
  assert.deepEqual(parse('Stop the session.'), { kind: 'interrupt', risky: true });
  assert.deepEqual(parse('Send.'), { kind: 'send' });
  assert.deepEqual(parse('sent'), { kind: 'send' }, 'a common mishearing');
  assert.deepEqual(parse('Never mind'), { kind: 'cancel' });
});

test('new session in a desk called a title', () => {
  assert.deepEqual(parse('New session in Acme called invoice cleanup.'), { kind: 'new', desk: 'acme', title: 'invoice cleanup', risky: true });
  assert.deepEqual(parse('New session called Invoice cleanup in Acme'), { kind: 'new', desk: 'acme', title: 'Invoice cleanup', risky: true });
  assert.deepEqual(parse('new session'), { kind: 'new', desk: '', title: '', risky: true });
  assert.deepEqual(parse('Start a new session on the Northwind desk'), { kind: 'new', desk: 'northwind', title: '', risky: true });
});

test('yes and cancel answer what waits first', () => {
  assert.deepEqual(parse('Yes.', { pending: true }), { kind: 'yes' });
  assert.deepEqual(parse('Send', { pending: true }), { kind: 'yes' });
  assert.deepEqual(parse('Go ahead', { pending: true }), { kind: 'yes' });
  assert.deepEqual(parse('No.', { pending: true }), { kind: 'cancel' });
  assert.deepEqual(parse('Yes.'), { kind: 'none', heard: 'Yes.' }, 'nothing waits: not a command');
});

test('anything else is not a command, with what was heard', () => {
  assert.deepEqual(parse('I wonder what the weather is'), { kind: 'none', heard: 'I wonder what the weather is' });
  assert.equal(parse('').kind, 'none');
});

test('spoken names match titles fuzzily', () => {
  const items = [
    { id: 'a', label: 'Relay fix for the proxy' },
    { id: 'b', label: 'Invoice cleanup' },
    { id: 'c', label: '#1082 Research: talk mode by voice' },
    { id: 'd', label: 'Release notes' },
  ];
  assert.equal(bestMatch('relay fix', items).id, 'a');
  assert.equal(bestMatch('the relay one', items).id, 'a');
  assert.equal(bestMatch('invoice clean up', items).id, 'b');
  assert.equal(bestMatch('talk mode', items).id, 'c');
  assert.equal(bestMatch('research', items).id, 'c');
  assert.equal(bestMatch('release notes', items).id, 'd');
  assert.equal(bestMatch('quarterly taxes', items), null);
  assert.ok(nameScore('acme', 'Acme') > 0.95);
  assert.ok(nameScore('acne', 'Acme') >= 0.62, 'one letter misheard still fits');
});

test('speakable: first paragraph and Q lines first, code, tables, links and paths shortened', () => {
  const md = [
    'I fixed the **relay** in `server.mjs`. See [the PR](https://github.com/x/y/pull/1).',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '| 3 | 4 |',
    '',
    'The file is at C:\\Work\\acme\\src\\talk.mjs and also https://example.com/page.',
    '',
    '**Q7: Keep the CSV export?**',
    'Q8: Merge now?',
  ].join('\n');
  const { head, rest } = speakable(md);
  assert.deepEqual(head, ['I fixed the relay in server.mjs. See the PR.', 'Q7: Keep the CSV export?', 'Q8: Merge now?']);
  assert.deepEqual(rest, ['Code block skipped.', 'A table with 2 rows.', 'The file is at C:\\Work\\acme\\src\\talk.mjs and also a link']); // the path as written (#1729): sayAloud says talk.mjs
});

test('speakable: lists and headings read as their own lines', () => {
  const { head, rest } = speakable('## Done\n\n- one thing\n- *another* thing\n');
  assert.deepEqual(head, ['Done']);
  assert.deepEqual(rest, ['one thing', 'another thing']);
});

test('primeText: command words, then desks and titles, cut short', () => {
  const p = primeText(['Acme', 'Northwind'], ['Relay fix', 'Invoice cleanup', 'Relay fix']);
  assert.equal(p, `${COMMAND_WORDS} Desks: Acme, Northwind. Sessions: Relay fix, Invoice cleanup.`);
  const long = primeText(['Acme'], Array.from({ length: 100 }, (_, i) => `Session number ${i}`));
  assert.ok(long.length <= 400, long.length);
  assert.match(long, /Session number 0/);
});

test('isNoise: what Whisper says for silence', () => {
  for (const t of ['', '[BLANK_AUDIO]', ' (silence) ', 'Thank you.', 'you']) assert.ok(isNoise(t), t);
  assert.ok(!isNoise('Send.'));
});

// ---------- where a sentence goes (#1148) ----------
const via = (text, { pending = false, known } = {}) => route(text, parse(text, { pending }), { known });
const local = (text, ctx) => assert.deepEqual(via(text, ctx), { via: 'local' }, text);
const msg = (text, out = text, ctx) => assert.deepEqual(via(text, ctx), { via: 'message', text: out }, text);

test('a whole sentence that is one screen command stays here', () => {
  for (const t of ['Stop.', 'Read it again.', 'More.', 'Next waiting.', "What's waiting?", 'Scroll down.', 'Go to the bottom.',
    'Send.', 'Cancel.', 'Q7 yes.', 'Queue twelve the second one', 'Merge.', 'Archive this one.', 'Interrupt.']) local(t);
  local('Yes.', { pending: true });
  local('Go to the Docket desk.');
  local('Open relay fix.');
  local('show me the invoice one');
  local('New session.');
  local('New session in the Acme desk called invoice fix');
  local('Start a new session in the Docket group and file an issue that the talk strip takes too much room.'); // #1371: its first message
});

test('everything else goes to the session as a message, as said', () => {
  msg('Open the logs and check the 9:40 restart.', 'Open the logs and check the 9:40 restart.'); // only starts with a command word
  msg('Go to the Docket desk and open relay fix.');
  msg('Open relay fix. Then read it.');
  msg('Write a test for the parser.'); // keeps its "write"
  msg('Use the second option.');
  msg('Move the file to my desk.');
  msg('Yes.'); // nothing waits on a yes, so it is an answer for the session
  msg('Tell it to use the second option.', 'To use the second option.');
  msg('tell the session that the build passed', 'The build passed');
});

test('a long name stays a command only when it fits a session or desk well', () => {
  const t = 'Open the plans and phases rework for the coordinator';
  msg(t);
  local(t, { known: (c) => c.kind === 'open' && c.name.startsWith('plans and phases') });
  msg('Open relay fix. Then read it.', 'Open relay fix. Then read it.', { known: () => true }); // two sentences are never one command
});

test('clauses: sentences and "and then"', () => {
  assert.deepEqual(clauses('Go to the Acme desk. Open relay fix'), ['Go to the Acme desk', 'Open relay fix']);
  assert.deepEqual(clauses('go to acme and then open relay fix'), ['go to acme', 'open relay fix']);
  assert.deepEqual(clauses('open the logs and check the restart'), ['open the logs and check the restart']);
});

// ---------- Read aloud's levels (#1148, named for what you hear since #1337) ----------
test('the levels, in order, Off by default, each named for what it speaks with a note', () => {
  assert.deepEqual(READ_LEVELS.map(([k]) => k), ['off', 'needs', 'done', 'replies']);
  assert.deepEqual(READ_LEVELS.map(([, n]) => n), ['Off', 'When something needs me', 'Also when things finish', 'Read replies too']);
  assert.ok(READ_LEVELS.every(([, , note]) => typeof note === 'string' && note.length > 10), 'every level has its note');
  assert.equal(readLevelOf(undefined), 'off');
  assert.equal(readLevelOf('loud'), 'off');
  assert.equal(readLevelOf('chimes'), 'off'); // its old name (#1177)
  assert.equal(levelAtLeast('replies', 'done'), true);
  assert.equal(levelAtLeast('needs', 'done'), false);
  assert.equal(levelAtLeast('done', 'needs'), true);
  assert.equal(levelAtLeast('off', 'needs'), false);
});

test('the levels stored before #1337 read as the closest new one', () => {
  assert.deepEqual(OLD_LEVELS, { chimes: 'off', who: 'done', open: 'replies', family: 'replies' });
  assert.equal(readLevelOf('who'), 'done', 'Who and why said "is done" too');
  assert.equal(readLevelOf('open'), 'replies');
  assert.equal(readLevelOf('family'), 'replies', 'reports are on from Also when things finish');
  assert.deepEqual(NEEDS_YOU, ['signin', 'question', 'merge', 'waiting']);
});

test('everyone starts on Off, those who had Read aloud on too, and a saved Chimes is Off', () => {
  const run = (saved) => { const m = new Map(Object.entries({ lineFixesOn: true, ...saved })); migrate((k, d) => (m.has(k) ? m.get(k) : d), (k, v) => m.set(k, v)); m.delete('lineFixesOn'); return Object.fromEntries(m); };
  assert.deepEqual(run({ listen: true, read: true }), { listen: true, read: true, readLevel: 'off' });
  assert.deepEqual(run({ on: true }), { on: true, listen: true, readLevel: 'off' }); // before #1145
  assert.deepEqual(run({ listen: true, readLevel: 'chimes' }), { listen: true, readLevel: 'off' }); // before #1177
  assert.deepEqual(run({ listen: false, readLevel: 'done' }), { listen: false, readLevel: 'done' }); // picked since: kept
  // #1337: the old names move to the new ones
  assert.deepEqual(run({ listen: true, readLevel: 'who' }), { listen: true, readLevel: 'done' });
  assert.deepEqual(run({ listen: true, readLevel: 'open' }), { listen: true, readLevel: 'replies' });
  assert.deepEqual(run({ listen: true, readLevel: 'family' }), { listen: true, readLevel: 'replies' });
  assert.deepEqual(run({ listen: true, readLevel: 'off' }), { listen: true, readLevel: 'off' });
  assert.deepEqual(run({ listen: true, readLevel: 'needs' }), { listen: true, readLevel: 'needs' });
});

test('the line fixes are on by default, a false stored before #1258 counts as unset once, and one set since is kept', () => {
  const store = (saved) => { const m = new Map(Object.entries(saved)); return { m, get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v) }; };
  assert.equal(fixesOn(store({}).get), true, 'nothing stored: on');
  for (const saved of [{}, { lineFixes: false }, { lineFixes: true }]) {
    const s = store(saved); migrate(s.get, s.set);
    assert.equal(fixesOn(s.get), true, `${JSON.stringify(saved)}: on after the migration`);
    assert.equal(s.get('lineFixesOn'), true, 'the migration is marked done');
  }
  const s = store({ lineFixes: false }); migrate(s.get, s.set);
  s.set('lineFixes', false); // talk.setLineFixes(false), to troubleshoot
  migrate(s.get, s.set);
  assert.equal(fixesOn(s.get), false, 'switched off since: stays off, the migration runs once');
});

test("at Off nothing is voiced, talk mode's answers to the microphone included (#1177)", () => {
  const at = (level, more = {}) => mayVoice({ level, prompt: true, micAgo: 1000, locked: true, screenLocked: false, canSpeak: true, ...more });
  assert.equal(at('off'), false);
  assert.equal(at('off', { prompt: false }), false);
  assert.equal(at('needs'), true);
  assert.equal(at('done', { prompt: false }), true);
  assert.equal(at('needs', { micAgo: 11000 }), false); // a prompt only answers the microphone
  assert.equal(at('replies', { screenLocked: true }), false); // #1173
  assert.equal(at('replies', { locked: false }), false);
});

// #1337: any session can speak, not only the open one and the sessions under it.
test('any session gets a line: one from another group or desk merges with the rest', () => {
  const other = { id: 'x', title: 'Billing report', why: 'question', desk: 'acme' }, mine = { id: 'k', title: 'Kid k', why: 'done', desk: 'docket' };
  assert.deepEqual(spokenLines([other], { level: 'needs', now: 1e6 }).parts, ['Billing report has a question.']);
  assert.deepEqual(spokenLines([other, mine], { level: 'done', now: 1e6 }).parts, ['Billing report has a question, and Kid k is done.']);
  assert.deepEqual(spokenLines([mine, { ...other, why: 'done' }], { level: 'done', now: 1e6 }).parts, ['Two sessions are done.'], 'a burst is one line');
});

// #1374: with 2+ desks a line starts with its desk's name, and lines from several desks are grouped by desk. The name is
// a piece of its own, then a pause (#1466): Kokoro hardly pauses at a comma. No period, 150 ms (#1657).
const P = pause(DESK_PAUSE_MS), D = pause(DETAIL_PAUSE_MS);
test('the desk name first with two or more desks, grouped by desk', () => {
  assert.equal(DESK_PAUSE_MS, 150);
  const desks = { acme: 'Acme', docket: 'Docket' }, q = { id: 'x', title: 'Billing report', why: 'question', desk: 'acme' };
  const m = { id: 'm', title: 'Quote form fix', why: 'merge', pr: 12, desk: 'acme' }, d1 = { id: 'a', title: 'A', why: 'done', desk: 'docket' }, d2 = { id: 'b', title: 'B', why: 'done', desk: 'docket' };
  assert.deepEqual(spokenLines([m], { level: 'needs', now: 1e6, desks }).parts, ['Acme desk', P, 'Quote form fix wants to merge #12.']);
  assert.deepEqual(spokenLines([m], { level: 'needs', now: 1e6, desks: { acme: 'Acme' } }).parts, ['Quote form fix wants to merge #12.'], 'one desk: no name');
  assert.deepEqual(spokenLines([m], { level: 'needs', now: 1e6 }).parts, ['Quote form fix wants to merge #12.'], 'no desks given: no name');
  assert.deepEqual(spokenLines([q, m], { level: 'needs', now: 1e6, desks }).parts, ['Acme desk', P, 'Billing report has a question, and Quote form fix wants to merge #12.'], 'one desk among two: one name');
  assert.deepEqual(spokenLines([d1, q, d2], { level: 'done', now: 1e6, desks }).parts, ['Acme desk', P, 'Billing report has a question.', 'Docket desk', P, 'Two sessions are done.'], 'grouped, the most urgent desk first');
  assert.deepEqual(spokenLines([{ ...q, desk: 'gone' }, d1], { level: 'done', now: 1e6, desks }).parts, ['Billing report has a question.', 'Docket desk', P, 'A is done.'], 'a desk not known: its line has no name');
  assert.deepEqual(spokenLines([m], { level: 'needs', now: 1e6, desks: { acme: 'Front Desk', docket: 'Docket' } }).parts, ['Front desk', P, 'Quote form fix wants to merge #12.'], 'a name ending in desk: not said twice');
  const open = { id: 'o', title: 'Relay fix', why: 'done', desk: 'docket', head: ['Fixed it.'], rest: [] };
  const r = spokenLines([open, q], { level: 'replies', now: 1e6, fixes: true, desks });
  assert.deepEqual(r.parts, ['Relay fix.', 'Fixed it.', 'Acme desk', P, 'Billing report has a question.'], "the open session's reply has no name");
  assert.equal(r.status, true);
  assert.equal(spokenLines([open], { level: 'replies', now: 1e6, fixes: true, desks }).status, false, 'the reply alone: no PA chime');
  assert.equal(spokenLines([m], { level: 'needs', now: 1e6 }).status, true, 'a status line: the PA chime');
});

test('When something needs me: questions, merges, sign-ins and waits, no "done" lines or reports', () => {
  const lines = [kid('a'), kid('b', 'question'), kid('c', 'merge', { pr: 7 }), kid('d', 'waiting'), kid('e', 'signin', { site: 'example.com' })];
  assert.deepEqual(spokenLines(lines, { level: 'needs', now: 1e6 }).parts,
    ['Kid e needs you to sign in to example.com, and Kid b has a question, and Kid c wants to merge #7, and Kid d is waiting on you.']);
  const r = spokenLines([kid('a')], { level: 'needs', now: 1e6 });
  assert.deepEqual(r.parts, [], 'a session finishing says nothing');
  assert.equal(r.doneAt, 0, 'and starts no quiet minute');
  assert.deepEqual(spokenLines([kid('r', 'done', { report: 'Filed it.' })], { level: 'needs', now: 1e6 }).parts, [], 'a report: nothing');
  assert.deepEqual(spokenLines([kid('r', 'waiting', { report: 'Need a key.' })], { level: 'needs', now: 1e6 }).parts, ['Kid r is waiting on you.'], 'a waiting report: its line');
});

test("the open session's question, merge or wait is said while you look at it; its done line is not (#1337)", () => {
  const viewed = (why, more = {}) => ({ id: 'open', title: 'Relay fix', why, head: [], rest: [], ...more });
  assert.deepEqual(spokenLines([viewed('question')], { level: 'needs', now: 1e6, fixes: true }).parts, ['Relay fix has a question.']);
  assert.deepEqual(spokenLines([viewed('merge', { pr: 12 })], { level: 'done', now: 1e6, fixes: true }).parts, ['Relay fix wants to merge #12.']);
  assert.deepEqual(spokenLines([viewed('waiting'), kid('b', 'question')], { level: 'needs', now: 1e6, fixes: true }).parts, ['Kid b has a question, and Relay fix is waiting on you.']);
  assert.deepEqual(spokenLines([viewed('done')], { level: 'done', now: 1e6, fixes: true }).parts, [], 'done: silent, as it gets no chime');
  // Read replies too: the reply starts with the line when it needs you, with the title alone when it is done
  assert.deepEqual(spokenLines([{ ...open, why: 'question' }], { level: 'replies', now: 1e6, fixes: true }).parts.slice(0, 2), ['Relay fix has a question.', 'Fixed the relay. All tests pass.']);
  assert.deepEqual(spokenLines([open], { level: 'replies', now: 1e6, fixes: true }).parts[0], 'Relay fix.');
});

test('Recent announcements list the newest lines first, said or skipped, and why in plain words', () => {
  const row = (title, more) => ({ at: '2026-12-07T15:04:00.000Z', event: 'settled', session: 's-' + title, title, why: 'question', text: '', started: null, acts: [], ...more });
  const rows = [
    row('Old one', { started: 900, text: 'Old one has a question.' }),
    row('Turn', { event: 'turnEnded', why: '', dropped: { after: 0, why: 'not waiting' } }),
    row('Muted one', { dropped: { after: 0, why: 'muted' } }),
    row('Acted one', { why: 'merge', dropped: { after: 2000, why: 'you acted' }, acts: [{ act: 'merged', after: 1500 }] }),
    row('Rechecked', { dropped: { after: 4000, why: 'rechecked' }, did: ['drop: working again'] }),
    row('Finished', { why: 'done', dropped: { after: 0, why: 'level' } }),
    row('Viewed', { event: 'turnEnded', why: 'done', dropped: { after: 0, why: 'viewed' } }),
  ];
  const list = missed(rows);
  assert.deepEqual(list.map((x) => x.title), ['Viewed', 'Finished', 'Rechecked', 'Acted one', 'Muted one', 'Old one'], 'newest first; a turn that needed nothing made no line');
  assert.deepEqual(list.map((x) => x.said), [false, false, false, false, false, true]);
  assert.deepEqual(list.map((x) => x.why), ['you were already on it', 'Read aloud was set to When something needs me', 'working again', 'you merged', 'the session or its desk is muted', '']);
  assert.equal(list[5].text, 'Old one has a question.', 'what was said');
  assert.equal(list[1].text, 'Finished is done', 'a skipped line: what it would have said');
  assert.equal(list[0].session, 's-Viewed', 'its session, for Open in the talk drawer (#1576)');
  assert.equal(missed([{ at: 1, title: 'Gone' }])[0].session, null);
  assert.equal(missed(rows, 5).length, 5, 'the drawer shows the last 5');
  assert.deepEqual(missed(undefined), []);
});

test('who and why: one line, no reply text', () => {
  assert.equal(whyOf('question'), 'question'); assert.equal(whyOf('card'), 'waiting'); assert.equal(whyOf('problem'), 'waiting');
  assert.equal(whyOf('merge'), 'merge'); assert.equal(whyOf('reply'), 'done'); assert.equal(whyOf('done'), 'done');
  assert.equal(whoLine({ title: 'Relay fix', why: 'done' }), 'Relay fix is done');
  assert.equal(whoLine({ title: 'Relay fix', why: 'question' }), 'Relay fix has a question');
  assert.equal(whoLine({ title: 'Relay fix', why: 'waiting' }), 'Relay fix is waiting on you');
  assert.equal(whoLine({ title: 'Relay fix', why: 'merge', pr: 12 }), 'Relay fix wants to merge #12');
});

test('a sign-in says the site, comes first, and stays while its session keeps working (#1253)', () => {
  assert.equal(whyOf('signin'), 'signin');
  assert.equal(whoLine({ title: 'Relay fix', why: 'signin', site: 'example.com' }), 'Relay fix needs you to sign in to example.com');
  const s = { id: 's', title: 'Relay fix', why: 'signin', site: 'example.com' }, d = { id: 'd', title: 'Docs', why: 'done' };
  assert.deepEqual(spokenLines([d, s], { level: 'done', now: 1e6 }).parts, ['Relay fix needs you to sign in to example.com, and Docs is done.']);
  const now = { needs: true, working: false, why: 'signin', site: 'example.com' }; // the page's needOf: not working while a sign-in waits
  assert.deepEqual(recheck([s], () => now).items, [s]);
  assert.deepEqual(recheck([s], () => ({ ...now, site: 'example.com and example.org' })).redone.map((x) => x.why), ['Relay fix needs you to sign in to example.com and example.org']);
  assert.deepEqual(recheck([s], () => ({ needs: false, working: true, why: 'done' })).dropped.map((x) => x.why), ['signed in'], 'signed in: the line goes');
});

// #1260: the turn-end line said "needs you to sign in" after the user had already signed in.
test("a sign-in line goes once signed in, and other lines say how the turn stands, not the sign-in", () => {
  const s = { id: 's', title: 'Relay fix', why: 'signin', site: 'example.com' };
  assert.deepEqual(recheck([s], () => ({ needs: true, working: false, why: 'done', turnWhy: 'done' })).dropped.map((x) => x.why), ['signed in'], 'the need cleared while it was idle');
  // the page's needOf for a session whose turn ended while its sign-in is still open
  const open = { needs: true, needsTurn: true, working: false, why: 'signin', site: 'example.com', turnWhy: 'done' };
  const d = { id: 's', title: 'Relay fix', why: 'done' };
  assert.deepEqual(recheck([d], () => open).items, [d], 'a done line stays done, not turned into a sign-in');
  assert.deepEqual(recheck([d], () => ({ ...open, turnWhy: 'question' })).redone.map((x) => x.why), ['Relay fix has a question']);
  assert.deepEqual(recheck([d], () => ({ ...open, needsTurn: false })).dropped.map((x) => x.why), ['no longer needs you'], 'only the sign-in waits');
  assert.deepEqual(recheck([d], () => ({ needs: true, working: false, why: 'done' })).items, [d], 'a page without turnWhy reads as before');
  assert.equal(turnWhy({ label: 'reply', said: 'reply', needs: false }), 'done', 'the turn line takes turnLabel, so a sign-in never reaches it');
});

// #1181: the open session's turn gets a line only when it needs you, and wants to merge only when the turn asked to.
test('a turn ending gets a line only when it needs you or declared something left for you', () => {
  assert.equal(turnWhy({ label: 'reply', said: 'reply' }), 'done');
  assert.equal(turnWhy({ label: 'question', said: 'question' }), 'question');
  assert.equal(turnWhy({ label: 'merge', said: 'merge' }), 'merge');
  assert.equal(turnWhy({ label: 'reply', needs: true }), 'done');
  assert.equal(turnWhy({ label: 'reply' }), '', 'declared nothing and does not need you');
  assert.equal(turnWhy({ label: 'done', said: 'done', needs: true }), '', 'marked done');
  assert.equal(turnWhy({ label: 'reply', said: 'reply', quiet: true }), '', 'quiet');
  // the page gives 'merge' only for a merge ask, so a reply in a session with an open pull request says reply
  assert.equal(turnWhy({ label: 'reply', said: 'reply', needs: true }), 'done');
  const read = spokenLines([{ id: 'o', title: 'Relay fix', ...speakable('Fixed it.') }], { level: 'replies', now: 1e6 });
  assert.deepEqual(read.parts, ['Relay fix.', 'Fixed it.'], 'no line, the reply still read at Read replies too');
});

const reply = speakable('Fixed the relay. All tests pass.\n\nQ3: Merge it?\n\nDetails: the proxy kept the old port.');
const open = { id: 'open', title: 'Relay fix', why: 'done', ...reply };
const kid = (id, why = 'done', more = {}) => ({ id, title: `Kid ${id}`, why, ...more });

test('each level says what it should', () => {
  const items = [open, kid('a', 'done', { report: 'Filed issue 12. It has the steps.' })];
  assert.deepEqual(spokenLines(items, { level: 'off', now: 1e6 }).parts, []);
  assert.deepEqual(spokenLines(items, { level: 'needs', now: 1e6 }).parts, [], 'nothing needs you');
  assert.deepEqual(spokenLines(items, { level: 'done', now: 1e6 }).parts, ['Relay fix is done.', 'Kid a', D, 'Filed issue 12.']); // as written: the voice says issue 12 as people say it (#1157, #1729)
  assert.deepEqual(spokenLines(items, { level: 'done', now: 1e6, fixes: true }).parts, ['Kid a', D, 'Filed issue 12.'], 'with the line fixes, the session being viewed gets no done line (#1177)');
  const o = spokenLines(items, { level: 'replies', now: 1e6 });
  assert.deepEqual(o.parts, ['Relay fix is done.', 'Fixed the relay. All tests pass.', 'Q3: Merge it?', 'Kid a', D, 'Filed issue 12.', 'Say more for the rest.']);
  assert.deepEqual(o.rest, ['Details: the proxy kept the old port.']);
});

test('lines close together merge, as the chimes do, and a family that just finished stays quiet', () => {
  const now = 1e6;
  assert.deepEqual(spokenLines([kid('a'), kid('b'), kid('c')], { level: 'done', now }).parts, ['Three sessions are done.']);
  assert.deepEqual(spokenLines([kid('a'), kid('b', 'question'), kid('a', 'done')], { level: 'done', now }).parts, ['Kid b has a question, and Kid a is done.']);
  assert.deepEqual(spokenLines([kid('a'), kid('a')], { level: 'done', now }).parts, ['Kid a is done.'], 'the same session once');
  const first = spokenLines([kid('a')], { level: 'done', now });
  assert.equal(first.doneAt, now);
  assert.deepEqual(spokenLines([kid('b')], { level: 'done', now: now + 30000, doneAt: first.doneAt }).parts, [], 'quiet for a minute after a done line');
  assert.deepEqual(spokenLines([kid('b', 'question')], { level: 'done', now: now + 30000, doneAt: first.doneAt }).parts, ['Kid b has a question.'], 'a question skips the wait');
  assert.deepEqual(spokenLines([kid('b')], { level: 'done', now: now + LINE_QUIET_MS, doneAt: first.doneAt }).parts, ['Kid b is done.']);
  assert.deepEqual(spokenLines([open], { level: 'replies', now: now + 1000, doneAt: now }).parts.slice(0, 2), ['Relay fix is done.', 'Fixed the relay. All tests pass.'], "the open session's reply is always read");
  assert.deepEqual(spokenLines([{ ...open, why: 'merge', pr: 12 }], { level: 'replies', now, fixes: true }).parts[0], 'Relay fix wants to merge #12.', 'a merge ask is said though the session is being viewed (#1337)');
});

test('a pause (#1466): its own piece through sentences(), never joined to the short desk name before it', () => {
  assert.equal(pauseMs(P), 150);
  for (const x of ['', 'Acme desk.', '300', null, undefined, 42]) assert.equal(pauseMs(x), 0, String(x));
  // "Acme desk." is under 25 letters, so without the pause it would ride with the title
  assert.deepEqual(sentences(['Acme desk', P, 'Quote form fix wants to merge #12.']), ['Acme desk', P, 'Quote form fix wants to merge #12.']);
  assert.deepEqual(sentences(['Acme desk.', 'Quote form fix wants to merge #12.']), ['Acme desk. Quote form fix wants to merge #12.'], 'the old way: joined');
  assert.deepEqual(sentences(['Relay fix.', 'Acme desk', P, 'Billing report has a question.', 'Docket desk', P, 'A is done.']),
    ['Relay fix. Acme desk', P, 'Billing report has a question.', 'Docket desk', P, 'A is done.'], 'what comes before the name may ride with it');
  assert.equal(plainText(['Acme desk.', P, 'A is done.']), 'Acme desk. A is done.', 'logs and repeat: the words only');
  assert.equal(plainText(['Acme desk', P, 'A has a question', D, 'Q1 Ship it?']), 'Acme desk: A has a question: Q1 Ship it?', 'a pause after words with no end mark reads as a colon (#1657)');
  assert.equal(plainText(['A is done', D]), 'A is done', 'not at the end');
  // the off switch: talk.mjs passes no desks, so there is no name and no pause
  assert.deepEqual(spokenLines([{ id: 'm', title: 'Quote form fix', why: 'merge', pr: 12, desk: 'acme' }], { level: 'needs', now: 1e6, desks: null }).parts, ['Quote form fix wants to merge #12.']);
});

test('Say the desk name is on by default, off only once set off (talk:deskName)', () => {
  assert.equal(deskNameOn(() => true), true);
  assert.equal(deskNameOn((k, d) => d), true, 'unset: on');
  assert.equal(deskNameOn((k) => (k === 'deskName' ? false : true)), false);
});

test('sentences: one piece per sentence for the natural voice, short ones joined, long ones and the first ones cut at a comma', () => {
  // a short title read first rides with the next sentence, so it does not play alone and leave a gap (#1216)
  assert.deepEqual(sentences(['Docket.', 'The tests pass. Version 3.5 is out! See talk.mjs for more. Ok. Done now, really done.']),
    ['Docket. The tests pass. Version 3.5 is out!', 'See talk.mjs for more. Ok.', 'Done now, really done.']);
  assert.deepEqual(sentences(['Fix read-aloud pause after session title.', 'I fixed it. Tests pass.', 'Say more for the rest.']),
    ['Fix read-aloud pause after session title.', 'I fixed it. Tests pass. Say more for the rest.']);
  // pieces stay short until 50 letters are queued, since nothing plays until the first is made, cut at a comma
  const long = sentences(['A ' + 'very long clause, '.repeat(20) + 'end.']);
  assert.equal(long.length, 4);
  assert.ok(long[0].length <= 50 && long[1].length <= 50 && long.every((x) => x.length <= 240) && long[0].endsWith(','));
  assert.deepEqual(sentences(['A short start, then the sentence goes on for quite a while longer than the first.']),
    ['A short start, then the sentence goes on for quite a while longer than the first.'], 'a comma too early is not a cut');
  assert.deepEqual(sentences(['Another sentence follows it here, and it goes on for quite a while longer than the first.']),
    ['Another sentence follows it here,', 'and it goes on for quite a while longer than the first.']);
  // never at a space to start sooner: that split a status line between the title and what happened (#1216)
  for (const line of ['Read-aloud pause between session title and action is done.', 'Fix missing tooltip on autopilot cap input wants to merge twelve thirteen.'])
    assert.deepEqual(sentences([line]), [line]);
  assert.deepEqual(sentences(['Docket.', 'I finished the change and opened PR eleven fifty-four at version one, two forty-five. Say merge when you are ready.']),
    ['Docket. I finished the change and opened PR eleven fifty-four at version one, two forty-five.', 'Say merge when you are ready.']);
  // one over the longest piece is cut at a space, never inside a number said in words
  const over = sentences([`${'word '.repeat(45)}PR eleven fifty-four and more words after it.`]);
  assert.ok(over.length === 2 && over.every((x) => x.length <= 240) && over[1].startsWith('eleven fifty-four'), JSON.stringify(over));
  assert.deepEqual(sentences(['', null, '  ']), []);
});

test('label numbers read in pairs: eleven forty-six, nine forty-two, eleven oh five, eleven hundred; five digits one by one', () => {
  assert.equal(labelNumber('1146'), 'eleven forty-six');
  assert.equal(labelNumber('1153'), 'eleven fifty-three');
  assert.equal(labelNumber('942'), 'nine forty-two');
  assert.equal(labelNumber('905'), 'nine oh five');
  assert.equal(labelNumber('1105'), 'eleven oh five');
  assert.equal(labelNumber('1100'), 'eleven hundred');
  assert.equal(labelNumber('2000'), 'two thousand');
  assert.equal(labelNumber('12345'), 'one two three four five');
  assert.equal(labelNumber('7'), 'seven');
  assert.equal(labelNumber('42'), 'forty-two');
});

test('issue and PR numbers after #, issue, PR, pull request, build and session', () => {
  assert.equal(sayNumbers('Fixes #1146 and #1153.'), 'Fixes eleven forty-six and eleven fifty-three.');
  assert.equal(sayNumbers('issue 1146, PR 1153, pull request 1153, build 1146, session 1146, PR #942'),
    'issue eleven forty-six, PR eleven fifty-three, pull request eleven fifty-three, build eleven forty-six, session eleven forty-six, PR nine forty-two');
  assert.equal(sayNumbers('C#1 and &#1234; stay'), 'C#1 and &#1234; stay');
});

test('versions part by part, a trailing .0 dropped', () => {
  assert.equal(sayNumbers('Bumped to version 1.243.0.'), 'Bumped to version one, two forty-three.');
  assert.equal(sayNumbers('was v1.242.1'), 'was version one, two forty-two, one');
});

test('a commit hash, after commit or in backticks, is "a commit"; other code in backticks stays', () => {
  assert.equal(sayNumbers('Pushed commit 9da00d3.'), 'Pushed a commit.');
  assert.equal(sayNumbers('the commit `d14b54c` and `9da00d3e1f2a`'), 'a commit and a commit');
  assert.equal(sayNumbers('`defaced` and `npm test`'), '`defaced` and `npm test`');
});

test('amounts stay: Qn, times, money, counts', () => {
  const t = 'Q7 yes. At 10:30, $1,153 for 3 sessions, 1153 lines.';
  assert.equal(sayNumbers(t), t);
  assert.deepEqual(speakable('Opened [PR #1154](https://github.com/x/pull/1154), commit `d14b54c`, version 1.245.0. Q7 yes.').head,
    ['Opened PR #1154, commit d14b54c, version 1.245.0. Q7 yes.']); // as written, for the band (#1729)
  assert.equal(sayAloud('Opened PR #1154, commit d14b54c, version 1.245.0. Q7 yes.'), 'Opened pull request eleven fifty-four, a commit, version one, two forty-five. Q7 yes.');
});

// ---------- stale and redundant lines (#1177) ----------
test('just before a line is spoken, each session in it is looked at again', () => {
  const merge = kid('m', 'merge', { pr: 12 }), q = kid('q', 'question');
  const now = (states) => (id) => ({ needs: true, why: { m: 'merge', q: 'question' }[id], pr: id === 'm' ? 12 : null, ...states[id] });
  assert.deepEqual(recheck([merge, q], now({})), { items: [merge, q], changed: false, dropped: [], redone: [] }, 'nothing changed: said as it was');
  const merged = recheck([merge, q], now({ m: { needs: false } }));
  assert.deepEqual(merged.items, [q], 'merged: no longer needs you');
  assert.deepEqual(merged.dropped, [{ item: merge, why: 'no longer needs you' }], 'in words, for the timing log');
  assert.deepEqual(recheck([merge], now({ m: { working: true } })).dropped.map((d) => d.why), ['working again']);
  assert.deepEqual(recheck([merge], now({ m: { gone: true } })).items, [], 'archived');
  assert.deepEqual(recheck([merge], now({ m: { muted: true } })).items, [], 'muted since');
  assert.deepEqual(recheck([merge], () => null).items, [], 'not known any more');
  const r = recheck([q], now({ q: { why: 'waiting' } }));
  assert.equal(r.changed, true);
  assert.deepEqual(r.redone.map((d) => d.why), ['Kid q is waiting on you']);
  assert.deepEqual(spokenLines(r.items, { level: 'done', now: 1e6 }).parts, ['Kid q is waiting on you.'], 'a new reason: the line is made again');
  const rep = kid('r', 'done', { report: 'Filed it.' });
  assert.deepEqual(recheck([rep], now({ r: { working: true, needs: false } })).items, [rep], 'a report stays while its session works on');
  assert.deepEqual(recheck([open], now({ open: { needs: false } })).items, [open], "the open session's reply stays once read");
  assert.deepEqual(recheck([open], now({ open: { working: true } })).items, [], '…and goes once a message was sent to it');
});

test("the user's own actions on a session name it, so its waiting lines go", () => {
  assert.deepEqual(actedOn('/api/sessions/abc/send?client=acme', { text: 'merge' }), ['abc'], 'a message, Merge, or a Q answer');
  assert.deepEqual(actedOn('/api/sessions/abc/permission', { reqId: 'r1', allow: true }), ['abc'], 'Allow, Deny or a form answer');
  assert.deepEqual(actedOn('/api/sessions/abc/interrupt', {}), ['abc'], 'Stop');
  assert.deepEqual(actedOn('/api/sessions/abc/archive?client=acme', { archived: true, alsoIds: ['k1', 'k2'] }), ['abc', 'k1', 'k2'], 'Archive, with the sessions under it');
  assert.deepEqual(actedOn('/api/sessions/abc/archive?client=acme', { archived: false, alsoIds: ['k1'] }), ['abc'], 'restore');
  assert.deepEqual(actedOn('/api/sessions/abc/send', undefined), [], 'a read, not an action');
  assert.deepEqual(actedOn('/api/sessions/abc/rename', { title: 'x' }), [], 'not an answer to it');
  assert.deepEqual(actedOn('/api/startup', {}), []);
  assert.deepEqual(actedOn('/api/clients/acme/browser-open', { url: 'https://example.com', session: 'abc' }), ['abc'], "a sign-in card's Sign in (#1260)");
  assert.deepEqual(actedOn('/api/clients/acme/browser-done', { session: 'abc' }), ['abc'], '…and its Done');
  assert.deepEqual(actedOn('/api/clients/acme/browser-open', { url: 'https://example.com' }), [], 'the 🌐 menu, for no session');
  assert.equal(actName('/api/clients/acme/browser-open', { session: 'abc' }), 'opened the sign-in');
  assert.equal(signinAct('/api/clients/acme/browser-done', { session: 'abc' }), 'done');
  assert.equal(signinAct('/api/sessions/abc/send', { text: 'hi' }), '');
});

test("a remote desk's sessions are read only on a page showing that desk (#1351)", () => {
  const remote = (id) => id === 'acme', at = (shown) => ({ shown, remote });
  assert.equal(elsewhere('acme', at('globex')), true); // the other computer's desk, another desk on view here: not read
  assert.equal(elsewhere('acme', at('acme')), false); // its tab open here: read
  assert.equal(elsewhere('globex', at('acme')), false); // this computer's own desks: read from any desk, as before (#1337)
  assert.equal(elsewhere('globex', at('globex')), false);
  assert.equal(elsewhere(undefined, at('globex')), false);
  const [row] = missed([{ at: 1, title: 'Relay fix', why: 'question', dropped: { why: 'other computer' } }]);
  assert.equal(row.why, 'its desk is on another computer and was not open here');
});

// A session's line is said again only when its words changed (#1622).
test('the same line for the same session is not said twice, until you act on it or half a day goes by', () => {
  const now = 1e12, line = { id: 'a', title: 'HA Pi SD card daily health check', why: 'done', outcome: 'SD card is fine' };
  const key = lineKey(line), lastSaid = { key, at: now - 53 * 60000 };
  assert.equal(holdBack({ why: 'done', key, lastSaid, now }), 'said before', 'the line again 53 minutes later');
  assert.equal(holdBack({ why: 'done', key: lineKey({ ...line, outcome: 'SD card is read-only' }), lastSaid, now }), '', 'a new outcome is said');
  assert.equal(holdBack({ why: 'question', key: lineKey({ ...line, why: 'question' }), lastSaid, now }), '', 'now it asks');
  assert.equal(holdBack({ why: 'done', key, lastSaid: { key, at: now - SAY_AGAIN_MS }, now }), '', "tomorrow's run says it again");
  assert.equal(holdBack({ why: 'done', key, lastSaid: null, now }), '', 'never said, or you acted on it since');
  assert.notEqual(lineKey({ ...line, title: 'Renamed' }), key);
  assert.notEqual(lineKey({ id: 'a', why: 'merge', pr: 7 }), lineKey({ id: 'a', why: 'merge', pr: 8 }));
});

// The parent speaks for its children (#1346).
test('a child is silent while its parent is open, but its questions, merges, waits and sign-ins still go', () => {
  assert.equal(holdBack({ why: 'done', parentOpen: true }), 'parent');
  for (const why of NEEDS_YOU) assert.equal(holdBack({ why, parentOpen: true, pr: 7 }), '', why);
  assert.equal(holdBack({ why: 'done', parentOpen: false }), '', 'a child of a closed or archived parent speaks as any session does');
  assert.equal(holdBack({ why: 'done' }), '', 'a session with no parent');
});

test("a parent woken by its children's reports speaks only on a question, a merge ask or a turn marked done", () => {
  assert.equal(holdBack({ why: 'done', reportTurn: true }), 'status', '"checker 3 of 8 back", marked or not');
  assert.equal(holdBack({ why: 'done', reportTurn: true, said: 'reply' }), 'status');
  assert.equal(holdBack({ why: 'done', reportTurn: true, said: 'done' }), '', 'its job is done');
  assert.equal(holdBack({ why: 'question', reportTurn: true }), '');
  assert.equal(holdBack({ why: 'merge', reportTurn: true, pr: 9 }), '');
  assert.equal(holdBack({ why: 'done', reportTurn: false }), '', 'a turn answering the user is said as before');
});

test("a parent's line carries the first sentence of its reply when it is done or asks", () => {
  const reply = 'PR 115789 review is done: 1 Consider, 2 Nits, no blockers. Details below.\n\n- one\n- two';
  assert.equal(newsOf({ why: 'done', said: 'done', hadKids: true, reply }), 'PR 115789 review is done: 1 Consider, 2 Nits, no blockers.', 'as speakable reads it');
  assert.equal(newsOf({ why: 'question', hadKids: true, reply: 'Two reviewers found a race. Post the review?', question: { q: 2, text: 'Q2: Post the review?' } }), 'Q2 Post the review?');
  assert.equal(newsOf({ why: 'done', said: 'done', hadKids: false, reply }), '', 'a session that never had children');
  assert.equal(newsOf({ why: 'done', said: 'reply', hadKids: true, reply }), '', 'not marked done');
  assert.equal(newsOf({ why: 'merge', hadKids: true, reply }), '');
  const p = { id: 'p', title: 'Peer review', why: 'done', news: 'Found 1 Consider and 2 Nits.' };
  assert.deepEqual(spokenLines([p], { level: 'done', now: 1e6 }).parts, ['Peer review is done', D, 'Found 1 Consider and 2 Nits.']);
  assert.deepEqual(spokenLines([p], { level: 'done', now: 1e6, doneAt: 1e6 - 1000 }).parts, ['Peer review is done', D, 'Found 1 Consider and 2 Nits.'], 'the minute after a done line does not quiet it');
  assert.deepEqual(spokenLines([{ ...p, why: 'question', news: 'Two reviewers found a race' }, { id: 'k', title: 'Kid', why: 'merge', pr: 4 }], { level: 'needs', now: 1e6 }).parts,
    ['Kid wants to merge #4.', 'Peer review has a question', D, 'Two reviewers found a race.']);
  assert.deepEqual(spokenLines([p], { level: 'needs', now: 1e6 }).parts, [], 'When something needs me: no done lines');
});

test('a clipped outcome ends at a whole clause, never mid-word (#1689)', () => {
  const long = 'T10 docs pass is done: PR #335 merged; version 0.12.82 live; the guide now covers the install steps for both computers and the…';
  assert.equal(cleanTail(long), 'T10 docs pass is done: PR #335 merged; version 0.12.82 live', 'back to the last ; clause');
  assert.equal(outcomeLine(long), 'T10 docs pass is done: PR #335 merged; version 0.12.82 live');
  assert.equal(cleanTail('Moved the cost column, the usage chart, the plan list and the schedule page to the new layout, and checked them in…'),
    'Moved the cost column, the usage chart, the plan list and the schedule page to the new layout', 'no sentence end: the last comma');
  assert.equal(cleanTail('Rewrote the guide and the tests for the…'), 'Rewrote the guide and the tests', 'whole words, nothing left hanging');
  assert.equal(cleanTail('Fixed it; tests pass.'), 'Fixed it; tests pass.', 'not clipped: left as it is');
  assert.equal(cleanTail('Done. Then a very long clause that goes on and on about what happened next and why it matters to the…'), 'Done. Then a very long clause that goes on and on about what happened next and why it matters', 'a clause end too early to keep is not used');
});

test('a done line says the outcome its turn gave mark_turn (#1530)', () => {
  assert.equal(outcomeLine('Fixed the **reconnect** in `C:/Work/acme/relay.mjs`, PR #1234.'), 'Fixed the reconnect in C:/Work/acme/relay.mjs, PR #1234', 'cleaned as replies are, no end mark; the path and number as written (#1729)');
  assert.equal(sayAloud('Fixed the reconnect in C:/Work/acme/relay.mjs, PR #1234'), 'Fixed the reconnect in relay dot MJS, pull request twelve thirty-four', 'and as said');
  assert.equal(outcomeLine('Wrote the guide and the tests…'), 'Wrote the guide and the tests', "the Summary card's clip mark goes");
  assert.equal(outcomeLine(''), '');
  assert.equal(outcomeLine(null), '');
  const it = (id, title, outcome) => ({ id, title, why: 'done', outcome });
  assert.deepEqual(spokenLines([it('a', 'Relay fix', 'Fixed the reconnect')], { level: 'done', now: 1e6 }).parts, ['Relay fix is done', D, 'Fixed the reconnect.']);
  assert.deepEqual(spokenLines([{ id: 'a', title: 'Relay fix', why: 'done' }], { level: 'done', now: 1e6 }).parts, ['Relay fix is done.'], 'no outcome: the title alone, as before');
  assert.deepEqual(spokenLines([it('a', 'Relay fix', 'Fixed it'), { id: 'q', title: 'Quote form', why: 'question' }], { level: 'done', now: 1e6 }).parts,
    ['Quote form has a question.', 'Relay fix is done', D, 'Fixed it.'], 'a line that carries something is never merged (#1657)');
  assert.deepEqual(spokenLines([it('a', 'Relay fix', 'Fixed it')], { level: 'done', now: 1e6, doneAt: 1e6 - 1000 }).parts, [], 'the minute after a done line quiets it, outcome and all');
  assert.deepEqual(spokenLines([it('a', 'Relay fix', 'Fixed it')], { level: 'needs', now: 1e6 }).parts, [], 'When something needs me: no done lines');
  const many = spokenLines([it('a', 'Relay fix', 'Fixed relay'), { id: 'b', title: 'Docs', why: 'done' }, it('c', 'Tips', 'Added a tip')], { level: 'done', now: 1e6 });
  assert.deepEqual(many.parts, ['Three sessions are done.', 'Relay fix', D, 'Fixed relay.', 'Tips', D, 'Added a tip.'], 'merged: the count, then each outcome');
  assert.deepEqual(many.rest, []);
  const five = spokenLines(['a', 'b', 'c', 'd', 'e'].map((x) => it(x, `Job ${x}`, `Did ${x}`)), { level: 'done', now: 1e6 });
  assert.equal(OUTCOMES_SAID, 3);
  assert.deepEqual(five.parts, ['Five sessions are done.', 'Job a', D, 'Did a.', 'Job b', D, 'Did b.', 'Job c', D, 'Did c.', 'Say more for the rest.'], 'capped');
  assert.deepEqual(five.rest, ['Job d', D, 'Did d.', 'Job e', D, 'Did e.'], '"more" says the rest');
  assert.equal(newsOf({ why: 'done', said: 'done', hadKids: true, reply: 'First sentence. Second.', outcome: 'Merged both fixes' }), 'Merged both fixes', "a parent's outcome before its first sentence");
  assert.equal(newsOf({ why: 'done', said: 'done', hadKids: true, reply: 'First sentence. Second.' }), 'First sentence.', 'no outcome: the first sentence, as before');
  assert.equal(newsOf({ why: 'question', hadKids: true, reply: 'Found a race. Post it?', outcome: 'Reviewed', question: { q: 1, text: 'Post it?' } }), 'Q1 Post it?', 'a question says the question, not the outcome');
});

test("a parent's question line says its open question, never a trailing status block (#1627)", () => {
  const reply = 'Research affordable DIY FPV racing drones is now building the three-package page.';
  const question = { q: 1, text: 'Q1: does 8 channels mean the radio or the video? If the radio, all three kits fit.' };
  assert.equal(newsOf({ why: 'question', said: 'question', hadKids: true, reply, question }), 'Q1 does 8 channels mean the radio or the video?');
  assert.deepEqual(spokenLines([{ id: 'p', title: 'FPV drone racing setup', why: 'question', news: 'Q1 does 8 channels mean the radio or the video?' }], { level: 'needs', now: 1e6 }).parts,
    ['FPV drone racing setup has a question', D, 'Q1 does 8 channels mean the radio or the video?']);
  assert.equal(newsOf({ why: 'question', said: 'question', hadKids: true, reply }), '', 'no question words: no news, never the reply');
  assert.deepEqual(spokenLines([{ id: 'p', title: 'FPV drone racing setup', why: 'question' }], { level: 'needs', now: 1e6 }).parts, ['FPV drone racing setup has a question.']);
  assert.equal(newsOf({ why: 'question', hadKids: true, reply, question: { q: 3, text: '' } }), '', 'an empty question');
  assert.equal(askLine({ text: 'Two paths here. Which do you want, the **fast** one or the safe one? Say so.' }), 'Which do you want, the fast one or the safe one?', 'its first sentence that asks, cleaned');
  assert.equal(askLine({ q: 4, text: '**Q4:** Ship it now. Options follow.' }), 'Q4 Ship it now.', 'no sentence asks: its first');
  assert.equal(newsOf({ why: 'question', hadKids: false, reply, question }), '', 'a session that never had children: as before');
});

test('a merge ask is said once per pull request and session', () => {
  assert.equal(holdBack({ why: 'merge', pr: 12, mergesSaid: [] }), '');
  assert.equal(holdBack({ why: 'merge', pr: 12, mergesSaid: [12] }), 'merge once');
  assert.equal(holdBack({ why: 'merge', pr: 13, mergesSaid: [12] }), '', 'a new pull request');
  assert.equal(holdBack({ why: 'question', pr: 12, mergesSaid: [12] }), '', 'only merge asks');
});

test('Recent announcements name why the parent kept a line back', () => {
  const rows = [
    { at: 1, title: 'Reviewer 2', why: 'done', dropped: { why: 'parent' } },
    { at: 2, title: 'Peer review', why: 'done', dropped: { why: 'status' } },
    { at: 3, title: 'Relay fix', why: 'merge', state: { pr: 1346 }, dropped: { why: 'merge once' } },
  ];
  assert.deepEqual(missed(rows).map((x) => x.why), ['already asked to merge #1346', 'status update', 'its parent will report']);
});

test('a turn that hands work to a session it started is not "done" while that session works', () => {
  assert.equal(holdBack({ why: 'done', said: 'done', kidsWorking: 1 }), 'kids', 'marked done, one child working');
  assert.equal(holdBack({ why: 'done', kidsWorking: 1 }), 'kids', 'unmarked, one child working');
  assert.equal(holdBack({ why: 'done', said: 'done', kidsWorking: 0 }), '', 'no child working: the usual line');
  assert.equal(holdBack({ why: 'done' }), '');
  for (const why of NEEDS_YOU) assert.equal(holdBack({ why, kidsWorking: 2, pr: 3 }), '', why);
  const [row] = missed([{ at: 1, title: 'Make Listen work globally', why: 'done', dropped: { why: 'kids' } }]);
  assert.equal(row.why, 'its sessions are still working');
});

test('a turn that only started sessions, needing nothing, is not "waiting on you" while they work (#1519)', () => {
  // The parent's row says "card" (Docket's own Keep these sessions in a plan?), which reads as waiting.
  const handOff = { why: whyOf('card'), label: 'card', said: 'reply', kidsWorking: 3, needsText: 'nothing' };
  assert.equal(handOff.why, 'waiting');
  assert.equal(holdBack(handOff), 'kids');
  for (const needsText of ['nothing', 'Nothing.', 'none', 'Nothing needed', 'n/a']) assert.equal(holdBack({ ...handOff, needsText }), 'kids', needsText);
  assert.equal(holdBack({ ...handOff, why: whyOf('reply'), label: 'reply' }), 'kids', 'a plain reply is "done", held as before');
  const [row] = missed([{ at: 1, title: 'Tips review', why: 'waiting', dropped: { why: 'kids' } }]);
  assert.equal(row.why, 'its sessions are still working');
  // Real needs are still said, sessions working or not.
  assert.equal(holdBack({ ...handOff, kidsWorking: 0 }), '', 'no session working: the usual line');
  assert.equal(holdBack({ ...handOff, needsText: '' }), '', 'needs not given: not known to need nothing');
  assert.equal(holdBack({ ...handOff, needsText: 'Merge #146' }), '', 'needs names something');
  assert.equal(holdBack({ ...handOff, needsText: 'Q4: which name?' }), '');
  assert.equal(holdBack({ ...handOff, needsText: 'None of these yet: pick one' }), '', 'starts with none but asks');
  assert.equal(holdBack({ ...handOff, label: 'problem' }), '', 'an error is said');
  for (const why of ['question', 'merge', 'signin']) assert.equal(holdBack({ ...handOff, why, label: why, pr: 3 }), '', why);
  assert.equal(needsNothing('nothing'), true);
  assert.equal(needsNothing('Nothing left for you'), true);
  assert.equal(needsNothing('none-of-them'), false);
  assert.equal(needsNothing('Nothingburger'), false);
  assert.equal(needsNothing(''), false);
});

test('the open session and every other session pass the turn\'s needs to holdBack (#1519)', async () => {
  const fs = await import('node:fs');
  const talk = fs.readFileSync(new URL('../talk.mjs', import.meta.url), 'utf8');
  const calls = talk.match(/holdBack\(\{[^}]*\}\)/g) || [];
  assert.equal(calls.length, 2, 'heldBack (settled, reports) and turnEnded');
  for (const c of calls) assert.match(c, /needsText: n\.turnNeeds, label: n\.turnLabel \?\? n\.label/);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /marked = open \? turnMarked\(S\.events\) : \{\}/, 'the open session from its events');
  assert.match(page, /turnNeeds: marked\.needs \|\| s\.turnNeeds \|\| ''/, 'the rest from the server');
  assert.match(page, /outcome: marked\.user \? marked\.outcome : s\.outcome \|\| ''/, 'this turn\'s outcome, not the list\'s older one (#1726)');
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /turnNeeds: s\.unread \? s\.lastNeeds \|\| null : null/);
});

test('merge names a pull request or a session (#1364)', () => {
  assert.deepEqual(parse('Please merge'), { kind: 'merge', risky: true });
  assert.deepEqual(parse('Merge the pull request.'), { kind: 'merge', risky: true });
  assert.deepEqual(parse('Merge 1357.'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('Merge #1357'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('Merge pull request 1357'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('merge PR number 1357'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('Merge thirteen fifty-seven.'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('Merge it, 1357'), { kind: 'merge', n: 1357, risky: true });
  assert.deepEqual(parse('Merge the relay fix one.'), { kind: 'merge', name: 'relay fix', risky: true });
  assert.deepEqual(parse("Merge relay fix's pull request"), { kind: 'merge', name: 'relay fix', risky: true });
  assert.equal(parse('Merge main into this branch').kind, 'none', 'a sentence about merging is a message');
  assert.equal(parse('merge it and then run the tests').kind, 'none');
  assert.equal(route('Merge 1357.', parse('Merge 1357.')).via, 'local');
});

test('spokenNumber reads digits and number words as one number', () => {
  assert.equal(spokenNumber('1357'), 1357);
  assert.equal(spokenNumber('13 57'), 1357);
  assert.equal(spokenNumber('thirteen 57'), 1357);
  assert.equal(spokenNumber('one three five seven'), 1357);
  assert.equal(spokenNumber('relay fix'), null);
  assert.equal(spokenNumber('for 12'), null);
  assert.equal(spokenNumber(''), null);
});

test('mergeTarget: the number, then the name, then the one read aloud, then the open one, then the only one (#1364)', () => {
  const waiting = [{ id: 'a', title: 'Relay fix', desk: 'd', pr: 1357 }, { id: 'b', title: 'Proxy timeouts', desk: 'd', pr: 1360 }];
  assert.equal(mergeTarget({ n: 1360 }, { waiting, asked: 'a' }).target.id, 'b', 'a spoken number wins over what was read aloud');
  assert.deepEqual(mergeTarget({ n: 99 }, { waiting }), { why: 'No session is waiting to merge #99.' });
  assert.equal(mergeTarget({ name: 'proxy' }, { waiting, asked: 'a' }).target.id, 'b');
  assert.equal(mergeTarget({ name: 'onboarding guide' }, { waiting }).why, 'No session waiting on a merge matches "onboarding guide".');
  assert.equal(mergeTarget({}, { waiting, asked: 'b', open: 'a' }).target.id, 'b', 'the one just read aloud before the open one');
  assert.equal(mergeTarget({}, { waiting, asked: 'gone', open: 'a' }).target.id, 'a');
  assert.equal(mergeTarget({}, { waiting: waiting.slice(1), open: 'x' }).target.id, 'b', 'the only one waiting');
  assert.equal(mergeTarget({}, { waiting, open: 'x' }).why, '2 sessions wait on a merge: say merge and its number.');
  assert.equal(mergeTarget({}, { waiting: [] }).why, 'No session is waiting on a merge.');
});

test('mergeTarget: a spoken number finds the session owning that pull request whatever its turn said (#1493)', () => {
  const owners = [{ id: 'c', title: 'Quote form fix', desk: 'd', pr: 1478 }];
  assert.equal(mergeTarget({ n: 1478 }, { waiting: [], owners }).target.id, 'c', 'no merge ask: found by its number');
  assert.equal(mergeTarget({ n: 1478 }, { waiting: [{ id: 'a', title: 'Relay fix', desk: 'd', pr: 1478 }], owners }).target.id, 'a', 'a merge ask first');
  assert.deepEqual(mergeTarget({ n: 99 }, { waiting: [], owners }), { why: 'No session is waiting to merge #99.' });
  assert.equal(mergeTarget({}, { waiting: [], owners }).why, 'No session is waiting on a merge.', 'plain merge: only the ones asking');
  assert.equal(mergeFirst('conflict'), 'it brings in master first');
  assert.equal(mergeFirst('checks'), 'it fixes its checks first');
  assert.equal(mergeFirst('ok'), ''); assert.equal(mergeFirst('gone'), '');
});

// ---------- desks and sessions said anywhere in a sentence (#1371) ----------
const DESKS = [{ name: 'Contoso' }, { name: 'Northwind' }, { name: 'Acme Labs' }];
test('a new session, said any way round, with its desk, group, title and first message', () => {
  const n = (s) => parse(s, { desks: DESKS });
  assert.deepEqual(n('Contoso, new session about the quote form.'), { kind: 'new', desk: 'Contoso', title: 'The quote form', text: 'The quote form.', risky: true });
  assert.deepEqual(n('Start a session in Contoso in the sales group to fix the quote form'), { kind: 'new', desk: 'contoso', group: 'sales', title: '', text: 'Fix the quote form', risky: true });
  assert.deepEqual(n('New Contoso session to add a test.'), { kind: 'new', desk: 'contoso', title: '', text: 'Add a test.', risky: true });
  assert.deepEqual(n('Contoso new session'), { kind: 'new', desk: 'Contoso', title: '', risky: true }, 'no comma: what follows starts a new session');
  assert.deepEqual(n('New session in Contoso, sales group, about the quote form'), { kind: 'new', desk: 'contoso', group: 'sales', title: 'The quote form', text: 'The quote form', risky: true });
  assert.deepEqual(n('Start a new session in the Docket group and file an issue.'), { kind: 'new', desk: '', group: 'docket', title: '', text: 'File an issue.', risky: true });
  assert.deepEqual(n('Spin up a session on the Northwind desk called invoice cleanup'), { kind: 'new', desk: 'northwind', title: 'invoice cleanup', risky: true });
  assert.deepEqual(n('Acme Labs, start a new session to rerun the tests'), { kind: 'new', desk: 'Acme Labs', title: '', text: 'Rerun the tests', risky: true });
  assert.deepEqual(n('New session for the invoice bug'), { kind: 'new', desk: '', title: '', text: 'For the invoice bug', risky: true }, '"for" names a desk only with "desk" after it');
  for (const s of ['Make the session faster', 'Open the relay session', 'New tests are failing in the auth session', 'Start the tests']) assert.equal(parseNew(s), null, s);
});

test('a desk named first: a message for that desk, or a command there', () => {
  assert.deepEqual(parse('Contoso, fix the build.', { desks: DESKS }), { kind: 'deskSay', desk: 'Contoso', text: 'Fix the build.' });
  assert.deepEqual(parse('Contoso, tell it to use the second option', { desks: DESKS }), { kind: 'deskSay', desk: 'Contoso', text: 'To use the second option' });
  assert.deepEqual(parse('Northwind, Q3 yes', { desks: DESKS }), { kind: 'deskSay', desk: 'Northwind', text: 'Q3 yes' });
  assert.deepEqual(parse('Contoso, autopilot on', { desks: DESKS }), { kind: 'deskSay', desk: 'Contoso', text: 'Autopilot on' }, 'no autopilot command any more (#1423)');
  assert.deepEqual(parse('Contoso, next waiting', { desks: DESKS }), { kind: 'next' });
  assert.equal(parse('Contoso fix the build', { desks: DESKS }).kind, 'none', 'no comma and no new session: not taken as a desk');
  assert.equal(parse('Also, fix the build', { desks: DESKS }).kind, 'none', 'a word like a desk is not one');
  assert.equal(leadDesk('Northwind, yes', DESKS).rest, 'Yes');
  assert.deepEqual(route('Contoso, fix the build.', parse('Contoso, fix the build.', { desks: DESKS })), { via: 'local' });
  const long = 'Contoso, new session about X. Then file an issue.';
  assert.deepEqual(route(long, parse(long, { desks: DESKS })), { via: 'local' }, 'a first message may run on');
});

test('archive and interrupt take a session name, and "close" only one that fits', () => {
  assert.deepEqual(parse('Archive hidden desks'), { kind: 'archive', name: 'hidden desks', risky: true });
  assert.deepEqual(parse('Archive the relay fix session.'), { kind: 'archive', name: 'relay fix', risky: true });
  assert.deepEqual(parse('Archive that one.'), { kind: 'archive', risky: true });
  assert.deepEqual(parse('Archive it'), { kind: 'archive', risky: true });
  assert.deepEqual(parse('Close relay fix'), { kind: 'archive', name: 'relay fix', close: true, risky: true });
  assert.deepEqual(parse('Interrupt relay fix'), { kind: 'interrupt', name: 'relay fix', risky: true });
  assert.deepEqual(parse('Stop the relay fix session'), { kind: 'interrupt', name: 'relay fix', risky: true });
  assert.deepEqual(parse('Stop the session'), { kind: 'interrupt', risky: true });
  assert.equal(parse('Archive the old logs and then restart the server').kind, 'none', 'a sentence of work');
  local('Archive hidden desks');
  msg('Close the dialog first.');
  local('Close relay fix', { known: (c) => c.kind === 'archive' && c.name === 'relay fix' });
});

test('which session archive or interrupt means: named, else just read aloud, else open', () => {
  const sessions = [{ id: 'o', title: 'Onboarding guide', desk: 'd' }, { id: 'h', title: 'Hidden desks: one global mute for alerts and messages', desk: 'd' }, { id: 'h2', title: 'Hidden desks: tab order', desk: 'e' }];
  assert.equal(sessionTarget({ name: 'hidden desks' }, { sessions, asked: 'h', open: 'o' }).target.id, 'h');
  assert.equal(sessionTarget({ name: 'hidden desks' }, { sessions, asked: 'h2', open: 'o' }).target.id, 'h2', 'the one just read aloud wins a near tie');
  assert.equal(sessionTarget({}, { sessions, asked: 'h', open: 'o' }).target.id, 'h');
  assert.equal(sessionTarget({}, { sessions, asked: null, open: 'o' }).target.id, 'o');
  assert.deepEqual(sessionTarget({ name: 'quarterly taxes' }, { sessions, open: 'o' }), { why: 'No session matches "quarterly taxes".' });
  assert.deepEqual(sessionTarget({}, { sessions }), { why: 'Open a session first.' });
});

// Punctuation said the way a person would (#1421).
test('saySymbols: slashes as a person says them', () => {
  assert.equal(saySymbols('a 50/50 split'), 'a 50 50 split');
  assert.equal(saySymbols('open 24/7'), 'open 24 7');
  assert.equal(saySymbols('read/write access'), 'read or write access');
  assert.equal(saySymbols('this and/or that'), 'this and or that');
  assert.equal(saySymbols('due 12/08/2026'), 'due 12/08/2026'); // a date stays
  assert.equal(saySymbols('in src/lib/talk'), 'in src/lib/talk'); // a path stays
});
test('saySymbols: &, arrows, dashes and a dot before a word', () => {
  assert.equal(saySymbols('Q&A, tea & cake'), 'Q and A, tea and cake');
  assert.equal(saySymbols('draft -> sent → merged'), 'draft to sent to merged');
  assert.equal(saySymbols('one - two — three'), 'one, two, three');
  assert.equal(saySymbols('fast—really'), 'fast, really');
  assert.equal(saySymbols('say-as stays'), 'say-as stays');
  assert.equal(saySymbols('native .wiki viewer'), 'native dot wiki viewer');
  assert.equal(saySymbols('.md files (.txt too)'), 'dot md files (dot txt too)');
  assert.equal(saySymbols('It ended. Next one.'), 'It ended. Next one.'); // a real sentence end is untouched
  assert.equal(saySymbols('version 1.2 and README.md'), 'version 1.2 and README dot md'); // a known file type's dot is said (#1481)
  assert.equal(saySymbols('see example.com and Mr.Smith'), 'see example.com and Mr.Smith');
});
// Paths said the way a person would (#1729).
test('sayPaths: a file as its name, a folder as "the … folder", ordinary slashes left alone', () => {
  assert.equal(sayPaths('exactly as C:\\Work\\employees\\triage\\JOB.md says'), 'exactly as JOB.md says');
  assert.equal(sayPaths('work in C:\\Projects\\Docket.'), 'work in the Docket folder.');
  assert.equal(sayPaths('see C:/Work/acme/src/talk.mjs:120, then'), 'see talk.mjs, then');
  assert.equal(sayPaths('edit ~/.claude/settings.json and /etc/nginx/nginx.conf'), 'edit settings.json and nginx.conf');
  assert.equal(sayPaths('in ./scripts/tip-shots.mjs and src/talk.mjs'), 'in tip-shots.mjs and talk.mjs');
  assert.equal(sayPaths('the ~/.claude folder'), 'the .claude folder');
  assert.equal(sayPaths('only C:\\ is left'), 'only the C drive is left');
  assert.equal(sayPaths('exactly as C:\\Work\\stand…'), 'exactly as the Work folder', 'a path cut short ends at its last whole part');
  for (const s of ['in src/lib/talk', 'a 50/50 split', 'read/write', 'due 12/08/2026', 'type /compact', 'README.md', 'e.g. this'])
    assert.equal(sayPaths(s), s);
});
test('a title with a path is said as a person reads it (#1729)', () => {
  const t = 'Do one triage run exactly as C:\\Work\\employees\\triage\\JOB.md says: post the list';
  assert.equal(sayAloud(sayTitle(t)), 'Do one triage run exactly as JOB dot MD says post the list');
});
test('sentences with say: pieces stay as written, one per spoken piece, not cut at a dot the voice reads through (#1729)', () => {
  const say = (p) => sayAloud(p);
  const shown = sentences(['Merged PR #1482, e.g. the JOB.md fix. Then version 1.2.0 went out.'], 240, 50, say);
  assert.deepEqual(shown, ['Merged PR #1482, e.g. the JOB.md fix.', 'Then version 1.2.0 went out.']);
  assert.deepEqual(shown.map(say), ['Merged pull request fourteen eighty-two, for example the JOB dot MD fix.', 'Then version one, two went out.']);
  assert.deepEqual(sentences(['Ask Mr. Smith about the relay fix. Then merge the pull request.'], 240, 10, say), ['Ask Mr. Smith about the relay fix.', 'Then merge the pull request.']);
});
test('sayTitle: no pause at a colon, (…) an aside between commas, no other brackets; a time stays', () => {
  assert.equal(sayTitle('Git for Windows: effect on Docket'), 'Git for Windows effect on Docket');
  assert.equal(sayTitle('Read aloud: say-as list (#1421)'), 'Read aloud say-as list'); // its issue number is not said (#1622)
  assert.equal(sayTitle('Copilot (#1612, #1613) for plans'), 'Copilot for plans');
  assert.equal(sayTitle('Budget (2 desks)'), 'Budget, 2 desks');
  // an aside, as a person reads it (#1657): commas around it, its list with "and"
  assert.equal(sayTitle('AI apps issue triage employee (read, monitor)'), 'AI apps issue triage employee, read and monitor');
  assert.equal(sayTitle('AI apps issue triage employee (read, monitor)', { lead: true }), 'AI apps issue triage employee, read and monitor,', 'starting a line: its closing comma stays');
  assert.equal(sayTitle('Relay (beta) fix'), 'Relay, beta, fix');
  assert.equal(sayTitle('Docs (a, b, c) pass', { lead: true }), 'Docs, a, b and c, pass');
  assert.equal(sayTitle('(WIP) Relay fix'), 'WIP, Relay fix', 'no comma first');
  assert.equal(sayTitle('Relay fix (#12) (beta)', { lead: true }), 'Relay fix, beta,', 'the issue number still goes');
  assert.equal(sayTitle('Relay fix ()'), 'Relay fix');
  assert.equal(sayTitle('[Labs] Relay {beta}'), 'Labs Relay beta');
  assert.equal(sayTitle('Standup at 10:30'), 'Standup at 10:30');
  assert.equal(sayTitle(''), '');
});
test('the three examples read naturally, and sentences() never splits at them', () => {
  assert.equal(sayAloud('50/50'), '50 50');
  assert.equal(sayAloud(sayTitle('Git for Windows: effect on Docket')), 'Git for Windows effect on Docket');
  assert.equal(sayAloud('native .wiki viewer'), 'native dot wiki viewer');
  const t = 'Native .wiki viewer: a 50/50 call - read/write & more -> done.';
  assert.deepEqual(sentences([sayAloud(sayTitle(t))], 240, 0), ['Native dot wiki viewer a 50 50 call, read or write and more to done.']);
});
test('titles are said through sayTitle in spoken lines and read-backs; replies keep their colons', () => {
  const r = spokenLines([{ id: 'a', title: 'Git for Windows: effect on Docket', why: 'question' }], { level: 'done' });
  assert.deepEqual(r.parts, ['Git for Windows effect on Docket has a question.']);
  const open = spokenLines([{ id: 'a', title: 'Fix: relay (#12)', why: 'done', head: ['Done: it works.'] }], { level: 'replies', fixes: true });
  assert.deepEqual(open.parts, ['Fix relay.', 'Done: it works.']);
  const rb = readback('ask', 'Fix: relay', 'hello');
  assert.equal(rb.say, 'Send to Fix relay?');
  assert.equal(rb.about, 'Send to Fix: relay: "hello"? Say send or cancel.'); // what is shown keeps the title as it is
});
test('say-as list: whole words, exactly as written, after the rules', () => {
  assert.equal(sayAs('PR #1421 and two PRs'), 'pull request #1421 and two pull requests');
  assert.equal(sayAs('a PRIME pr'), 'a PRIME pr'); // whole words, case as written
  assert.equal(sayAs('try it e.g. now, i.e. today'), 'try it for example now, that is today');
  assert.equal(sayAs('vs. vs w/ w/o'), 'versus versus with w/o');
  assert.equal(sayAs('the XQZ repo', [['XQZ', 'X Q Z'], ['repo', 'repository']]), 'the X Q Z repository');
  assert.equal(sayAs('PR', []), 'PR');
  assert.equal(sayAloud('PR #1421: 50/50'), 'pull request fourteen twenty-one: 50 50');
  assert.equal(sayAloud('docs and/or code', [['and or', 'or both']]), 'docs or both code'); // the list sees the rules' words
  assert.deepEqual(sentences([sayAloud('Use one e.g. Kokoro here.')]), ['Use one for example Kokoro here.']);
});
test('file types and abbreviations: said as people say them, built in, the say-as list winning (#1481)', () => {
  assert.equal(sayAloud('saved as .wav'), 'saved as dot wave');
  assert.equal(sayAloud('natural-shot.png'), 'natural-shot dot ping');
  assert.equal(sayAloud('see README.md.'), 'see README dot MD.');
  assert.equal(sayAloud('a .json file, then report.PDF'), 'a dot jason file, then report dot PDF');
  assert.equal(sayAloud('the CLI ETA etc. Then two URLs w/o CI'), 'the C-L-I E-T-A et cetera. Then two U-R-Ls without C-I');
  const spoken = (md) => sentences(speakable(md).head.map((p) => sayAloud(p)));
  assert.deepEqual(spoken('Saved `C:/Projects/x/report.wav` and C:/x/notes.md.'), ['Saved report dot wave and notes dot MD.']);
  // prose, other dots and numbers stay
  assert.equal(sayAloud('a wave of updates, ping the server'), 'a wave of updates, ping the server');
  assert.equal(sayAloud('e.g. Mr.Smith at 10:30, v1.318.0'), 'for example Mr.Smith at 10:30, version one, three eighteen');
  assert.equal(sayAloud('the cliff, a wavy line'), 'the cliff, a wavy line');
  // an edited list keeps the built-ins, and its entry for the same word wins
  assert.equal(sayAloud('natural-shot.png', [['png', 'P N G']]), 'natural-shot dot P N G');
  assert.equal(sayAloud('the CLI and a .wav', [['CLI', 'command line']]), 'the command line and a dot wave');
  assert.equal(sayAloud('a .wav', []), 'a dot wave');
  assert.ok(builtInSayAs([['dot wav', 'dot W A V']]).every(([w]) => w.toLowerCase() !== 'dot wav'));
});
test('common abbreviations, units after a number and dates: said in full, real words left alone (#1556)', () => {
  assert.equal(sayAloud('12 GB of RAM, 12GB, 1 GB, a 1.5 Gb file and 40 gb'), '12 gigs of RAM, 12 gigs, 1 gig, a 1.5 gigs file and 40 gigs');
  assert.equal(sayAloud('how many GB or MB left'), 'how many gigs or megs left');
  assert.equal(sayAloud('e.g. this, i.e. that. E.g., Kokoro'), 'for example this, that is that. For example, Kokoro');
  assert.equal(sayAloud('10 ms, 2 hrs and 1 min at 3 pm, approx. 5 km'), '10 milliseconds, 2 hours and 1 minute at 3 P-M, approximately 5 kilometers');
  assert.equal(sayAloud('meet Dr. Smith on Tue, Dec 9; due Jan 5, 2026'), 'meet Doctor Smith on Tuesday, December 9; due January 5, 2026');
  assert.equal(sayAloud('btw the APIs, Smith et al.'), 'by the way the A-P-Is, Smith and others.'); // the last dot still ends it
  // real words and names stay: no number before a unit, no date beside a month
  for (const t of ['put it in the box', 'I am in it', 'give it a min', 'Jan said hi on a Sun day', 'the 90s, page 4 of 10', 'Mon ami']) assert.equal(sayAloud(t), t);
  // the say-as list still wins, for that word as written
  assert.equal(sayAloud('12 GB and 2 GB', [['GB', 'gigabytes']]), '12 gigabytes and 2 gigabytes');
  assert.equal(sayUnits('Jan 5', [['Jan', 'Jan']]), 'Jan 5');
});
test('say-as list: the box text both ways', () => {
  assert.deepEqual(parseSayAs(sayAsText(SAY_AS)), SAY_AS);
  assert.deepEqual(parseSayAs(' XQZ =  X Q Z \r\n\nno equals here\n= nothing\nAPI=A P I'), [['XQZ', 'X Q Z'], ['API', 'A P I']]);
  assert.deepEqual(parseSayAs(''), []);
});
test('say-as list: kept per computer (talk:sayAs), the defaults until edited, an emptied list kept empty', () => {
  assert.deepEqual(sayAsList((k, d) => d), SAY_AS);
  assert.deepEqual(sayAsList((k) => (k === 'sayAs' ? null : undefined)), SAY_AS); // anything but a list counts as unset
  assert.deepEqual(sayAsList((k) => (k === 'sayAs' ? [['XQZ', 'ex queue zed']] : undefined)), [['XQZ', 'ex queue zed']]);
  assert.deepEqual(sayAsList((k) => (k === 'sayAs' ? [] : undefined)), []);
});

test('shownLine: the band drops the spoken desk name and the title (#1621)', () => {
  const desks = ['Acme', 'Contoso desk'];
  assert.deepEqual(shownLine('Acme desk. Triage helper has a question: which plan?', { title: 'Triage helper', desks }), { titled: true, rest: 'has a question: which plan?' });
  assert.deepEqual(shownLine('Contoso desk. Pricing fix is done.', { title: 'Pricing fix', desks }), { titled: true, rest: 'is done.' });
  assert.deepEqual(shownLine('Pricing fix: it merged.', { title: 'pricing fix', desks }), { titled: true, rest: 'it merged.' });
  assert.deepEqual(shownLine('Acme desk. Two sessions need you.', { title: '2 sessions', desks }), { titled: false, rest: 'Two sessions need you.' });
  assert.deepEqual(shownLine('Help desk. rota is done.', { title: 'Help desk. rota', desks }), { titled: true, rest: 'is done.' }); // no desk of that name
  assert.deepEqual(shownLine('', {}), { titled: false, rest: '' });
});

test('agoText: how long ago, for the calm line (#1621)', () => {
  assert.equal(agoText(20e3), 'just now');
  assert.equal(agoText(3 * 60e3 + 5e3), '3 min ago');
  assert.equal(agoText(2 * 3600e3 + 1), '2 h ago');
  assert.equal(agoText(30 * 3600e3), 'yesterday');
  assert.equal(agoText(5 * 864e5), '5 days ago');
  assert.equal(agoText(-5), 'just now');
});

// Titles as they really come (#1621): said with sayTitle in the line, and in the sayAloud form in the timing log
const SAID_TITLES = [
  ['50/50 lead monitor (Ads + Search)', 'done', '50 50 lead monitor Ads + Search is done.'],
  ['Personal inbox cleanup + brief (Gmail + example.com)', 'done', 'Personal inbox cleanup + brief Gmail + example.com is done.'],
  ['Autopilot menu fix (#1617)', 'merge', 'Autopilot menu fix sixteen seventeen wants to merge sixteen nineteen.'],
  ['AI apps issue triage employee', 'question', 'A-I apps issue triage employee has a question.'],
  ['Retire old URLs check', 'done', 'Retire old U-R-Ls check is done.'],
];
test('shownLine: the live band line drops the desk and the title as spokenLines says them (#1621)', () => {
  for (const [title, why] of SAID_TITLES) {
    const r = spokenLines([{ id: 'a', title, desk: 'd1', why, pr: why === 'merge' ? 1619 : null }], { level: 'done', now: 1e6, fixes: true, desks: { d1: 'Acme', d2: 'Other' } });
    const line = plainText(r.parts), shown = shownLine(line, { title, desks: ['Acme', 'Other'] });
    assert.ok(line.startsWith('Acme desk: '), line);
    assert.equal(shown.titled, true, line);
    assert.match(shown.rest, /^(is done|wants to merge|has a question)/, line);
  }
});
test('shownLine: Earlier rows drop the desk and the title in the timing log’s spoken form (#1621)', () => {
  for (const [title, , said] of SAID_TITLES) {
    const shown = shownLine(`Acme desk. ${said}`, { title, desks: ['Acme'] });
    assert.equal(shown.titled, true, said);
    assert.equal(shown.rest, said.slice(said.search(/ (is done|wants to merge|has a question)/) + 1));
    assert.equal(bandLine(said, title).rest, shown.rest, 'talk.mjs bandLine, with one desk (no desk name said)');
  }
  assert.equal(shownLine('Acme desk. Autopilot menu fix wants to merge.', { title: 'Autopilot menu fix (#1617)', desks: ['Acme'] }).rest, 'wants to merge.', 'a newer row, its title said without the issue number (#1622)');
  assert.deepEqual(shownLine('Acme desk. Retire old URLs checker is done.', { title: 'Retire old URLs check', desks: ['Acme'] }), { titled: false, rest: 'Retire old URLs checker is done.' }, 'only at a word end');
});

// #1657: the line that sounded most like a person reading it, in Heart, Puck and the Windows voice alike: pauses, not
// punctuation, at the two joins, and the title's (…) read as an aside.
test('a status line: desk, pause, title with its aside, pause, what it carries (#1657)', () => {
  const desks = { acme: 'Acme', docket: 'Docket' };
  const q = { id: 'q', title: 'AI apps issue triage employee (read, monitor)', why: 'question', ask: 'Which label should new bugs get?', desk: 'acme' };
  assert.deepEqual(spokenLines([q], { level: 'needs', now: 1e6, desks, detail: { question: true } }).parts,
    ['Acme desk', P, 'AI apps issue triage employee, read and monitor, has a question', D, 'Which label should new bugs get?']);
  assert.deepEqual(spokenLines([{ ...q, ask: '' }], { level: 'needs', now: 1e6, desks }).parts,
    ['Acme desk', P, 'AI apps issue triage employee, read and monitor, has a question.'], 'title only: the line ends there');
  const m = { id: 'm', title: 'Quote form fix', why: 'merge', pr: 12, prTitle: 'Quote form: keep the draft (#11)', desk: 'docket' };
  assert.deepEqual(spokenLines([m], { level: 'needs', now: 1e6, detail: { merge: true } }).parts, ['Quote form fix wants to merge #12', D, 'Quote form keep the draft.']);
  const open = { id: 'o', title: 'Triage (read, monitor)', why: 'done', head: ['Done.'], rest: [] };
  assert.deepEqual(spokenLines([open], { level: 'replies', now: 1e6, fixes: true }).parts, ['Triage, read and monitor.', 'Done.'], "the open session's title: no comma before its end mark");
  const line = plainText(spokenLines([q], { level: 'needs', now: 1e6, desks, detail: { question: true } }).parts);
  assert.equal(line, 'Acme desk: AI apps issue triage employee, read and monitor, has a question: Which label should new bugs get?');
  assert.deepEqual(shownLine(line, { title: q.title, desks: ['Acme', 'Docket'] }), { titled: true, rest: 'has a question: Which label should new bugs get?' }, 'the talk band');
});

test('what you asked for (#1672): "read <session>", never held back, "summary ready", and "more" a part at a time', () => {
  assert.deepEqual(parse('Read the T3 comparison.'), { kind: 'read', name: 't3 comparison' });
  assert.deepEqual(parse('read me what relay fix said'), { kind: 'read', name: 'relay fix' });
  assert.deepEqual(parse("Read the inbox cleanup's reply."), { kind: 'read', name: 'inbox cleanup' });
  for (const t of ['read', 'Read it.', 'read that again', 'what did it say']) assert.deepEqual(parse(t), { kind: 'read' }, t);
  for (const t of ['read more', 'read the rest']) assert.equal(parse(t).kind, 'more', t);
  for (const t of ['read back', 'read unread', 'read me', 'read it out loud', 'read back full']) assert.equal(parse(t).name, undefined, t);
  assert.equal(route('read relay fix', parse('read relay fix')).via, 'local');
  // a turn you started is never held back: not for its sessions working, an open parent, or the same line before
  const kids = { why: 'done', kidsWorking: 2 };
  assert.equal(holdBack(kids), 'kids');
  assert.equal(holdBack({ ...kids, asked: 'summary' }), '');
  assert.equal(holdBack({ why: 'done', parentOpen: true, asked: 'message' }), '');
  assert.equal(holdBack({ why: 'done', key: 'k', lastSaid: { key: 'k', at: Date.now() }, asked: 'message' }), '');
  assert.equal(holdBack({ why: 'waiting', kidsWorking: 1, needsText: 'nothing', asked: '' }), 'kids', 'a turn you did not start: as before');
  // the words
  assert.equal(readyLine('Compare Docket with T3.'), 'Compare Docket with T3: summary ready.');
  const sum = { id: 'a', title: 'Compare Docket with T3', why: 'done', asked: 'summary', head: [], rest: [] };
  assert.deepEqual(spokenLines([sum], { level: 'needs', fixes: true, now: 1e6 }).parts, ['Compare Docket with T3: summary ready.'], 'viewed, at When something needs me');
  assert.deepEqual(spokenLines([{ ...sum, asked: 'message', head: undefined, outcome: '' }], { level: 'needs', now: 1e6 }).parts, [], 'a message you sent follows the level');
  const read = spokenLines([{ ...sum, head: ['It found three gaps.'], rest: ['More.'] }], { level: 'replies', fixes: true, now: 1e6 });
  assert.deepEqual(read.parts, ['Compare Docket with T3: summary ready.', 'It found three gaps.', 'Say more for the rest.'], 'its reply read: the ready line first');
  // a turn you started that ended while Docket waits for it, or its sessions work, is not done (#1726)
  assert.equal(notDoneYet({ why: 'done', asked: 'message', kidsWorking: 1 }), true);
  assert.equal(notDoneYet({ why: 'done', asked: 'message', kidsWorking: 0 }), false, 'nothing pending: done');
  assert.equal(notDoneYet({ why: 'done', asked: 'summary', kidsWorking: 1 }), false, 'a summary is ready anyway');
  assert.equal(notDoneYet({ why: 'done', asked: '', kidsWorking: 1 }), false, 'a turn you did not start: held back as before');
  assert.equal(notDoneYet({ why: 'merge', asked: 'message', kidsWorking: 1 }), false, 'a merge ask is said');
  assert.equal(laterLine({ waits: ['pull request #1725 checks to finish'], kids: 0 }), 'Docket is waiting for pull request #1725 checks to finish');
  assert.equal(laterLine({ waits: [], kids: 2 }), '2 sessions it started are still working');
  const later = { id: 'c', title: 'Clean view mock', why: 'later', asked: 'message', later: laterLine({ waits: ['pull request #1725 checks to finish'] }), outcome: 'Fixed the check' };
  const lp = spokenLines([later], { level: 'done', fixes: true, now: 1e6 }).parts;
  assert.equal(lp[0], 'Clean view mock is not done yet');
  assert.equal(lp.at(-1), 'Docket is waiting for pull request #1725 checks to finish.');
  assert.ok(!lp.join(' ').includes('is done'), lp.join(' | '));
  // a done line said just before does not quiet it, and it comes first
  const other = { id: 'b', title: 'Relay fix', why: 'question' };
  assert.deepEqual(spokenLines([other, { ...sum, head: undefined }], { level: 'done', now: 1e6, doneAt: 1e6 - 5000 }).parts, ['Compare Docket with T3: summary ready.', 'Relay fix has a question.']);
  // "more": a part at a time, a pause kept with its words
  const rest = Array.from({ length: 10 }, (_, i) => `Paragraph ${i} ${'x'.repeat(200)}`);
  const one = nextPart(rest);
  assert.ok(one.part.length >= 1 && one.part.join('').length <= PART_CHARS && one.part.length + one.left.length === 10);
  assert.deepEqual(nextPart(['x'.repeat(2000), 'y']).part, ['x'.repeat(2000)], 'one long piece alone');
  assert.deepEqual(nextPart(['a'.repeat(690), pause(150), 'b']).part, ['a'.repeat(690), pause(150), 'b'], 'a pause never ends a part');
  assert.deepEqual(nextPart([]), { part: [], left: [] });
});
