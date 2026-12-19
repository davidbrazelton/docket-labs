// Local agents (#1399, step 2): what an agent is, what its rules let a run do without the person (the autopilot's rule
// model), its daily limit, and what a run is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_KINDS, DEFAULT_AGENT_RULES, cleanAgentRules, agentRuleFor, agentAnswer, cleanAgent, findAgent, agentCap, agentSpent, agentCapWhy, agentState, rulesLine, runRules, runTitle, handedContext, AUTONOMY, rulesFor, autonomyOf, cleanNotes, NOTES_MAX, cleanIcon, agentAbove } from '../agents.mjs';
import { STOPS, CAP_DEFAULT } from '../pilot.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const desk = { id: 'acme', brands: ['claude', 'codex'], gears: { claude: ['haiku', 'sonnet', 'opus'], codex: ['luna', 'sol', 'astra'] } };
const allow = (kinds = {}, stops = {}) => ({ kinds: { ...DEFAULT_AGENT_RULES.kinds, ...kinds }, stops: { ...DEFAULT_AGENT_RULES.stops, ...stops } });
const perm = (command) => ({ id: 'permission:1', kind: 'permission', tool: 'Bash', input: { command } });

test('the default is the safe one: every kind and every hard stop asks', () => {
  assert.deepEqual(Object.values(DEFAULT_AGENT_RULES.kinds), RUN_KINDS.map(() => 'ask'));
  assert.deepEqual(Object.keys(DEFAULT_AGENT_RULES.stops), Object.keys(STOPS));
  assert.ok(Object.values(DEFAULT_AGENT_RULES.stops).every((v) => v === 'ask'));
  assert.deepEqual(cleanAgentRules(undefined), DEFAULT_AGENT_RULES);
  assert.equal(agentRuleFor(undefined, perm('npm test')).level, 'ask');
});

test('cleanAgentRules drops unknown kinds and levels, and suggest asks', () => {
  const r = cleanAgentRules({ kinds: { permission: 'allow', question: 'suggest', offer: 'allow', plan: 'maybe' }, stops: { money: 'allow', nope: 'allow' } });
  assert.equal(r.kinds.permission, 'allow');
  assert.equal(r.kinds.question, 'ask');
  assert.equal(r.kinds.plan, 'ask');
  assert.equal(r.kinds.offer, undefined, 'a kind a run does not answer is left out');
  assert.equal(r.stops.money, 'allow');
  assert.equal(r.stops.nope, undefined);
});

test('allow lets a run go ahead, and a hard stop still asks unless it is allowed too', () => {
  const r = allow({ permission: 'allow' });
  assert.equal(agentRuleFor(r, perm('npm test')).level, 'allow');
  const pushed = agentRuleFor(r, perm('git push origin feature'));
  assert.equal(pushed.level, 'ask');
  assert.match(pushed.why, /hard stop/);
  assert.equal(agentRuleFor(allow({ permission: 'allow' }, { push: 'allow' }), perm('git push origin feature')).level, 'allow');
  assert.equal(agentRuleFor(r, perm('rm -rf build')).level, 'ask', 'deleting is a hard stop');
});

test('kinds a run never answers, and steps Auto mode turned down, stay with the person', () => {
  const all = allow(Object.fromEntries(RUN_KINDS.map((k) => [k, 'allow'])), Object.fromEntries(Object.keys(STOPS).map((k) => [k, 'allow'])));
  assert.equal(agentRuleFor(all, { kind: 'offer', id: 'offer:1' }).level, 'ask');
  assert.equal(agentRuleFor(all, { kind: 'signin', id: 'signin:1' }).level, 'ask');
  assert.equal(agentRuleFor(all, { ...perm('npm test'), refusedStep: true }).level, 'ask');
  assert.equal(agentRuleFor(all, { kind: 'merge', id: 'merge:x:1' }).level, 'allow');
  assert.equal(agentRuleFor(allow({ merge: 'allow' }), { kind: 'merge', id: 'merge:x:1' }).level, 'ask', 'merge is also a hard stop');
});

