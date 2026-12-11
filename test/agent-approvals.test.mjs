// Per-agent approvals (#1597): the hard stops the person may let an agent pass at "Decides, except the hard stops", and
// standing approvals for a step Auto mode turned down (Always for this agent on its Allow? card). Only the person adds
// either: the code refuses a session's update_agent (or any save that is not from the page) that ticks one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASSABLE, cleanPasses, rulesFor, passesOf, agentRuleFor, cleanAgent, newApproval, addApproval, removeApproval, standingFor, standingLine, APPROVALS_MAX, rulesLine } from '../agents.mjs';
import { STOPS, permissionStops } from '../pilot.mjs';
import { sameStep, stepInput, standingNotice, standingHold, holdNotice, askOnceAllows } from '../refusal-fix.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const desk = { id: 'acme', brands: ['claude'], gears: { claude: ['haiku', 'sonnet', 'opus'] } };
const perm = (command, more = {}) => ({ id: 'permission:1', kind: 'permission', tool: 'Bash', input: { command }, ...more });
const level = (passes, item) => agentRuleFor(rulesFor('decide', passes), item).level;

test('push is its own hard stop, apart from merging and pushing to the main branch', () => {
  assert.ok(STOPS.push);
  assert.deepEqual(permissionStops('Bash', { command: 'git push -u origin agent-fix' }), ['push']);
  assert.deepEqual(permissionStops('Bash', { command: 'gh pr create --title Fix --body "Fixes #3"' }), ['push']);
  assert.deepEqual(permissionStops('Bash', { command: 'git push origin master' }).sort(), ['merge', 'push']);
  assert.deepEqual(permissionStops('Bash', { command: 'gh pr merge 12 --squash' }).sort(), ['merge', 'outside']);
  assert.deepEqual(permissionStops('Bash', { command: 'gh issue comment 3 --body hi' }), ['outside']);
  assert.deepEqual(permissionStops('Bash', { command: 'gh pr comment 3 --body hi' }), ['outside'], 'a comment on a pull request is outside, not push');
});

test('only push, merge, delete and outside can be ticked', () => {
  assert.deepEqual(Object.keys(PASSABLE), ['push', 'merge', 'delete', 'outside']);
  assert.deepEqual(cleanPasses(['money', 'secrets', 'signin', 'remote', 'outside', 'push', 'push', 'bogus']), ['push', 'outside']);
  assert.deepEqual(cleanPasses('push'), []);
  const all = rulesFor('decide', ['money', 'secrets', 'signin', 'remote']);
  for (const k of ['money', 'secrets', 'signin', 'remote']) assert.equal(all.stops[k], 'ask', k);
});

test('a coding agent that may push pushes and opens its pull request, and still waits to merge', () => {
  assert.equal(level(['push'], perm('git push -u origin agent-fix')), 'allow');
  assert.equal(level(['push'], perm('gh pr create --fill')), 'allow');
  assert.equal(level(['push'], perm('git push origin main')), 'ask', 'pushing to main is merge too');
  assert.equal(level(['push'], perm('gh pr merge 4 --squash')), 'ask');
  assert.equal(level(['push'], { id: 'merge:x:4', kind: 'merge' }), 'ask', 'its merge ask still waits');
  assert.equal(level(['push', 'merge'], { id: 'merge:x:4', kind: 'merge' }), 'allow', 'merge ticked on its own');
  assert.equal(level([], perm('git push -u origin agent-fix')), 'ask', 'unticked: it waits, as before');
  assert.equal(level(['push'], perm('rm -rf build')), 'ask', 'other stops still wait');
  assert.equal(agentRuleFor(rulesFor('ask', ['push']), perm('git push -u origin x')).level, 'ask', 'ticks hold at decide only');
  assert.match(rulesLine(rulesFor('decide', ['push'])), /including pushing a branch or opening a pull request/);
});

