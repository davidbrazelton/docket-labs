// A company's setup page (#1319): reading and checking the setup block, the difference between two versions, and
// that applying a setup that is already there changes nothing. The company is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSetup, findBlock, findSecrets, diffSetups, planSetup, awsConfigWith, awsBlock, claudeMdWith, follow, setupHash, MD_START, MODEL_ENV } from '../company-setup.mjs';

const EXAMPLE = {
  docketSetup: 1,
  name: 'Quillfeather Robotics',
  version: '2026-12-01',
  contact: 'The developer tools team: #dev-tools in chat, or devtools@quillfeather.example',
  claude: {
    aws: { profile: 'quillfeather-claude', region: 'us-west-2', ssoStartUrl: 'https://quillfeather.awsapps.com/start', ssoRegion: 'us-west-2', accountId: '123456789012', roleName: 'ClaudeDeveloper' },
    models: { opus: 'us.anthropic.claude-opus-4-1-20250805-v1:0', sonnet: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', haiku: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' },
  },
  plugins: {
    marketplaces: [{ name: 'quillfeather-tools', source: 'https://git.quillfeather.example/devtools/claude-plugins.git' }],
    install: ['code-review@quillfeather-tools', 'release-notes@quillfeather-tools'],
  },
  rules: {
    claudeMd: 'Quillfeather code goes through pull requests on git.quillfeather.example.\nNever paste customer data into a prompt.',
    allow: ['Bash(npm test:*)', 'Bash(git status)'],
    autoModeAllow: ['Running the build and tests in my repos is fine'],
    trustedFolders: ['~/src'],
  },
  mcpServers: { 'qf-docs': { type: 'http', url: 'https://docs.quillfeather.example/mcp' } },
};
const copy = (o) => JSON.parse(JSON.stringify(o));
const HOME = '/home/pat';
const EMPTY = { desk: { id: 'qf', name: 'Quillfeather', home: '/home/pat/.claude-qf' }, awsConfig: '', claudeMd: '', allow: [], markets: [], installed: [], mcp: {} };

test('the example block reads, as an object, as JSON text, and inside a page', () => {
  const r = parseSetup(EXAMPLE);
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.setup.claude.aws.profile, 'quillfeather-claude');
  assert.deepEqual(r.setup.rules.trustedFolders, ['~/src']);
  assert.deepEqual(parseSetup(JSON.stringify(EXAMPLE)).setup, r.setup);
  const md = `# Claude at Quillfeather\n\nPaste the prompt below.\n\n\`\`\`json\n${JSON.stringify(EXAMPLE, null, 2)}\n\`\`\`\n\nThanks.`;
  assert.deepEqual(parseSetup(md).setup, r.setup);
  const storage = `<p>Setup:</p><ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[${JSON.stringify(EXAMPLE)}]]></ac:plain-text-body></ac:structured-macro>`;
  assert.deepEqual(parseSetup(storage).setup, r.setup);
  const html = `<pre><code>${JSON.stringify(EXAMPLE).replace(/"/g, '&quot;')}</code></pre>`;
  assert.deepEqual(parseSetup(html).setup, r.setup);
});

test('a gateway setup reads too', () => {
  const r = parseSetup({ docketSetup: 1, name: 'Q', version: '3', claude: { gateway: { url: 'https://ai.quillfeather.example/' }, models: { sonnet: 'claude-sonnet' } } });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.setup.claude.gateway.url, 'https://ai.quillfeather.example');
});

test('missing fields are refused, each named', () => {
  const b = copy(EXAMPLE);
  delete b.name; delete b.version; delete b.claude.aws.region;
  const r = parseSetup(b);
  assert.ok(r.error);
  for (const f of ['name is missing', 'version is missing', 'claude.aws.region is missing']) assert.ok(r.errors.includes(f), `${f} in ${r.errors}`);
  assert.match(parseSetup({ name: 'x', version: '1' }).error, /No setup block|docketSetup/);
  assert.match(parseSetup({ docketSetup: 2, name: 'x', version: '1' }).error, /newer Docket/);
  const sso = copy(EXAMPLE); delete sso.claude.aws.roleName;
  assert.match(parseSetup(sso).error, /missing: roleName/);
  assert.match(parseSetup('no block here').error, /No setup block found/);
  assert.match(parseSetup('```json\n{"docketSetup": 1, nope}\n```').error, /not valid JSON/);
});

test('unknown fields are refused, wherever they are', () => {
  const b = copy(EXAMPLE);
  b.colour = 'blue'; b.claude.aws.sessionMinutes = 60; b.rules.hooks = {}; b.mcpServers['qf-docs'].timeout = 5;
  const r = parseSetup(b);
  for (const f of ['colour', 'claude.aws.sessionMinutes', 'rules.hooks', 'mcpServers.qf-docs.timeout']) assert.ok(r.errors.some((e) => e.startsWith(`${f} is not a setup field`)), `${f} in ${r.errors}`);
});