test('the answer each level gives', () => {
  assert.equal(agentAnswer(perm('x'), 'allow'), 'allow');
  assert.equal(agentAnswer(perm('x'), 'deny'), 'deny');
  assert.equal(agentAnswer(perm('x'), 'ask'), null);
  assert.equal(agentAnswer({ kind: 'question' }, 'allow'), 'decide', 'a form: the run picks for itself');
  assert.equal(agentAnswer({ kind: 'cross' }, 'allow'), 'send');
  assert.equal(agentAnswer({ kind: 'merge' }, 'allow'), 'merge');
  assert.equal(agentAnswer({ kind: 'plan' }, 'allow'), 'allow');
});

test('cleanAgent checks what the page sent and keeps what a change leaves out', () => {
  assert.throws(() => cleanAgent({ role: 'x' }, { desk }), /name/);
  assert.equal(cleanAgent({ name: 'Notes' }, { desk }).role, '', 'the role is optional (#1472)');
  assert.throws(() => cleanAgent({ name: 'Notes', role: 'x', brand: 'grok' }, { desk }), /does not use grok/);
  assert.throws(() => cleanAgent({ name: 'Notes', role: 'x', gear: 'luna' }, { desk }), /not a gear/);
  assert.throws(() => cleanAgent({ name: 'Notes', role: 'x', cap: 5000 }, { desk }), /daily limit/);
  const a = cleanAgent({ name: '  Release notes ', role: 'Write the notes.', brand: 'codex', gear: 'sol', cap: '2.5' }, { desk, id: 'ag_1' });
  assert.equal(a.id, 'ag_1');
  assert.equal(a.desk, 'acme');
  assert.equal(a.name, 'Release notes');
  assert.equal(a.cap, 2.5);
  assert.deepEqual(a.rules, DEFAULT_AGENT_RULES);
  assert.equal(a.autonomy, 'ask', 'a new agent asks');
  assert.equal(a.enabled, true);
  assert.equal(a.handed, true);
  const b = cleanAgent({ role: 'Shorter.', rules: { kinds: { permission: 'allow' } } }, { was: a, desk });
  assert.equal(b.id, 'ag_1');
  assert.equal(b.name, 'Release notes');
  assert.equal(b.brand, 'codex');
  assert.equal(b.role, 'Shorter.');
  assert.equal(b.autonomy, 'decide', 'rules from an older page read as a level');
  assert.equal(b.rules.kinds.permission, 'allow');
  const c = cleanAgent({ enabled: false, autonomy: 'normal', cap: '' }, { was: b, desk });
  assert.equal(c.enabled, false);
  assert.equal(c.autonomy, 'normal');
  assert.equal(c.cap, null, 'an empty limit is none');
  assert.equal(cleanAgent({ name: 'x' }, { was: c, desk }).enabled, false, 'a change that leaves the switch out keeps it');
  assert.equal(b.createdAt, a.createdAt);
  assert.equal(findAgent([a], 'release NOTES'), a);
  assert.equal(findAgent([a], 'ag_1'), a);
  assert.equal(findAgent([a], 'other'), null);
});

test('three levels of deciding on its own, in place of a level per kind (#1472)', () => {
  assert.deepEqual(AUTONOMY, ['ask', 'decide', 'normal']);
  assert.deepEqual(rulesFor('ask'), DEFAULT_AGENT_RULES);
  assert.deepEqual(rulesFor('normal'), DEFAULT_AGENT_RULES, 'like a normal session: Docket answers nothing');
  const d = rulesFor('decide');
  assert.ok(RUN_KINDS.every((k) => d.kinds[k] === 'allow'));
  assert.ok(Object.values(d.stops).every((v) => v === 'ask'), 'the hard stops still ask');
  assert.equal(agentRuleFor(d, perm('npm test')).level, 'allow');
  assert.equal(agentRuleFor(d, perm('git push origin main')).level, 'ask');
  // An agent saved before the levels is read from its rules; a hard stop it allowed asks again.
  assert.equal(autonomyOf({ rules: DEFAULT_AGENT_RULES }), 'ask');
  assert.equal(autonomyOf({ rules: allow({ permission: 'allow' }, { outside: 'allow' }) }), 'decide');
  assert.equal(autonomyOf({ autonomy: 'normal', rules: DEFAULT_AGENT_RULES }), 'normal');
  // A cloud agent has no desk permission mode, so it is never "like a normal session", and it needs a limit.
  const cloud = cleanAgent({ name: 'Triage', runsOn: 'cloud', autonomy: 'normal' }, { desk });
  assert.equal(cloud.autonomy, 'decide');
  assert.throws(() => cleanAgent({ name: 'Triage', runsOn: 'cloud', cap: '' }, { desk }), /needs a daily limit/);
});

