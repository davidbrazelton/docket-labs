// Testing AWS profiles and models on Bedrock (#1318), with the aws CLI stubbed. Every profile, account and role is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAwsConfig } from '../connection.mjs';
import { probeBedrock, findOwn, findOtherProfile, modelForms, bareModel, modelMissing, kindOf, failedModel, ownOffer, otherOffer } from '../bedrock-probe.mjs';

const PROFILES = parseAwsConfig(`
[profile widget-reports]
sso_session = widgets
sso_account_id = 111122223333
sso_role_name = ReportsReader
region = us-east-1

[profile widget-builders]
sso_session = widgets
sso_account_id = 111122223333
sso_role_name = BedrockUser
region = us-east-1

[profile old-lab]
sso_session = lab
sso_account_id = 444455556666
region = us-west-2
`);

const DENIED = 'An error occurred (AccessDeniedException) when calling the Converse operation: User: arn:aws:sts::111122223333:assumed-role/ReportsReader/sam is not authorized to perform: bedrock:InvokeModel on resource: arn:aws:bedrock:us-east-1:111122223333:inference-profile/us.anthropic.claude-opus-5-5 because no identity-based policy allows the bedrock:InvokeModel action';
const EXPIRED = 'Error loading SSO Token: Token for lab does not exist';
const NO_MODEL = 'An error occurred (ValidationException) when calling the Converse operation: The provided model identifier is invalid.';

// A stub aws: signedIn[profile] for sts, works(profile, modelId) for the Bedrock request; records every call.
function stubAws({ signedOut = [], works = () => false, denied = () => true }) {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    const profile = args[args.indexOf('--profile') + 1];
    if (args[0] === 'sts') return signedOut.includes(profile) ? { code: 255, out: '', err: EXPIRED } : { code: 0, out: '{"Account":"111122223333"}', err: '' };
    if (signedOut.includes(profile)) return { code: 255, out: '', err: EXPIRED };
    const id = args[args.indexOf('--model-id') + 1];
    if (works(profile, id)) return { code: 0, out: '{"stopReason":"max_tokens"}', err: '' };
    return { code: 254, out: '', err: denied(profile, id) ? DENIED : NO_MODEL };
  };
  return { run, calls };
}

test('the ID forms of a model: the one given, the region and global inference profiles, the bare ID', () => {
  assert.deepEqual(modelForms('us.anthropic.claude-opus-5-5', 'us-east-1'), ['us.anthropic.claude-opus-5-5', 'global.anthropic.claude-opus-5-5', 'anthropic.claude-opus-5-5']);
  assert.deepEqual(modelForms('claude-sonnet-5-5', 'eu-west-1'), ['eu.anthropic.claude-sonnet-5-5', 'global.anthropic.claude-sonnet-5-5', 'anthropic.claude-sonnet-5-5']);
  assert.deepEqual(modelForms('claude-haiku-5-5', 'ap-southeast-2')[0], 'apac.anthropic.claude-haiku-5-5');
  assert.equal(bareModel('arn:aws:bedrock:us-east-1:111122223333:inference-profile/us.anthropic.claude-opus-5-5'), 'anthropic.claude-opus-5-5');
  assert.equal(bareModel('claude-opus-5-5[1m]'), 'anthropic.claude-opus-5-5');
});

test('what AWS answered: ok, denied, signed out, no such model', () => {
  assert.equal(kindOf({ code: 0, out: '{}' }), 'ok');
  assert.equal(kindOf({ code: 254, err: DENIED }), 'denied');
  assert.equal(kindOf({ code: 255, err: EXPIRED }), 'signed-out');
  assert.equal(kindOf({ code: 254, err: NO_MODEL }), 'no-model');
  assert.equal(kindOf({ code: 1, err: 'Could not connect to the endpoint URL' }), 'error');
  assert.equal(kindOf({ code: null, timedOut: true }), 'error');
  assert.ok(modelMissing("There's an issue with the selected model (us.anthropic.claude-opus-5-5). It may not exist or you may not have access to it."));
  assert.ok(!modelMissing(DENIED), 'a denial is a denial, not a missing model');
});