test('bad values are refused', () => {
  const b = copy(EXAMPLE);
  b.claude.aws.accountId = '1234'; b.claude.gateway = { url: 'https://x.example' }; b.plugins.install.push('no-marketplace');
  b.rules.allow.push('rm -rf /'); b.rules.trustedFolders.push('relative/folder'); b.mcpServers.portal = { url: 'https://x.example' };
  const e = parseSetup(b).errors.join('\n');
  for (const re of [/accountId is the 12-digit/, /both aws and gateway/, /plugin@marketplace/, /rules\.allow\[2\]/, /trustedFolders\[1\]/, /mcpServers\.portal/]) assert.match(e, re);
});

test('values that look like secrets are refused', () => {
  const cases = [
    (b) => { b.mcpServers.jira = { command: 'mcp-jira', env: { JIRA_API_TOKEN: 'abc123' } }; },
    (b) => { b.mcpServers['qf-docs'].headers = { Authorization: 'Bearer abcdefabcdefabcdef' }; },
    (b) => { b.contact = 'use key AKIAABCDEFGHIJKLMNOP'; },
    (b) => { b.rules.claudeMd += '\nThe key is sk-ant-api03-abcdefghijklmnopqrstuv'; },
    (b) => { b.plugins.marketplaces[0].source = 'https://pat:hunter22@git.quillfeather.example/x.git'; },
    (b) => { b.mcpServers['qf-docs'].url = 'https://docs.quillfeather.example/mcp?token=0123456789abcdef'; },
    (b) => { b.contact = 'Q8xLm2Vp9RtZ4nKw7HsB3cYd6FgJ1aUe5'; },
    (b) => { b.rules.claudeMd = '-----BEGIN RSA PRIVATE KEY-----\nMIIE'; },
  ];
  for (const change of cases) {
    const b = copy(EXAMPLE); change(b);
    const r = parseSetup(b);
    assert.ok(r.errors?.some((x) => /secret/.test(x)), `${JSON.stringify(b).slice(0, 0)}${change}: ${r.errors}`);
  }
  // Model IDs, account numbers, plain addresses and ${NAME} references are not secrets.
  assert.deepEqual(findSecrets(EXAMPLE), []);
  assert.deepEqual(findSecrets({ mcpServers: { j: { env: { JIRA_API_TOKEN: '${JIRA_API_TOKEN}' } } } }), []);
});

test('findBlock picks the block with docketSetup among several', () => {
  const page = '```json\n{"other": 1}\n```\n\n```\n{"docketSetup": 1, "name": "Q", "version": "1"}\n```';
  assert.equal(findBlock(page).block.name, 'Q');
});

test('the difference between two versions, in plain lines', () => {
  const a = parseSetup(EXAMPLE).setup;
  assert.deepEqual(diffSetups(null, a), []);
  assert.deepEqual(diffSetups(a, a), []);
  const n = copy(EXAMPLE);
  n.version = '2026-12-15';
  n.claude.models.sonnet = 'us.anthropic.claude-sonnet-5-v1:0';
  n.plugins.install = ['code-review@quillfeather-tools', 'incident-kit@quillfeather-tools'];
  n.rules.allow.push('Bash(make lint)');
  n.rules.claudeMd += '\nTag releases with the ticket key.';
  delete n.mcpServers;
  const d = diffSetups(a, parseSetup(n).setup);
  assert.deepEqual(d, [
    'Version: 2026-12-01 → 2026-12-15',
    'Sonnet model ID: us.anthropic.claude-sonnet-4-5-20250929-v1:0 → us.anthropic.claude-sonnet-5-v1:0',
    'New plugin: incident-kit@quillfeather-tools',
    'Plugin no longer listed (left installed): release-notes@quillfeather-tools',
    'CLAUDE.md text changed',
    'New allow rule: Bash(make lint)',
    'MCP server no longer listed (left as it is): qf-docs',
  ]);
  assert.notEqual(setupHash(a), setupHash(parseSetup(n).setup));
  // The same setup with its fields in another order is the same setup.
  const shuffled = Object.fromEntries(Object.entries(copy(EXAMPLE)).reverse());
  assert.equal(setupHash(parseSetup(shuffled).setup), setupHash(a));
});

// What applying does to the desk's state, as Docket does it: the files and fields from next, the plugins and servers added.
const after = (now, plan) => ({ ...now, ...plan.next, markets: [...now.markets, ...plan.markets.map((m) => m.name)], installed: [...now.installed, ...plan.install], mcp: { ...now.mcp, ...plan.mcp } });