test('the person ticks a stop on the page; any other save that ticks one is refused', () => {
  const made = cleanAgent({ name: 'Coder', autonomy: 'decide', passes: ['push', 'money'] }, { desk, person: true });
  assert.deepEqual(passesOf(made), ['push'], 'money cannot be ticked');
  assert.equal(made.rules.stops.push, 'allow');
  assert.equal(made.rules.stops.merge, 'ask');
  assert.throws(() => cleanAgent({ name: 'Coder', autonomy: 'decide', passes: ['push'] }, { desk }), /Only the user lets an agent pass a hard stop/, 'a new agent from a session');
  assert.throws(() => cleanAgent({ passes: ['push', 'merge'] }, { was: made, desk }), /Only the user.*merging/, 'update_agent adding one');
  assert.throws(() => cleanAgent({ rules: { stops: { merge: 'allow' } }, passes: ['push', 'merge'] }, { was: made, desk }), /Only the user/);
  // rules sent by a session never tick one either: the saved ticks are the agent's own
  assert.deepEqual(passesOf(cleanAgent({ rules: { kinds: { permission: 'allow' }, stops: { outside: 'allow', merge: 'allow' } } }, { was: made, desk })), ['push']);
  assert.deepEqual(passesOf(cleanAgent({ name: 'Coder 2' }, { was: made, desk })), ['push'], 'a change that leaves them out keeps them');
  assert.deepEqual(passesOf(cleanAgent({ passes: [] }, { was: made, desk })), [], 'unticking is anyone\'s');
  assert.deepEqual(passesOf(cleanAgent({ autonomy: 'ask' }, { was: made, desk })), ['push'], 'kept at another level');
  assert.deepEqual(passesOf({ name: 'Old', rules: { kinds: { permission: 'allow' }, stops: { outside: 'allow' } } }), [], 'an agent from before levels passes none');
  assert.deepEqual(passesOf(cleanAgent({ name: 'Sky', runsOn: 'cloud', cap: 5, autonomy: 'decide', passes: ['push'] }, { desk, person: true })), [], 'a cloud agent has none');
});

test('standing approvals are never taken from a saved setup, and are kept across one', () => {
  const was = { ...cleanAgent({ name: 'Coder', autonomy: 'normal' }, { desk, person: true }), approvals: [{ id: 'sa_1', tool: 'Bash', input: { command: 'x' }, cwd: 'C:/w', step: 'x', at: 1, by: 'you' }] };
  for (const person of [false, true]) assert.throws(() => cleanAgent({ approvals: [] }, { was, desk, person }), /added only by the user, with Always for this agent/);
  assert.equal(cleanAgent({ name: 'Renamed' }, { was, desk }).approvals.length, 1);
  assert.deepEqual(cleanAgent({ name: 'New' }, { desk, person: true }).approvals, []);
});

test('exact match only: the same tool, the same input and the same folder', () => {
  const ap = { tool: 'Bash', input: { command: 'npm run deploy:staging', description: 'Deploy to staging' }, cwd: 'C:\\Work\\acme' };
  assert.ok(sameStep(ap, { ...ap }, 'win32'));
  assert.ok(sameStep(ap, { ...ap, input: { command: 'npm run deploy:staging', description: 'Ship it to staging' } }, 'win32'), "a command's description is the session's words, not what runs");
  assert.ok(sameStep(ap, { ...ap, cwd: 'c:/work/ACME/' }, 'win32'), 'a Windows folder, written another way');
  assert.ok(!sameStep({ ...ap, cwd: '/home/a/acme' }, { ...ap, cwd: '/home/a/Acme' }, 'linux'), 'case counts on a Mac or Linux');
  assert.ok(!sameStep(ap, { ...ap, input: { command: 'npm run deploy:staging && rm -rf ~' } }, 'win32'), 'a different command');
  assert.ok(!sameStep(ap, { ...ap, input: { command: 'npm run deploy:prod' } }, 'win32'));
  assert.ok(!sameStep(ap, { ...ap, input: { ...ap.input, run_in_background: true } }, 'win32'), 'any other field counts');
  assert.ok(!sameStep(ap, { ...ap, cwd: 'C:\\Work\\acme\\sub' }, 'win32'), 'a different folder, even one inside');
  assert.ok(!sameStep(ap, { ...ap, tool: 'PowerShell' }, 'win32'), 'a different tool');
  assert.ok(!sameStep(ap, { ...ap, cwd: '' }, 'win32'), 'no folder, no match');
  const mcp = { tool: 'mcp__claude_ai_Slack__slack_send_message', input: { channel: 'C1', text: 'Done', description: 'x' }, cwd: '/w' };
  assert.ok(!sameStep(mcp, { ...mcp, input: { ...mcp.input, description: 'y' } }, 'linux'), "another tool's description is part of what it does");
  assert.deepEqual(stepInput('Bash', { command: 'ls', description: 'list' }), { command: 'ls' });
});

test('adding, finding and removing a standing approval', () => {
  const step = { tool: 'Bash', input: { command: 'npm run deploy:staging' }, cwd: 'C:/Work/acme', step: 'Run a command: npm run deploy:staging' };
  const ap = newApproval(step, { now: Date.UTC(2026, 11, 11), id: 'sa_a' });
  assert.deepEqual({ by: ap.by, at: ap.at, tool: ap.tool }, { by: 'you', at: Date.UTC(2026, 11, 11), tool: 'Bash' });
  let list = addApproval([], ap);
  assert.equal(standingFor(list, { ...step, input: { command: 'npm run deploy:staging', description: 'again' } }, 'win32')?.id, 'sa_a');
  assert.equal(standingFor(list, { ...step, cwd: 'C:/Work/other' }, 'win32'), null, 'another folder gets the card');
  assert.equal(standingFor([], step, 'win32'), null, 'another agent (its own list) gets the card');
  list = addApproval(list, newApproval(step, { id: 'sa_b' }));
  assert.deepEqual(list.map((x) => x.id), ['sa_b'], 'the same step once');
  assert.equal(standingFor(removeApproval(list, 'sa_b'), step, 'win32'), null, 'removed: the next run gets the card again');
  const full = Array.from({ length: APPROVALS_MAX }, (_, i) => newApproval({ ...step, input: { command: `echo ${i}` } }, { id: 'sa_' + i }));
  assert.throws(() => addApproval(full, ap), /standing approvals already/);
  assert.throws(() => newApproval({ ...step, input: { command: 'x'.repeat(30000) } }), /too long/);
  assert.throws(() => newApproval({ ...step, cwd: '' }), /no longer has that step/);
  assert.match(standingLine('Coder', ap), /^Allowed: standing approval for the agent Coder \(approved by you on .*2026\)/);
  assert.match(standingNotice('Bash npm run deploy:staging', 'Coder'), /exactly the same way/);
});

