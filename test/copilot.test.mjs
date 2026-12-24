// The copilot (#1609): which items a "Something waits on me" job hands its agent, which picks Docket refuses, the Stop
// window, what a run is told and the overrides its next runs read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanTrigger, triggerWhen } from '../triggers.mjs';
import { ownOrCopilot, waitMatches, newWaits, checkPick, pickStops, refuseAnswer, pickWords, samePick, itemBrief, addOverride, overridesBlock, cleanWindow, windowLine, under, OVERRIDES_MAX, WINDOW_DEFAULT } from '../copilot.mjs';
import { runRules } from '../agents.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const agent = { id: 'ag_cop', name: 'Copilot', desk: 'acme', autonomy: 'decide' };
const job = (more = {}) => cleanTrigger({ kind: 'waits', task: 'Answer what is simple.', ...more }, { id: 'tr_w' });
const form = (questions, more = {}) => ({ id: 'question:r1', kind: 'question', desk: 'acme', session: 's1', title: 'Pricing page', what: questions.map((q) => q.question).join(' / '), questions, ...more });
const q1 = { question: 'Q4: Which layout for the pricing table?', multiSelect: false, options: [{ label: 'Cards (Recommended)', description: 'One card per plan' }, { label: 'Table', description: 'One row per feature' }] };

test('a "Something waits on me" job is checked like the other ⚡ jobs', () => {
  const t = job();
  assert.deepEqual(t, { id: 'tr_w', kind: 'waits', title: '', task: 'Answer what is simple.', enabled: true, desk: '', group: '', folder: '', window: WINDOW_DEFAULT });
  assert.equal(job({ desk: '*', group: 'g1' }).group, '', 'every desk has no group of one desk');
  assert.equal(job({ group: 'g1', window: '45' }).window, 45);
  assert.throws(() => job({ window: 2 }), /5 to 600/);
  assert.throws(() => job({ window: 'soon' }), /5 to 600/);
  assert.throws(() => job({ folder: 'work' }), /full path/);
  assert.throws(() => cleanTrigger({ kind: 'waits', task: 'x' }, { cloud: true }), /cloud agent/);
  assert.equal(cleanTrigger({ window: 30 }, { was: t }).window, 30, 'a change keeps its kind');
  assert.match(triggerWhen(job({ desk: '*', window: 30 })), /^When something waits on you on any desk \(Stop window 30s\)$/);
  assert.equal(cleanWindow(undefined), 20);
});

test('its own runs, sessions under them and any copilot run never hand it anything', () => {
  const sessions = { run: { agentId: 'ag_cop', copilot: true }, child: { parentId: 'run' }, grand: { parentId: 'child' }, other: { agentId: 'ag_other', copilot: true },
    mine: { agentId: 'ag_cop' }, plain: {}, underPlain: { parentId: 'plain' }, loop: { parentId: 'loop2' }, loop2: { parentId: 'loop' } };
  for (const id of ['run', 'child', 'grand', 'other', 'mine']) assert.equal(ownOrCopilot(id, sessions, 'ag_cop'), true, id);
  for (const id of ['plain', 'underPlain', 'loop', 'unknown']) assert.equal(ownOrCopilot(id, sessions, 'ag_cop'), false, id);
  const it = { id: 'question:x', kind: 'question', desk: 'acme' };
  assert.equal(waitMatches(job(), { ...it, session: 'grand' }, { agent, sessions }), false);
  assert.equal(waitMatches(job(), { ...it, session: 'plain' }, { agent, sessions }), true);
});

