// Cloud agents (#1399, step 3): the desk's API key store, what Docket sends for an agent, its environment and its
// schedule, how its rules become the toolset's permission policy, how a run's events read as a session's messages,
// its budget and its cost rows. The API itself is not called here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyStore, cleanKey, keyProblem, cleanCloud, toolsetFor, policyLine, agentBody, envBody, runBudget, deploymentBody, outsideAgent, readEvent, usageOf, addCost, API_BILLED, newFiles, safeName, cloudSystem, OUTPUTS, CLOUD_MODELS } from '../cloud-agents.mjs';
import { cleanAgent, DEFAULT_AGENT_RULES } from '../agents.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rules = (kinds = {}, stops = {}) => ({ kinds: { ...DEFAULT_AGENT_RULES.kinds, ...kinds }, stops: { ...DEFAULT_AGENT_RULES.stops, ...stops } });
const policy = (t, name) => t.configs.find((c) => c.name === name);

test('the key is kept in one file on this computer, per desk, and checked for shape only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-keys-'));
  try {
    const k = keyStore(path.join(dir, 'cloud-keys.json'));
    assert.equal(k.has('acme'), false);
    k.set('acme', 'sk-ant-api03-' + 'x'.repeat(40));
    assert.equal(k.get('acme').startsWith('sk-ant-'), true);
    assert.equal(k.has('globex'), false);
    k.remove('acme');
    assert.equal(k.has('acme'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => cleanKey(''), /Paste/);
  assert.throws(() => cleanKey('hello there'), /does not look like/);
  assert.throws(() => cleanKey('sk-ant-admin01-' + 'x'.repeat(40)), /Admin key/);
  assert.equal(cleanKey('  sk-ant-api03-' + 'y'.repeat(40) + '\n'), 'sk-ant-api03-' + 'y'.repeat(40));
  assert.match(keyProblem({ status: 401 }), /turned this key down \(401\)/);
  assert.match(keyProblem({ status: 403 }), /no access to Managed Agents \(403\)/);
  assert.match(keyProblem(new Error('getaddrinfo ENOTFOUND')), /Could not reach/);
});

test('a cloud agent has no folder, brand or gear, and its cloud setup is checked', () => {
  const desk = { id: 'acme', brands: ['claude'], gears: { claude: ['opus'] } };
  const a = cleanAgent({ runsOn: 'cloud', name: 'Report writer', role: 'Write the weekly report.', folder: 'C:/x', brand: 'nope' }, { desk, id: 'ag_1' });
  assert.equal(a.runsOn, 'cloud');
  assert.equal(a.folder, undefined); assert.equal(a.brand, undefined);
  const again = cleanAgent({ runsOn: 'here', name: 'Report writer 2' }, { was: a, desk });
  assert.equal(again.runsOn, 'cloud', 'where it runs is set when it is added');
  const c = cleanCloud({ model: 'claude-sonnet-5-5', web: { search: 1 }, network: 'packages', hosts: 'https://api.example.com/, *.example.org api.example.com', runBudget: '2.5' });
  assert.deepEqual(c, { model: 'claude-sonnet-5-5', web: { search: true, fetch: false }, network: 'packages', hosts: ['api.example.com', '*.example.org'], runBudget: 2.5 });
  assert.equal(cleanCloud({}).model, CLOUD_MODELS[0][0]);
  assert.throws(() => cleanCloud({ model: 'gpt-4' }), /Pick one of the models/);
  assert.throws(() => cleanCloud({ hosts: 'localhost' }), /not a site name/);
  assert.throws(() => cleanCloud({ hosts: '10.0.0.1' }), /not a site name/);
  assert.throws(() => cleanCloud({ runBudget: 0 }), /limit per run/);
  assert.equal(cleanCloud({ runBudget: '' }, { runBudget: 3 }).runBudget, undefined, 'blank clears it');
});