test('a daily limit per agent, the way the autopilot has one per desk', () => {
  assert.equal(agentCap({}), CAP_DEFAULT);
  assert.equal(agentCap({ cap: 0 }), 0);
  assert.equal(agentCap({ cap: null }), Infinity, 'none: a schedule made an agent keeps no limit');
  assert.equal(agentCapWhy({ spent: 1000, cap: Infinity, name: 'Notes' }), '');
  const now = new Date(2026, 11, 8, 15).getTime(), yesterday = now - 86400000;
  const spent = agentSpent([{ at: now - 3600000, cost: 1.25 }, { at: now, cost: 0.5 }, { at: yesterday, cost: 9 }], now);
  assert.equal(spent, 1.75);
  assert.equal(agentCapWhy({ spent, cap: 5, name: 'Notes' }), '');
  assert.match(agentCapWhy({ spent: 5, cap: 5, name: 'Notes' }), /^Notes's runs cost \$5\.00 today, which reaches its daily limit of \$5\.00/);
  assert.match(agentCapWhy({ spent: 0, cap: 0, name: 'Notes' }), /daily limit is \$0, so no runs start/);
});

test('its state: waiting on you over working over idle', () => {
  assert.equal(agentState([]), 'idle');
  assert.equal(agentState([{ status: 'idle' }, { status: 'running' }]), 'working');
  assert.equal(agentState([{ status: 'running' }, { status: 'requires_action' }]), 'waiting');
  assert.equal(agentState([{ status: 'idle', waiting: true }]), 'waiting');
});

test('what a run is told: its role as standing instructions, and what its rules let it do', () => {
  const a = { name: 'Release notes', role: 'Write the notes for each release.', rules: DEFAULT_AGENT_RULES };
  const t = runRules(a, 'Acme');
  assert.match(t, /run of the agent "Release notes" on the desk Acme/);
  assert.match(t, /<role>\nWrite the notes for each release\.\n<\/role>/);
  assert.match(t, /waits for them in their Waiting on you list/);
  assert.match(t, /<notes>\n\(No notes yet\.\)\n<\/notes>/, 'its notes, none yet');
  assert.match(t, /mcp__portal__agent_notes/, 'and how to save them');
  const n = runRules({ ...a, autonomy: 'normal' }, 'Acme', { notes: '## Knows\n- the gate code changes monthly' });
  assert.match(n, /<notes>\n## Knows\n- the gate code changes monthly\n<\/notes>/);
  assert.match(n, /works like any session of the desk/);
  assert.doesNotMatch(runRules({ name: 'Plain', role: '' }, 'Acme'), /<role>/, 'no role, no role block');
  assert.doesNotMatch(runRules(a, 'Acme', { cloud: true }), /<notes>/, 'a cloud run cannot save notes here');
  assert.equal(cleanNotes('  a\r\nb  '), 'a\nb');
  assert.throws(() => cleanNotes('x'.repeat(NOTES_MAX + 1)), /under/);
  assert.match(rulesLine(allow({ permission: 'allow', question: 'allow' })), /permission prompts, question forms \(you pick for yourself\), except where a step touches merging/);
  assert.match(rulesLine(allow({ permission: 'allow' }, { outside: 'allow' })), /including sending to an outside service/);
  assert.equal(runTitle(a, '\n  Notes for v2.1\nmore'), 'Release notes: Notes for v2.1');
  assert.match(handedContext(a, 'Acme', { id: 'p1', title: 'Coordinator' }), /handed to it by the session "Coordinator" \(id p1\)/);
  assert.match(handedContext(a, 'Acme', null), /handed to it by the user, from the agent's page/);
});

test('the app wires agents in: their tool, their runs and their rules', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /tool\('send_to_agent',/);
  assert.match(server, /'send_to_agent', 'agent_notes', 'list_agents', 'create_agent', 'update_agent', 'remove_agent', 'suggest_title'/, 'on the allowed tools, as their own cards ask');
  for (const t of ['list_agents', 'create_agent', 'update_agent', 'remove_agent']) assert.match(server, new RegExp(`tool\\('${t}',`), t);
  assert.match(server, /approveCrossing\(s, \{ kind: 'setup'/, 'a change to an agent from a session waits on a Set up agent? card');
  assert.match(server, /function saveAgent\(desk, b, \{ person = false \} = \{\}\) \{\s+const c = checkAgent\(desk, b, \{ person \}\);/, 'the card shows the setup after the same checks saveAgent makes');
  assert.match(server, /ev\?\.k === 'cross' && ev\.kind !== 'setup'/, "neither the autopilot nor an agent's rules answer a Set up agent? card");
  assert.match(server, /approveCrossing\(parent, \{ kind: 'agent'/, 'the first hand-over waits on a Hand to agent? card');
  assert.match(server, /refusalRule\(s\), agentRule\(s\)\]/, "the agent's role is in its runs' instructions");
  assert.match(server, /record: \{ agentId: a\.id/);
  assert.match(server, /'agents\.mjs'[,\]]/, 'a change to agents.mjs restarts the app');
  const runner = fs.readFileSync(path.join(ROOT, 'runner.mjs'), 'utf8');
  assert.doesNotMatch(runner, /agent(Id|s\.mjs)/, 'nothing for agents in the runner');
});

test("an agent's schedule is a scheduler entry marked with it, and runs through the agent", async () => {
  const { createScheduler } = await import('../scheduler.mjs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sched-'));
  const started = [];
  const sch = createScheduler({ file: path.join(dir, 'schedules.json'), clients: [{ id: 'acme', home: dir, folder: dir }], startRun: (r) => { started.push(r); return 'run-1'; }, isRunning: () => false, log: () => {} });
  try {
    const v = sch.add({ id: 'agent-1', client: 'acme', title: 'Release notes', cron: '0 9 * * 1-5', prompt: 'Write the notes.', agentId: 'ag_1' });
    assert.equal(v.agentId, 'ag_1');
    assert.equal(sch.add({ id: 'plain', client: 'acme', title: 'Plain', cron: '0 9 * * *', prompt: 'x' }).agentId, undefined, 'a schedule of its own is as it was');
    assert.equal(sch.runNow('agent-1'), 'run-1');
    assert.equal(started[0].scheduleId, 'agent-1');
    assert.equal(started[0].prompt, 'Write the notes.');
  } finally { sch.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.match(handedContext({ name: 'Release notes' }, 'Acme', { scheduled: true }), /scheduled run of the agent "Release notes" on Acme/);
  assert.match(handedContext({ name: 'Release notes' }, 'Acme', { scheduled: true, job: 'Weekly summary' }), /for its job "Weekly summary"/);
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /if \(agentId\) return startScheduledAgentRun\(agentId, \{ task: prompt, scheduleId, runAt, job: title/, "the scheduler starts an agent's job as its run");
  assert.match(server, /filter\(\(x\) => x\.agentId === id\)\) scheduler\.remove\(s\.id\)/, 'removing the agent removes its scheduled jobs');
});

test("a schedule made an agent keeps its own entry; an agent that is off holds its jobs (#1472)", async () => {
  const { createScheduler } = await import('../scheduler.mjs');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-held-'));
  const started = [], held = new Set();
  const sch = createScheduler({ file: path.join(dir, 'schedules.json'), clients: [{ id: 'acme', home: dir, folder: dir }], startRun: (r) => { started.push(r); return 'run-' + started.length; },
    isRunning: () => false, isHeld: (s) => held.has(s.agentId), log: () => {} });
  try {
    // Due a minute ago, so the next tick starts it.
    sch.add({ id: 'brief', client: 'acme', title: 'Morning brief', cron: '* * * * *', prompt: 'Sum up the day.', lastRunAt: new Date(Date.now() - 3 * 60e3).toISOString() });
    const v = sch.setAgent('brief', 'ag_1');
    assert.equal(v.agentId, 'ag_1');
    assert.equal(v.cron, '* * * * *', 'its when is unchanged');
    assert.equal(sch.detail('brief').prompt, 'Sum up the day.', 'and its task');
    held.add('ag_1');
    await new Promise((r) => setTimeout(r, 5300)); // the first tick, 5 seconds after start
    assert.equal(started.length, 0, 'held while its agent is off');
    assert.equal(sch.runNow('brief'), 'run-1', 'Run now still runs it');
    assert.equal(sch.setAgent('brief', null).agentId, undefined);
  } finally { sch.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Sessions | Schedules & Agents: one tab, one list (#1472)', () => {
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(page, /data-mode="sessions"[^\n]*data-mode="schedules"[^\n]*>Schedules &amp; Agents<span class="badge" id="tabSchedBadge"/, 'two tabs, the unread count on the second');
  assert.doesNotMatch(page, /data-mode="agents"/, 'no Agents tab of its own');
  assert.match(page, /if \(S\.mode === 'schedules'\) return renderScheduleList\(\);/);
  assert.match(page, /setList\(agentRowsHtml\(q, news\) \+ '<div class="group"><span>Schedules<\/span><\/div>'/, 'agents, then schedules');
  assert.match(page, /'<div class="group"><span>From claude\.ai<\/span><\/div>'/, "then the desk's claude.ai routines");
  assert.match(page, /\+ cloudOutsideHtml\(q\)[^\n]*\n\s*\+ watchRowsHtml\(q\)\);/, 'then the watches, last');
  assert.match(page, /<span>Don't disturb<\/span><button class="srun" data-wadd/, 'under Don\'t disturb');
  assert.match(page, /const rows = S\.sched\.filter\(\(s\) => !s\.agentId && /, "an agent's jobs are on its page, not listed as schedules");
  assert.match(page, /const agentEntries = \(\) => \[\.\.\.\(deskPilotOn\(S\.client\) \? \[AUTOPILOT\] : \[\]\)/, 'Autopilot first');
  assert.match(page, /if \(mode === 'agents'\) mode = 'schedules';/, 'the old Agents tab opens the merged one');
});

test('an agent keeps one emoji as its runs\' icon (#1587), and its group through a change of setup (#1589)', () => {
  assert.equal(cleanIcon(''), '');
  assert.equal(cleanIcon(' 🦉 '), '🦉');
  assert.equal(cleanIcon('🧑‍💼'), '🧑‍💼', 'one emoji made of several joined');
  assert.equal(cleanIcon('🇳🇱'), '🇳🇱');
  assert.throws(() => cleanIcon('🦉🦉'), /one emoji/);
  assert.throws(() => cleanIcon('A'), /one emoji/);
  const a = cleanAgent({ name: 'Owl', icon: '🦉' }, { desk });
  assert.equal(a.icon, '🦉');
  assert.equal(cleanAgent({ name: 'Plain' }, { desk }).icon, undefined, 'none set: the page shows the default');
  const was = { ...a, groupId: 'g1' };
  const b = cleanAgent({ role: 'Watches' }, { was, desk });
  assert.equal(b.icon, '🦉', 'left out: kept');
  assert.equal(b.groupId, 'g1', 'the group its runs were moved to is kept');
  assert.equal(cleanAgent({ icon: '' }, { was, desk }).icon, undefined, 'emptied: back to the default');
  assert.equal(cleanAgent({ name: 'X', groupId: 'g9' }, { desk }).groupId, undefined, 'only moving a run sets its group');
});

test('a session under an agent run works for that agent (#1769): its child and grandchild, not an unrelated session', () => {
  const sessions = { run: { agentId: 'ag_1' }, kid: { parentId: 'run' }, grand: { parentId: 'kid' }, other: { parentId: 'top' }, top: {},
    inner: { parentId: 'kid', agentId: 'ag_2' }, innerKid: { parentId: 'inner' }, loopA: { parentId: 'loopB' }, loopB: { parentId: 'loopA' } };
  assert.equal(agentAbove('run', sessions), 'ag_1');
  assert.equal(agentAbove('kid', sessions), 'ag_1');
  assert.equal(agentAbove('grand', sessions), 'ag_1');
  assert.equal(agentAbove('innerKid', sessions), 'ag_2', 'the nearest run decides');
  assert.equal(agentAbove('other', sessions), null);
  assert.equal(agentAbove('loopA', sessions), null, 'a parent loop ends');
  assert.equal(agentAbove('gone', sessions), null);
});