test('which items a job hands: kind, desk, group and folder', () => {
  const where = { agent, sessions: { s1: {} }, groupOf: (desk, id) => (id === 's1' ? 'g1' : null), cwdOf: () => 'C:\\Work\\Pricing\\site' };
  const it = (kind, more = {}) => ({ id: `${kind}:1`, kind, desk: 'acme', session: 's1', ...more });
  for (const k of ['question', 'permission', 'allow', 'merge']) assert.equal(waitMatches(job(), it(k), where), true, k);
  for (const k of ['offer', 'card', 'handoff', 'signin', 'inbox', 'cross', 'plan', 'numbered', 'remote']) assert.equal(waitMatches(job(), it(k), where), false, k);
  assert.equal(waitMatches(job(), it('question', { session: null }), where), false, 'nothing without a session');
  assert.equal(waitMatches(job(), it('question', { desk: 'other' }), where), false, 'this desk only');
  assert.equal(waitMatches(job({ desk: '*' }), it('question', { desk: 'other' }), where), true, 'every desk');
  assert.equal(waitMatches(job({ group: 'g1' }), it('question'), where), true);
  assert.equal(waitMatches(job({ group: 'g2' }), it('question'), where), false);
  assert.equal(waitMatches(job({ folder: 'c:/work/pricing' }), it('question'), where), true, 'under the folder, any case and slash');
  assert.equal(waitMatches(job({ folder: 'C:\\Work\\Pric' }), it('question'), where), false, 'a folder name that only starts the same is not under it');
  assert.equal(waitMatches({ ...job(), enabled: false }, it('question'), where), false, 'switched off');
  assert.equal(under('', 'C:\\Work'), false);
});

test('the first look only learns; later ones hand what is new, once', () => {
  const a = newWaits(['question:1', 'merge:s:3'], null);
  assert.deepEqual(a.fresh, [], 'what waited before Docket started hands nothing');
  const b = newWaits(['question:1', 'merge:s:3', 'allow:n2'], a.next);
  assert.deepEqual(b.fresh, ['allow:n2']);
  const c = newWaits(['allow:n2'], b.next);
  assert.deepEqual(c.fresh, []);
  assert.deepEqual(newWaits(['question:1'], c.next).fresh, ['question:1'], 'an item that came back is new again');
});