test("a refused step its agent has a standing approval for goes ahead; any other still waits on the person", () => {
  const ap = newApproval({ tool: 'Bash', input: { command: 'npm run deploy:staging' }, cwd: '/w/acme' });
  const item = perm('npm run deploy:staging', { refusedStep: true });
  const rules = rulesFor('decide');
  assert.equal(agentRuleFor(rules, item, { approvals: [ap], cwd: '/w/acme' }).level, 'allow');
  assert.equal(agentRuleFor(rules, item, { approvals: [ap], cwd: '/w/other' }).level, 'ask');
  assert.equal(agentRuleFor(rules, perm('npm run deploy:prod', { refusedStep: true }), { approvals: [ap], cwd: '/w/acme' }).level, 'ask');
  assert.equal(agentRuleFor(rules, item).level, 'ask', 'no approvals: only the user approves it');
});

test("while a standing approval holds a run, only the approved step goes through; any other is turned down, never left waiting", () => {
  const a = { standing: true, approved: true, sent: false, tool: 'Write', step: 'Write staging.env', input: { file_path: 'C:/w/staging.env', content: 'TARGET=staging\n' } };
  assert.equal(standingHold(a, { tool: 'Write', input: { content: 'TARGET=staging\n', file_path: 'C:/w/staging.env' } }), 'allow', 'before its notice arrives too');
  assert.equal(askOnceAllows(a, { tool: 'Write', input: a.input }), false, 'Allow once alone would wait for the notice');
  assert.equal(standingHold(a, { tool: 'Write', input: { ...a.input, content: 'TARGET=production\n' } }), 'hold');
  assert.equal(standingHold(a, { tool: 'Bash', input: { command: 'node deploy.js' } }), 'hold');
  assert.equal(standingHold(a, { tool: 'AskUserQuestion', input: {} }), '', 'a question form is the person\'s, as ever');
  assert.equal(standingHold({ ...a, standing: false }, { tool: 'Bash', input: { command: 'x' } }), '', 'Allow once holds nothing back');
  const sh = { ...a, tool: 'Bash', input: { command: 'npm run deploy', description: 'Deploy' } };
  assert.equal(standingHold(sh, { tool: 'Bash', input: { command: 'npm run deploy', description: 'Retry the deploy' } }), 'allow', 'a retry in other words');
  assert.match(holdNotice('Write staging.env'), /Try that step again now, exactly the same way.*Then try this step again/);
});

test('the app keeps them the person\'s: page-only saves, the card button, and no card for an approved step', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /saveAgent\(String\(b\.client\), b, \{ person: fromPage\(req\) \}\)/, 'only the page ticks a stop');
  assert.match(server, /const fromPage = \(req\) => ALLOWED_ORIGINS\.has\(req\.headers\.origin \|\| ''\)/);
  assert.doesNotMatch(server, /saveAgent\([^)]*person: true/, 'no save says person on its own');
  assert.match(server, /if \(b\.act === 'always'\) \{\s+if \(!fromPage\(req\)\) return json\(res, 403/, 'Always for this agent only from the page');
  assert.match(server, /if \(b\.act === 'always' && !fromPage\(req\)\) return json\(res, 403/, 'also for a session that is not running');
  assert.match(server, /standingAllows\(s, note, tev\)\) \{ \/\* let through: no card \*\/ \}/);
  assert.match(server, /const hold = standingHold\(askOf\(s\), \{ tool: toolName, input \}\);\s+if \(hold === 'hold'\)/, 'other steps are turned down during the hold');
  assert.match(server, /agentRuleFor\(rulesFor\(autonomyOf\(a\), passesOf\(a\)\), it, \{ approvals: a\.approvals/);
  assert.equal((server.match(/addApproval\(/g) || []).length, 1, 'one place adds an approval: the card');
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(page, /data-rcard-act="always"/);
  assert.match(page, /data-ag-approval-rm=/);
  assert.match(page, /data-pass="\$\{k\}"/);
});
