// Cloud approvals through the rules (#1399, step 4): a cloud agent's tool call that waits for an answer is a permission
// item whose hard stops are read as a cloud sandbox's (pilot.mjs cloudStops). Its agent's own rules come first
// (agents.mjs agentRuleFor), which read it through pilot.mjs ruleFor; what they leave at ask waits for the person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudStops, permissionStops, itemStops, ruleFor, cleanRules, DEFAULT_RULES } from '../pilot.mjs';
import { agentRuleFor, agentAnswer, DEFAULT_AGENT_RULES } from '../agents.mjs';
import { readEvent } from '../cloud-agents.mjs';

const sorted = (a) => [...a].sort();
// The item Docket makes of a Managed Agents event that waits for an answer.
const fromEvent = (ev) => { const { ask } = readEvent({ id: 'sevt_1', evaluated_permission: 'ask', ...ev }); return { kind: 'permission', cloud: true, desk: 'd1', tool: ask.name, input: ask.input }; };
const bash = (command) => fromEvent({ type: 'agent.tool_use', name: 'bash', input: { command } });
const mcp = (server, name, input = {}) => fromEvent({ type: 'agent.mcp_tool_use', mcp_server_name: server, name, input });
const stopsOf = (item) => sorted(itemStops(item));

test('the sandbox tools map onto the names the stops read', () => {
  assert.equal(bash('ls').tool, 'Bash');
  assert.equal(fromEvent({ type: 'agent.tool_use', name: 'write', input: { path: '/mnt/session/outputs/a.md', content: 'x' } }).input.file_path, '/mnt/session/outputs/a.md');
  assert.equal(mcp('gmail', 'send_email').tool, 'mcp__gmail__send_email');
});

test('files in its own sandbox stop nothing, but secrets files do', () => {
  for (const name of ['read', 'write', 'edit']) {
    assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name, input: { path: '/mnt/session/outputs/report.md' } })), [], name);
    assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name, input: { path: '/workspace/.env' } })), ['secrets'], name);
  }
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'write', input: { path: '/home/user/.ssh/id_ed25519' } })), ['secrets']);
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'glob', input: { pattern: '**/*.ts' } })), []);
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'grep', input: { pattern: 'TODO' } })), []);
});

test('its shell is read as a local one, plus what reaches outside from a sandbox', () => {
  assert.deepEqual(stopsOf(bash('ls -la && python3 build.py')), []);
  assert.deepEqual(stopsOf(bash('pip install pandas')), []);
  assert.deepEqual(stopsOf(bash('curl -s https://example.com/data.csv -o data.csv')), []);
  // as a local shell's
  assert.deepEqual(stopsOf(bash('rm -rf build')), ['delete']);
  assert.deepEqual(stopsOf(bash('git push origin main')), ['merge', 'push']);
  assert.deepEqual(stopsOf(bash('gh pr merge 12 --squash')), ['merge', 'outside']);
  assert.deepEqual(stopsOf(bash('curl -X POST https://hooks.example.com/x -d @out.json')), ['outside']);
  assert.deepEqual(stopsOf(bash('cat .env')), ['secrets']);
  assert.deepEqual(stopsOf(bash('stripe charges create --amount 500')), ['money']);
  // from a sandbox
  for (const cmd of ['ssh deploy@example.com uptime', 'echo hi | mail -s "Report" ops@example.com', 'sendmail -t < msg.txt', 'rsync -a out/ host.example.com:/srv/',
    'aws s3 cp out.csv s3://bucket/', 'gcloud storage cp a gs://b', 'kubectl apply -f x.yaml', 'docker push example/app', 'twine upload dist/*',
    'python3 -c "import requests; requests.post(\'https://x.example\', json=d)"', 'node -e "fetch(u, { method: \'POST\', body })"', 'python3 send.py  # uses smtplib',
    'wget --post-data "a=1" https://x.example']) assert.ok(itemStops(bash(cmd)).includes('outside'), cmd);
  for (const cmd of ['printenv', 'env', 'env | sort', 'echo $GITHUB_TOKEN', 'echo ${OPENAI_API_KEY}', 'cat /proc/self/environ']) assert.ok(itemStops(bash(cmd)).includes('secrets'), cmd);
  assert.deepEqual(stopsOf(bash('envsubst < a > b')), []);
});

test('the web tools: reading the web stops nothing, sending to it is outside', () => {
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'web_search', input: { query: 'release notes' } })), []);
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'web_fetch', input: { url: 'https://example.com' } })), []);
  assert.deepEqual(stopsOf({ kind: 'permission', cloud: true, tool: 'WebFetch', input: { url: 'https://example.com', method: 'POST' } }), ['outside']);
});