test('the first setup lists every change, and applying it twice changes nothing', () => {
  const setup = parseSetup(EXAMPLE).setup;
  const p1 = planSetup(setup, null, EMPTY, { home: HOME });
  assert.deepEqual(p1.changes.map((c) => c.key), ['aws-config', 'connection', 'models', 'trusted', 'auto', 'allow', 'claude-md', 'marketplace', 'plugin', 'plugin', 'mcp']);
  assert.equal(p1.changes[0].detail, awsBlock(setup.claude.aws));
  assert.match(p1.next.awsConfig, /\[profile quillfeather-claude\]\nsso_start_url = https:\/\/quillfeather\.awsapps\.com\/start\n/);
  assert.equal(p1.next.desk.awsProfile, 'quillfeather-claude');
  assert.equal(p1.next.desk.env[MODEL_ENV.sonnet], setup.claude.models.sonnet);
  assert.deepEqual(p1.next.desk.trustedFolders, ['/home/pat/src']);
  const once = after(EMPTY, p1);
  const p2 = planSetup(setup, setup, once, { home: HOME });
  assert.deepEqual(p2.changes, []);
  assert.equal(p2.deskChanged, false);
  assert.deepEqual(after(once, p2), once);
});

test('a new version changes only what changed, and takes out what it dropped but not what the person added', () => {
  const v1 = parseSetup(EXAMPLE).setup;
  const once = after(EMPTY, planSetup(v1, null, EMPTY, { home: HOME }));
  const mine = { ...once, allow: [...once.allow, 'Bash(ls)'], desk: { ...once.desk, autoModeAllow: [...once.desk.autoModeAllow, 'My own rule'] } };
  const n = copy(EXAMPLE);
  n.rules.allow = ['Bash(npm test:*)'];
  n.rules.autoModeAllow = [];
  n.claude.models = { opus: EXAMPLE.claude.models.opus };
  const v2 = parseSetup(n).setup;
  const p = planSetup(v2, v1, mine, { home: HOME });
  assert.deepEqual(p.changes.map((c) => c.key), ['models', 'auto', 'allow']);
  assert.deepEqual(p.next.allow, ['Bash(npm test:*)', 'Bash(ls)']);
  assert.deepEqual(p.next.desk.autoModeAllow, ['My own rule']);
  assert.equal(p.next.desk.env[MODEL_ENV.sonnet], undefined);
  assert.equal(p.next.desk.env[MODEL_ENV.opus], EXAMPLE.claude.models.opus);
  assert.deepEqual(planSetup(v2, v2, after(mine, p), { home: HOME }).changes, []);
});

test('the AWS profile goes in beside the others, and one already there is set in place', () => {
  const aws = parseSetup(EXAMPLE).setup.claude.aws;
  const text = '[default]\r\nregion = eu-west-1\r\n';
  const out = awsConfigWith(text, aws);
  assert.ok(out.startsWith(text.trimEnd() + '\r\n\r\n[profile quillfeather-claude]\r\n'));
  assert.equal(awsConfigWith(out, aws), out);
  const old = '[profile quillfeather-claude]\nsso_start_url=https://quillfeather.awsapps.com/start\nregion = us-east-1\noutput = json\n\n[profile other]\nregion = eu-west-1\n';
  const set = awsConfigWith(old, aws);
  assert.match(set, /sso_start_url=https:\/\/quillfeather\.awsapps\.com\/start\nregion = us-west-2\noutput = json\nsso_region = us-west-2\nsso_account_id = 123456789012\nsso_role_name = ClaudeDeveloper\n\n\[profile other\]/);
  assert.equal(awsConfigWith(set, aws), set);
  // A profile each person sets up themselves: the file is left alone.
  assert.equal(awsConfigWith(text, { profile: 'x', region: 'us-east-1' }), text);
});

test("the company's CLAUDE.md text sits in its own block, replaced in place", () => {
  const mine = '# My notes\n\nBe brief.\n';
  const one = claudeMdWith(mine, 'Rule one.');
  assert.equal(one, `# My notes\n\nBe brief.\n\n${MD_START}\nRule one.\n<!-- company setup (Docket): end -->\n`);
  assert.equal(claudeMdWith(one, 'Rule one.'), one);
  const two = claudeMdWith(one + '\nMore of mine.\n', 'Rule $& two.');
  assert.match(two, /Rule \$& two\.\n<!-- company setup \(Docket\): end -->\n\nMore of mine\./);
  assert.equal(claudeMdWith(one, ''), '# My notes\n\nBe brief.\n\n');
});

test('follow keeps the person\'s own entries', () => {
  assert.deepEqual(follow(['a', 'mine'], ['a', 'b'], ['a', 'old']), ['a', 'mine', 'b']);
  assert.deepEqual(follow(['a', 'old', 'mine'], ['a'], ['a', 'old']), ['a', 'mine']);
  assert.deepEqual(follow(undefined, undefined, undefined), []);
});

test("the docs' example block reads as it is, and is the one these tests use", async () => {
  const fs = await import('node:fs');
  const doc = fs.readFileSync(new URL('../docs/company-setup.md', import.meta.url), 'utf8');
  const r = parseSetup(doc);
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(r.setup, parseSetup(EXAMPLE).setup);
});
