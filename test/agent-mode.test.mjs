// An agent's permission mode (#1851): chosen on its page or by create_agent / update_agent, the mode its runs and every
// session under them start in, whatever the desk's default, including Bypass on a desk where a hook blocked Bypass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanAgent, cleanMode, runMode, MODES, agentAbove } from '../agents.mjs';
import { childSettings, settingsAfterAsk } from '../child-settings.mjs';
import { sessionSettings, deskMode } from '../gears.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const desk = { id: 'acme', brands: ['claude'], gears: { claude: ['haiku', 'sonnet', 'opus'] } };
// The desk's default after a hook blocked Bypass there, with Keep Bypass not set: Auto.
const blocked = deskMode({ brand: 'claude', kept: false });
// What makeSession gives a new session from the settings it is started with.
const started = (asked) => sessionSettings(undefined, asked, false, blocked).permissionMode;

test('the mode is one of Ask, Auto, Bypass or none, and is kept on the agent', () => {
  assert.deepEqual(MODES, ['default', 'auto', 'bypassPermissions']);
  assert.equal(cleanMode(''), '');
  assert.equal(cleanMode(undefined), '');
  assert.equal(cleanMode('bypassPermissions'), 'bypassPermissions');
  assert.throws(() => cleanMode('plan'), /permission mode/);
  assert.throws(() => cleanMode('acceptEdits'), /permission mode/);
  const a = cleanAgent({ name: 'Builder', mode: 'bypassPermissions' }, { desk });
  assert.equal(a.mode, 'bypassPermissions');
  // A change that leaves it out keeps it; '' takes it off.
  assert.equal(cleanAgent({ role: 'builds' }, { was: a, desk }).mode, 'bypassPermissions');
  assert.equal('mode' in cleanAgent({ mode: '' }, { was: a, desk }), false);
  // A cloud agent has no mode of this computer's.
  assert.equal('mode' in cleanAgent({ name: 'C', runsOn: 'cloud', cap: 5, mode: 'auto' }, { desk }), false);
});

test("a session's tools may set it: create_agent and update_agent go through cleanAgent without person", () => {
  for (const m of MODES) assert.equal(cleanAgent({ name: 'X', mode: m }, { desk, person: false }).mode, m);
});

test('no mode chosen: runs start as before (Ask, or the desk mode at Like a normal session)', () => {
  assert.deepEqual(runMode(cleanAgent({ name: 'X' }, { desk })), { permissionMode: 'default' });
  assert.deepEqual(runMode(cleanAgent({ name: 'X', autonomy: 'ask' }, { desk })), { permissionMode: 'default' });
  assert.deepEqual(runMode(cleanAgent({ name: 'X', autonomy: 'normal' }, { desk })), {});
  assert.equal(started(runMode(cleanAgent({ name: 'X', autonomy: 'normal' }, { desk }))), 'auto');
});

test('a run starts in the chosen mode, Bypass included on a desk where a hook blocked Bypass', () => {
  for (const autonomy of ['ask', 'decide', 'normal']) {
    for (const m of MODES) assert.equal(started(runMode(cleanAgent({ name: 'X', autonomy, mode: m }, { desk }))), m, `${autonomy} ${m}`);
  }
  assert.equal(blocked, 'auto');
});

test('the sessions a run starts, and theirs, begin in the agent mode', () => {
  // A build agent's run in Bypass: childSettings drops a Bypass parent's mode, so the agent's mode fills it in.
  const sessions = { run: { agentId: 'ag_build01' }, build: { parentId: 'run' }, sub: { parentId: 'build' } };
  const agents = { ag_build01: { mode: 'bypassPermissions' } };
  const childOf = (parentId, parentSettings, askOnce) => started(childSettings(settingsAfterAsk(parentSettings, askOnce), 'claude', 'claude', agents[agentAbove(parentId, sessions)]?.mode));
  assert.equal(childOf('run', { permissionMode: 'bypassPermissions', model: 'shift' }), 'bypassPermissions');
  assert.equal(childOf('build', { permissionMode: 'bypassPermissions', model: 'shift' }), 'bypassPermissions');
  assert.equal(childOf('sub', { permissionMode: 'bypassPermissions' }), 'bypassPermissions');
  // A run held in Ask for one step (Ask me for this step) goes back to Bypass: its child starts in Bypass too.
  assert.equal(childOf('run', { permissionMode: 'default' }, { back: 'bypassPermissions' }), 'bypassPermissions');
  // A mode the person set on the run by hand, other than Bypass or Plan, is still copied.
  assert.equal(childOf('run', { permissionMode: 'auto' }), 'auto');
  // A run put in Plan: its child does its job in the agent's mode.
  assert.equal(childOf('run', { permissionMode: 'plan' }), 'bypassPermissions');
  // Auto and Ask agents: the run's own mode is copied, the same as the agent's.
  agents.ag_build01.mode = 'auto';
  assert.equal(childOf('build', { permissionMode: 'auto' }), 'auto');
  // No agent above, or no mode chosen: the desk default as before.
  assert.equal(started(childSettings({ permissionMode: 'bypassPermissions' }, 'claude', 'claude', undefined)), 'auto');
  delete agents.ag_build01.mode;
  assert.equal(childOf('build', { permissionMode: 'bypassPermissions' }), 'auto');
});

test('the server starts runs with runMode and passes the agent mode to a child', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  const launch = src.slice(src.indexOf('function launchAgentRun('), src.indexOf('function launchAgentRun(') + 1500);
  assert.match(launch, /const mode = agentRunMode\(a\);[\s\S]*settings: mode/);
  const child = src.slice(src.indexOf('function startChild('), src.indexOf('function startChild(') + 1500);
  assert.match(child, /childSettings\([\s\S]*state\.agents\?\.\[agentAbove\(parent\.id, state\.sessions\)\]\?\.mode\)/);
  assert.match(src, /mode: z\.enum\(\['', \.\.\.AGENT_MODES\]\)/); // create_agent and update_agent take it
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(page, /data-ag-mode=/); // the choice on the agent's setup form
  assert.match(page, /<dt>Permission mode<\/dt>/); // and on its page
  assert.match(page, /mode: d\.mode \|\| ''/); // saved with it
});