test('connected services: mail, chat and other sends are outside; reads stop nothing; the rest wait', () => {
  assert.deepEqual(stopsOf(mcp('gmail', 'send_email', { to: 'a@example.com' })), ['outside']);
  assert.deepEqual(stopsOf(mcp('gmail', 'create_draft')), ['outside']);
  assert.deepEqual(stopsOf(mcp('slack', 'slack_send_message', { channel: 'C1', text: 'hi' })), ['outside']);
  assert.deepEqual(stopsOf(mcp('slack', 'postMessage')), ['outside']);
  assert.deepEqual(stopsOf(mcp('github', 'merge_pull_request')), ['merge']);
  assert.deepEqual(stopsOf(mcp('drive', 'delete_file')), ['delete']);
  assert.deepEqual(stopsOf(mcp('stripe', 'create_refund')), ['money', 'outside']);
  assert.deepEqual(stopsOf(mcp('vault', 'get_secret')), ['secrets']);
  assert.deepEqual(stopsOf(mcp('okta', 'login')), ['signin']);
  // reads
  for (const n of ['search_threads', 'get_message', 'slack_read_channel', 'listIssues', 'list_comments', 'fetch', 'query']) assert.deepEqual(stopsOf(mcp('svc', n)), [], n);
  // a name that does not say it only reads
  for (const n of ['run', 'execute', 'do_thing', 'archive_thread', 'sync', 'get_and_send_report', 'get_then_post']) assert.deepEqual(stopsOf(mcp('svc', n)), ['outside'], n);
  // a server named like Docket's own is still an outside service in the cloud
  assert.deepEqual(stopsOf(mcp('portal', 'start_session')), ['outside']);
  assert.deepEqual(stopsOf(mcp('playwright', 'browser_click')), ['outside']);
  // a secrets file handed to a service
  assert.deepEqual(stopsOf(mcp('drive', 'get_file', { path: '/workspace/.env' })), ['secrets']);
});

test('a tool Docket does not know counts as sending outside', () => {
  assert.deepEqual(stopsOf(fromEvent({ type: 'agent.tool_use', name: 'computer', input: { action: 'click' } })), ['outside']);
  assert.deepEqual(cloudStops('', {}), ['outside']);
  assert.deepEqual(cloudStops('SomethingNew', { x: 1 }), ['outside']);
});

test('local items read as before', () => {
  const local = (tool, input) => itemStops({ kind: 'permission', tool, input });
  assert.deepEqual(local('mcp__portal__start_session', {}), permissionStops('mcp__portal__start_session', {}));
  assert.deepEqual(local('mcp__portal__start_session', {}), []);
  assert.deepEqual(local('mcp__svc__run', {}), []); // unknown local service tools are not pulled back
  assert.deepEqual(local('SomethingNew', {}), []);
  assert.deepEqual(local('Bash', { command: 'printenv' }), []);
  assert.deepEqual(local('Bash', { command: 'ssh host uptime' }), []);
});

// ---------- the rule decisions ----------
const agent = (kinds = {}, stops = {}) => ({ kinds: { ...DEFAULT_AGENT_RULES.kinds, ...kinds }, stops: { ...DEFAULT_AGENT_RULES.stops, ...stops } });

test("the agent's own rules come first: allow and deny answer, ask leaves it for the person", () => {
  const ls = bash('ls'), mail = mcp('gmail', 'send_email');
  assert.equal(agentAnswer(ls, agentRuleFor(agent({ permission: 'allow' }), ls).level), 'allow');
  assert.equal(agentAnswer(ls, agentRuleFor(agent(), ls).level), null); // its default asks
  // a hard stop its rules do not allow keeps the call at ask, even with prompts allowed
  assert.equal(agentAnswer(mail, agentRuleFor(agent({ permission: 'allow' }), mail).level), null);
  assert.equal(agentAnswer(mail, agentRuleFor(agent({ permission: 'allow' }, { outside: 'allow' }), mail).level), 'allow');
  assert.equal(agentAnswer(mail, agentRuleFor(agent({ permission: 'allow' }, { outside: 'deny' }), mail).level), 'deny');
  // an unknown tool waits as outside
  const odd = cloudStops('Mystery', {});
  assert.deepEqual(odd, ['outside']);
  assert.equal(agentRuleFor(agent({ permission: 'allow' }), { kind: 'permission', cloud: true, tool: 'Mystery', input: {} }).level, 'ask');
});

test('the rules model reads a cloud call through its stops: a stop not named allow keeps it with the person', () => {
  const ls = bash('ls'), push = bash('git push origin main'), mail = mcp('gmail', 'send_email'), odd = { kind: 'permission', cloud: true, desk: 'd1', tool: 'Mystery', input: {} };
  const rules = (stops = {}) => ({ kinds: { ...DEFAULT_RULES.kinds, permission: 'allow' }, stops: { ...DEFAULT_RULES.stops, ...stops }, desks: {} });
  assert.equal(ruleFor(rules(), ls).level, 'allow');
  for (const it of [push, mail, odd]) {
    const r = ruleFor(rules(), it);
    assert.equal(r.level, 'ask', it.tool);
    assert.match(r.why, /^hard stop: /);
  }
  assert.match(ruleFor(rules(), mail).why, /outside service/);
  assert.equal(ruleFor(rules({ outside: 'allow' }), mail).level, 'allow');
  assert.equal(ruleFor(rules({ outside: 'deny' }), mail).level, 'deny');
  assert.equal(ruleFor(cleanRules(rules()), ls).level, 'allow');
  // the same call from a local session is read by its local stops
  assert.equal(ruleFor(rules(), { ...odd, cloud: false }).level, 'allow');
});