test('its rules become the permission policy: reading never asks, the shell and the web only at Allow past every hard stop', () => {
  const safe = toolsetFor(rules());
  assert.equal(safe.type, 'agent_toolset_20260401');
  assert.equal(safe.default_config.enabled, false, 'only the tools named are on');
  for (const n of ['read', 'glob', 'grep']) assert.equal(policy(safe, n).permission_policy.type, 'always_allow');
  for (const n of ['write', 'edit', 'bash']) assert.equal(policy(safe, n).permission_policy.type, 'always_ask');
  assert.equal(policy(safe, 'web_search').enabled, false); assert.equal(policy(safe, 'web_fetch').enabled, false);
  const go = toolsetFor(rules({ permission: 'allow' }), { search: true });
  assert.equal(policy(go, 'write').permission_policy.type, 'always_allow');
  assert.equal(policy(go, 'bash').permission_policy.type, 'always_ask', 'a hard stop not allowed keeps the shell asking');
  assert.equal(policy(go, 'web_search').permission_policy.type, 'always_ask');
  const outside = toolsetFor(rules({ permission: 'allow' }, { outside: 'allow' }), { search: true, fetch: true });
  assert.equal(policy(outside, 'web_fetch').permission_policy.type, 'always_allow');
  const all = toolsetFor(rules({ permission: 'allow' }, Object.fromEntries(Object.keys(DEFAULT_AGENT_RULES.stops).map((k) => [k, 'allow']))));
  assert.equal(policy(all, 'bash').permission_policy.type, 'always_allow');
  assert.match(policyLine(rules()), /^Runs without asking: read, glob, grep\. Waits for an answer: write, edit, bash\.$/);
});

test('what Docket sends: the agent, its environment and its schedule', () => {
  const a = { id: 'ag_1', desk: 'acme', name: 'Report writer', role: 'Write the weekly report.', model: 'claude-opus-5-5', rules: rules(), web: {}, network: 'closed', hosts: ['api.example.com'], cloud: { agentId: 'agent_1', envId: 'env_1' } };
  const b = agentBody(a, 'Acme');
  assert.deepEqual(b.model, { id: 'claude-opus-5-5' });
  assert.equal(b.metadata.docket_agent, 'ag_1');
  assert.match(b.system, /^Write the weekly report\./);
  assert.ok(b.system.includes(OUTPUTS), 'told where the files the person gets go');
  assert.equal(b.tools.length, 1);
  assert.deepEqual(envBody(a).config, { type: 'cloud', networking: { type: 'limited', allowed_hosts: ['api.example.com'] } });
  assert.deepEqual(envBody({ ...a, network: 'packages', hosts: [] }).config.networking, { type: 'limited', allow_package_managers: true });
  assert.deepEqual(envBody({ ...a, network: 'open' }).config.networking, { type: 'unrestricted' });
  const d = deploymentBody(a, { cron: '0 9 * * 1-5', task: 'Write it.', timezone: 'America/Chicago', budget: null });
  assert.equal(d.agent, 'agent_1'); assert.equal(d.environment_id, 'env_1');
  assert.deepEqual(d.schedule, { type: 'cron', expression: '0 9 * * 1-5', timezone: 'America/Chicago' });
  assert.deepEqual(d.initial_events, [{ type: 'user.message', content: [{ type: 'text', text: 'Write it.' }] }]);
  assert.equal('budget' in d, false);
  assert.match(cloudSystem(a, 'Acme'), /cannot reach the user's computer/);
  assert.deepEqual(outsideAgent({ id: 'agent_9', name: 'Other', model: { id: 'claude-haiku-5-5' }, version: 3, metadata: {} }), { id: 'agent_9', name: 'Other', model: 'claude-haiku-5-5', version: 3, description: '', archived: false, docket: '' });
});

test("a run's budget is the smaller of its limit per run and what is left of the daily limit", () => {
  assert.deepEqual(runBudget({ perRun: 2, cap: 5, spent: 0 }).budget, { type: 'limit', max_list_cost: { amount: '200', currency: 'USD' } });
  assert.equal(runBudget({ perRun: 2, cap: 5, spent: 4.25 }).budget.max_list_cost.amount, '75');
  assert.equal(runBudget({ cap: 5, spent: 1 }).budget.max_list_cost.amount, '400');
  assert.deepEqual(runBudget({ cap: 5, spent: 4.999 }), { left: 0 });
  assert.equal(runBudget({ cap: Infinity }).budget, null);
});

test("a run's events read as the messages a session shows", () => {
  const sent = new Set(['sevt_sent']);
  assert.deepEqual(readEvent({ id: 'e1', type: 'agent.message', content: [{ type: 'text', text: 'Hi' }] }, { model: 'm' }).msgs[0], { type: 'assistant', message: { id: 'e1', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'Hi' }] } });
  const use = readEvent({ id: 'e2', type: 'agent.tool_use', name: 'bash', input: { command: 'ls' }, evaluated_permission: 'ask' });
  assert.equal(use.msgs[0].message.content[0].name, 'Bash', "the name Docket's chat and hard stops know");
  assert.deepEqual(use.ask, { id: 'e2', name: 'Bash', input: { command: 'ls' } });
  assert.equal(readEvent({ id: 'e3', type: 'agent.tool_use', name: 'read', input: { path: '/a' }, evaluated_permission: 'allow' }).ask, undefined);
  assert.equal(readEvent({ id: 'e3', type: 'agent.tool_use', name: 'read', input: { path: '/a' } }).msgs[0].message.content[0].input.file_path, '/a');
  const res = readEvent({ id: 'e4', type: 'agent.tool_result', tool_use_id: 'e2', content: [{ type: 'text', text: 'a.txt' }], is_error: false });
  assert.deepEqual(res.msgs[0].message.content[0], { type: 'tool_result', tool_use_id: 'e2', content: 'a.txt', is_error: false });
  assert.deepEqual(readEvent({ type: 'session.status_idle', stop_reason: { type: 'end_turn' } }).end, { ok: true });
  assert.equal(readEvent({ type: 'session.status_idle', stop_reason: { type: 'requires_action' } }).status, 'requires_action');
  assert.match(readEvent({ type: 'session.status_idle', stop_reason: { type: 'budget_reached' } }).end.text, /reached its budget/);
  assert.equal(readEvent({ type: 'session.status_terminated' }).terminated, true);
  assert.equal(readEvent({ id: 'sevt_sent', type: 'user.message', content: [{ type: 'text', text: 'x' }] }, { sent }).user, undefined, 'what Docket sent is in the chat already');
  assert.equal(readEvent({ id: 'other', type: 'user.message', content: [{ type: 'text', text: 'Scheduled task' }] }, { sent }).user, 'Scheduled task');
  assert.match(readEvent({ type: 'session.error', error: { message: 'overloaded' } }).note, /overloaded/);
  assert.equal(readEvent({ type: 'span.model_request_start' }).msgs, undefined);
});