test('a pick is checked against the item', () => {
  assert.deepEqual(checkPick(form([q1]), { choice: 'cards (recommended)' }), { choice: 'answer', answers: { [q1.question]: 'Cards (Recommended)' } });
  assert.throws(() => checkPick(form([q1]), { choice: 'Grid' }), /not an option.*"Cards \(Recommended\)", "Table"/);
  const q2 = { question: 'Q5: Which plans show?', multiSelect: true, options: [{ label: 'Free' }, { label: 'Team' }, { label: 'Business' }] };
  assert.throws(() => checkPick(form([q1, q2]), { choice: 'Table' }), /Give answers/);
  assert.throws(() => checkPick(form([q1, q2]), { answers: { [q1.question]: 'Table' } }), /No answer for "Q5/);
  assert.deepEqual(checkPick(form([q1, q2]), { answers: { [q1.question]: 'Table', [q2.question]: 'free, Team' } }).answers, { [q1.question]: 'Table', [q2.question]: 'Free, Team' });
  assert.throws(() => checkPick(form([q1]), { answers: { [q1.question]: 'Table, Cards (Recommended)' } }), /Table, Cards.*not an option/, 'one option where it takes one');
  const perm = { id: 'permission:p', kind: 'permission' }, allow = { id: 'allow:n', kind: 'allow' }, merge = { id: 'merge:s:3', kind: 'merge' };
  assert.deepEqual(checkPick(perm, { choice: 'Allow' }), { choice: 'allow' });
  assert.throws(() => checkPick(allow, { choice: 'always' }), /allow or deny/);
  assert.deepEqual(checkPick(merge, { choice: 'merge' }), { choice: 'merge' });
  assert.throws(() => checkPick(merge, { choice: 'deny' }), /merge \(or leave\)/);
  assert.deepEqual(checkPick({ kind: 'signin' }, { choice: 'leave' }), { choice: 'leave' }, 'leave is always taken');
  assert.throws(() => checkPick({ kind: 'signin' }, { choice: 'dismiss' }), /does not take answers/);
});

test('what a pick touches: hard stops by the step, the words picked, or the merge', () => {
  const step = (tool, input) => ({ kind: 'permission', tool, input });
  assert.deepEqual(pickStops(step('Bash', { command: 'gh pr merge 146 --squash' }), { choice: 'allow' }), ['merge', 'outside']);
  assert.deepEqual(pickStops(step('Bash', { command: 'npm test' }), { choice: 'allow' }), []);
  assert.deepEqual(pickStops(step('Bash', { command: 'rm -rf build' }), { choice: 'deny' }), [], 'saying no takes no step');
  assert.deepEqual(pickStops({ kind: 'allow' }, { choice: 'allow' }), ['unknown'], 'a step Docket cannot see is never let through');
  assert.deepEqual(pickStops({ kind: 'merge' }, { choice: 'merge' }), ['merge']);
  const del = { question: 'Delete the old pricing branch?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'Not now' }] };
  assert.deepEqual(pickStops(form([del]), checkPick(form([del]), { choice: 'Yes' })), ['delete']);
  assert.deepEqual(pickStops(form([del]), checkPick(form([del]), { choice: 'Not now' })), [], 'holding back reaches nothing');
  const ship = { question: 'How do we ship it?', multiSelect: true, options: [{ label: 'Open a pull request', description: 'push the branch' }, { label: 'Email the client' }, { label: 'Keep it local' }] };
  assert.deepEqual(pickStops(form([ship]), checkPick(form([ship]), { choice: 'Open a pull request, Email the client' })).sort(), ['outside', 'push']);
  assert.deepEqual(pickStops(form([q1]), checkPick(form([q1]), { choice: 'Table' })), [], 'a layout pick is no hard stop');
});

test('Docket refuses a pick from anyone but the run it was handed to, and any hard stop not passed', () => {
  const handed = { run: 'run1' };
  assert.match(refuseAnswer({ run: 'run1', agent: null }), /Only a run of an agent/);
  assert.match(refuseAnswer({ run: 'run1', agent, copilot: false, handed }), /no ⚡ "Something waits on me" job/);
  assert.match(refuseAnswer({ run: 'run2', agent, copilot: true, handed }), /did not hand this item to this run/);
  assert.match(refuseAnswer({ run: 'run1', agent, copilot: true, handed: null }), /did not hand/);
  assert.equal(refuseAnswer({ run: 'run1', agent, copilot: true, handed, stops: [] }), '');
  assert.match(refuseAnswer({ run: 'run1', agent, copilot: true, handed, stops: ['merge'] }), /hard stop.*merging a pull request/);
  assert.equal(refuseAnswer({ run: 'run1', agent, copilot: true, handed, stops: ['merge'], passes: ['merge'] }), '', 'passed on its page');
  assert.match(refuseAnswer({ run: 'run1', agent, copilot: true, handed, stops: ['merge', 'secrets'], passes: ['merge'] }), /passwords, tokens or keys/);
  assert.match(refuseAnswer({ run: 'run1', agent, copilot: true, handed, stops: ['unknown'], passes: ['merge', 'push', 'delete', 'outside'] }), /a step Docket cannot see/);
});

test('the Stop window line, and whether the person agreed', () => {
  assert.equal(windowLine({ agentName: 'Copilot', words: 'Table', until: 10500 }, 0), 'Copilot picks Table in 11s');
  assert.equal(windowLine({ agentName: 'Copilot', words: 'Table', until: 0 }, 5000), 'Copilot picks Table in 0s');
  const pick = checkPick(form([q1]), { choice: 'Table' });
  assert.equal(pickWords(form([q1]), pick), 'Table');
  assert.equal(pickWords({ kind: 'allow' }, { choice: 'allow' }), 'Allow once');
  assert.equal(samePick(pick, { choice: 'answer', answers: { [q1.question]: 'table' } }), true);
  assert.equal(samePick(pick, { choice: 'answer', answers: { [q1.question]: 'Cards (Recommended)' } }), false);
  assert.equal(samePick({ choice: 'allow' }, { choice: 'allow' }), true);
  assert.equal(samePick({ choice: 'merge' }, { choice: 'chat' }), false);
  assert.equal(samePick({ choice: 'allow' }, null), false);
});

test('a run is told the item with its context, and how to answer it', () => {
  const b = itemBrief(form([q1, { question: 'Merge it after?', options: [{ label: 'Yes, merge' }, { label: 'No' }] }]), { deskName: 'Acme', group: 'Website', folder: 'C:\\Work\\site', said: 'Here are two layouts.', turns: ['Built the page.'], window: 30, passes: [] });
  assert.match(b, /Item: question:r1/);
  assert.match(b, /Session: "Pricing page" \(id s1\) on the desk Acme, group "Website", in C:\\Work\\site/);
  assert.match(b, /- Cards \(Recommended\): One card per plan\n/);
  assert.match(b, /- Yes, merge \[hard stop: merge\]/);
  assert.match(b, /- No\n/);
  assert.match(b, /<said>\nHere are two layouts\.\n<\/said>/);
  assert.match(b, /- Built the page\./);
  assert.match(b, /answer_waiting \(item "question:r1"\).*may pass: none.*for 30 seconds/s);
  const step = itemBrief({ id: 'allow:n1', kind: 'allow', session: 's2', title: 'Deploy', what: 'Allow? rm -rf dist', step: 'rm -rf dist', tool: 'Bash', input: { command: 'rm -rf dist' }, why: 'deletes files' });
  assert.match(step, /Why Auto mode stopped it: deletes files/);
  assert.match(step, /reaches the hard stop: delete\./);
});

test('overrides are kept short and read beside its notes', () => {
  let list = [];
  for (let i = 0; i < OVERRIDES_MAX + 3; i++) list = addOverride(list, { at: Date.UTC(2026, 11, 11, 10, i), item: `a question form: Q${i}`, title: 'Pricing', pick: 'Cards', by: i % 2 ? 'stop' : 'person', theirs: i % 2 ? '' : 'Table' });
  assert.equal(list.length, OVERRIDES_MAX);
  assert.equal(list[0].item, 'a question form: Q3', 'the oldest go');
  const block = overridesBlock(list);
  assert.match(block, /## Recent overrides/);
  assert.match(block, /Q12 in "Pricing"\. You picked Cards; the user answered first with Table\./);
  assert.match(block, /Q11 in "Pricing"\. You picked Cards; the user pressed Stop\./);
  assert.equal(overridesBlock([]), '');
  const rules = runRules({ name: 'Copilot', autonomy: 'decide' }, 'Acme', { notes: 'Knows: layouts are the user\'s call.', overrides: block });
  assert.ok(rules.indexOf('## Recent overrides') > rules.indexOf('<notes>'), 'after its notes');
});

test('the server wires the rules in: the look, the tool, the person winning, and the Stop', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(src, /agentWatch\.look = \(\) => \{ agentWatch\.armed = agentRunsLive\(\) \|\| waitJobs\(\)\.length > 0; agentLook\(\); copilotLook\(\); \};/);
  assert.match(src, /tool\('answer_waiting',[\s\S]*?copilotAnswer\(parent, input\)\)/);
  assert.match(src, /'remove_folder_later', 'answer_waiting'\];/, 'it never raises a prompt of its own');
  assert.match(src, /if \(by !== 'copilot'\) copilotPerson\(/, "the person's answer to a form or prompt wins");
  assert.match(src, /copilotPerson\(`question:\$\{ask\.ev\.id\}`, \{ choice: 'chat' \}/, 'and one typed in the chat');
  assert.match(src, /copilotPerson\(`allow:\$\{b\.note\}`/, 'and a click on the Allow? card');
  assert.match(src, /if \(!system && !from\) copilotTyped\(s\.id, text\)/, 'and a message to the session');
  assert.match(src, /record: \{ triggerId: t\.id, \.\.\.\(waits \? \{ copilot: true \} : \{\}\) \}/, 'its runs are marked, so they hand nothing');
  assert.match(src, /p === '\/api\/copilot\/stop'/);
});