test('a profile that works', async () => {
  const { run, calls } = stubAws({ works: (p) => p === 'widget-builders' });
  const r = await probeBedrock({ profile: 'widget-builders', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', run });
  assert.deepEqual(r, { ok: true, kind: 'ok', detail: 'Profile widget-builders can use us.anthropic.claude-opus-5-5', model: 'us.anthropic.claude-opus-5-5' });
  const invoke = calls.find((a) => a[0] === 'bedrock-runtime');
  assert.equal(JSON.parse(invoke[invoke.indexOf('--body') + 1]).max_tokens, 1, 'one token only');
});

test('a profile that is denied', async () => {
  const { run } = stubAws({});
  const r = await probeBedrock({ profile: 'widget-reports', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', run });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'denied');
  assert.match(r.detail, /not authorized/);
});

test('a profile that is signed out is skipped: no Bedrock request, no sign-in', async () => {
  const { run, calls } = stubAws({ signedOut: ['old-lab'] });
  const r = await probeBedrock({ profile: 'old-lab', model: 'claude-opus-5-5', region: 'us-west-2', run });
  assert.equal(r.kind, 'signed-out');
  assert.deepEqual(calls.map((a) => a[0]), ['sts']);
  assert.ok(!calls.flat().some((a) => /login/.test(a)), 'never asks for a sign-in');
});

test('a model ID that works only with another prefix', async () => {
  const { run } = stubAws({ works: (p, id) => id.startsWith('global.'), denied: () => false });
  const r = await probeBedrock({ profile: 'widget-builders', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', run });
  assert.equal(r.ok, true);
  assert.equal(r.model, 'global.anthropic.claude-opus-5-5');
});

const profileOf = (args) => args[args.indexOf('--profile') + 1];

test('findOwn tests the desk profile only: never another profile', async () => {
  const { run, calls } = stubAws({ works: (p) => p === 'widget-builders' });
  const r = await findOwn({ current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', others: ['claude-sonnet-5-5'], run });
  assert.equal(r.model, null);
  assert.equal(r.own.kind, 'denied');
  assert.deepEqual([...new Set(calls.map(profileOf))], ['widget-reports']);
});

test('findOwn finds another model the desk profile can use', async () => {
  const { run } = stubAws({ works: (p, id) => p === 'widget-reports' && id.includes('sonnet') });
  const r = await findOwn({ current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', others: ['claude-opus-5-5', 'claude-sonnet-5-5'], run });
  assert.equal(r.model, 'us.anthropic.claude-sonnet-5-5');
});

test('findOwn finds the other ID form on the desk profile itself', async () => {
  const { run } = stubAws({ works: (p, id) => id.startsWith('global.'), denied: () => false });
  const r = await findOwn({ current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', run });
  assert.equal(r.model, 'global.anthropic.claude-opus-5-5');
});

test('findOtherProfile tests the other profiles, skipping one signed out, and keeps the ID form that worked', async () => {
  const { run, calls } = stubAws({ signedOut: ['old-lab'], works: (p, id) => p === 'widget-builders' && id.startsWith('global.') });
  const r = await findOtherProfile({ profiles: PROFILES, current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5', region: 'us-east-1', run });
  assert.deepEqual(r.profile, { name: 'widget-builders', model: 'global.anthropic.claude-opus-5-5' });
  assert.equal(r.tested['old-lab'].kind, 'signed-out');
  assert.ok(!calls.some((a) => profileOf(a) === 'widget-reports'), 'the desk profile is not tested again');
  assert.ok(!calls.some((a) => a[0] === 'bedrock-runtime' && profileOf(a) === 'old-lab'), 'no Bedrock request from a profile not signed in');
});

test('findOtherProfile tests a few at a time', async () => {
  let now = 0, most = 0;
  const run = async () => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 5)); now--; return { code: 254, out: '', err: DENIED }; };
  const many = Array.from({ length: 8 }, (_, i) => ({ name: `lab-${i}` }));
  await findOtherProfile({ profiles: many, current: 'lab-0', model: 'claude-opus-5-5', region: 'us-east-1', run, limit: 3 });
  assert.ok(most <= 3, `ran ${most} at once`);
});

test('the own-profile card: a model to use, an offer to test the others, or nothing to test', () => {
  assert.equal(failedModel(DENIED), 'us.anthropic.claude-opus-5-5');
  assert.equal(failedModel('Something else', 'claude-opus-5-5'), 'claude-opus-5-5');
  const at = { current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5' };
  const m = ownOffer({ model: 'us.anthropic.claude-sonnet-5-5' }, { ...at, others: 2 });
  assert.equal(m.model, 'us.anthropic.claude-sonnet-5-5');
  assert.match(m.text, /can use `us.anthropic.claude-sonnet-5-5` but not/);
  const ask = ownOffer({ model: null }, { ...at, others: 2 });
  assert.equal(ask.askOthers, 2);
  assert.ok(!ask.model);
  assert.match(ask.text, /one small Bedrock request from each of the 2 other profiles/);
  const alone = ownOffer({ model: null }, { ...at, others: 0 });
  assert.ok(!alone.askOthers && !alone.model);
  assert.match(alone.text, /no other AWS profile is set up/);
  assert.ok(!ownOffer({ model: at.model }, { ...at, others: 2 }).model, 'works now: nothing to switch');
});

test('the other-profile card carries the model form that worked when it differs', () => {
  const at = { current: 'widget-reports', model: 'us.anthropic.claude-opus-5-5' };
  const same = otherOffer({ profile: { name: 'widget-builders', model: 'us.anthropic.claude-opus-5-5' } }, at);
  assert.deepEqual([same.profile, same.model], ['widget-builders', undefined]);
  assert.match(same.text, /Switch this desk to `widget-builders`\?$/);
  const form = otherOffer({ profile: { name: 'widget-builders', model: 'global.anthropic.claude-opus-5-5' } }, at);
  assert.deepEqual([form.profile, form.model], ['widget-builders', 'global.anthropic.claude-opus-5-5']);
  assert.match(form.text, /and this session to `global.anthropic.claude-opus-5-5`\?/);
  assert.match(otherOffer({ profile: null, tested: { 'widget-builders': { kind: 'denied' } } }, at).text, /None of the AWS profiles signed in/);
  assert.match(otherOffer({ profile: null, tested: { 'old-lab': { kind: 'signed-out' } } }, at).text, /None of the other AWS profiles on this computer is signed in/);
});