test('its cost rows: what each look added, at list price, billed to the API key', () => {
  const u1 = usageOf({ usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10, list_cost: { amount: '12', currency: 'USD' } } });
  assert.equal(u1.dollars, 0.12);
  // A small run the API rounds to $0.00 is priced from its tokens (a real Haiku 5.5 run's usage).
  const small = usageOf({ usage: { active_seconds: 3.242, cache_creation: { ephemeral_5m_input_tokens: 7807 }, cache_read_input_tokens: 7425, input_tokens: 6, list_cost: { amount: '0', currency: 'USD' }, output_tokens: 390 } }, 'claude-haiku-5-5');
  assert.ok(small.dollars > 0.001 && small.dollars < 0.002, `about a tenth of a cent, not $0: ${small.dollars}`);
  let rows = addCost([], { client: 'acme', sessionId: 's1', title: 'Report writer: weekly', model: 'claude-opus-5-5', at: Date.parse('2026-12-08T15:00:00'), now: u1, seen: null, turns: 1 });
  const u2 = usageOf({ list_cost: { amount: '30' }, input_tokens: 300, output_tokens: 70 });
  rows = addCost(rows, { client: 'acme', sessionId: 's1', title: 'Report writer: weekly', model: 'claude-opus-5-5', at: Date.parse('2026-12-08T16:00:00'), now: u2, seen: u1, turns: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Cost, 0.3); assert.equal(rows[0].InputTokens, 300); assert.equal(rows[0].Turns, 2);
  assert.equal(rows[0].BilledProfile, API_BILLED); assert.equal(rows[0].Brand, 'cloud');
  assert.deepEqual(newFiles([{ id: 'f1' }, { id: 'f2', downloadable: false }, { id: 'f3' }], ['f1']).map((f) => f.id), ['f3']);
  assert.equal(safeName('../a:b?.txt'), '__a_b_.txt');
});

test('the app wires cloud runs in, and runner.mjs has nothing for them', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /import Anthropic from '@anthropic-ai\/sdk';/);
  assert.match(server, /if \(s\.engine === 'cloud'\) \{ \/\/ an agent's run on Anthropic's cloud/, 'a cloud run has its own backend, not the runner');
  assert.match(server, /if \(a\.runsOn === 'cloud'\) return launchCloudRun\(a, \{ task, by \}\);/, 'Hand a task and send_to_agent start it');
  assert.match(server, /askPermission\(s, ask\.name, ask\.input, \{ reqId: ask\.id/, 'a waiting tool call is an Allow? card in Waiting on you');
  assert.match(server, /type: 'user\.tool_confirmation', tool_use_id: ask\.id/, 'answered back as its tool confirmation');
  assert.doesNotMatch(server, /logEvent\([^)]*\bkey\b\)/, 'the key is never logged');
  const runner = fs.readFileSync(path.join(ROOT, 'runner.mjs'), 'utf8');
  assert.doesNotMatch(runner, /cloud|Managed Agents|anthropic-ai\/sdk/i);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies['@anthropic-ai/sdk'], 'the Anthropic SDK is a dependency of its own');
});
