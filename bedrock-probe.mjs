// Which AWS profiles and Claude models work on Amazon Bedrock from this computer, found by testing them (#1318): a
// one-token request per profile and model. Only profiles signed in already are tested, so no test ever asks
// for a sign-in. Nothing here chooses by profile name or changes ~/.aws/config; it only says what a test proved.
//
// run(cmd, args, timeoutMs) -> { code, out, err, timedOut } runs a program (the aws CLI); tests pass a stub.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { awsSignedIn, awsDenied } from './signin-errors.mjs';

// A model Bedrock does not know by that ID, or does not offer in that region, or only through an inference profile
// (another ID form). Claude Code says "There's an issue with the selected model (…). It may not exist or you may not
// have access to it"; AWS says "The provided model identifier is invalid", "Model not found", or "on-demand throughput
// isn't supported".
const NO_MODEL = /model identifier is invalid|resourcenotfoundexception|model not found|issue with the selected model|may not exist or you may not have access|on-demand throughput isn.t supported|inference profile|not available in (this|your) region|model .{0,80} (does not exist|is not supported)/i;
export const modelMissing = (text) => !awsDenied(text) && NO_MODEL.test(text || '');

const PREFIX = /^(us|eu|apac|ap|jp|au|ca|us-gov|global)\./;
// A model as Bedrock names it, without the region prefix: anthropic.claude-…, from a Bedrock ARN, a prefixed ID or a
// plain Claude model name (claude-opus-5-5).
export function bareModel(model) {
  let m = String(model || '').trim();
  const arn = m.match(/^arn:aws[\w-]*:bedrock:[^/]*\/(.+)$/);
  if (arn) m = arn[1];
  m = m.replace(PREFIX, '').replace(/\[1m\]$/i, '');
  return /^claude/i.test(m) ? `anthropic.${m}` : m;
}
// The region prefix Bedrock's cross-region inference profiles use for a region: us-east-1 -> us.
const geoOf = (region) => { const r = String(region || ''); return r.startsWith('us-gov') ? 'us-gov' : r.startsWith('ap-') ? 'apac' : r.split('-')[0] || 'us'; };
// The ID forms to try for one model, the one given first: the region's inference profile (us.), the global one, and
// the bare ID.
export function modelForms(model, region) {
  const bare = bareModel(model);
  if (!bare) return [];
  const given = String(model || '').trim().replace(/\[1m\]$/i, '');
  const first = PREFIX.test(given) || /^anthropic\./.test(given) ? given : null;
  return [...new Set([first, `${geoOf(region)}.${bare}`, `global.${bare}`, bare].filter(Boolean))];
}

export function runAws(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    let out = '', err = '', timedOut = false;
    let proc;
    try { proc = spawn(cmd, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out: '', err: e.message, timedOut }); }
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeout);
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err, timedOut }); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message, timedOut }); });
  });
}

// What one answer from AWS says: 'ok', 'denied', 'signed-out', 'no-model' or 'error'.
export function kindOf(r) {
  if (r.code === 0 && !r.timedOut) return 'ok';
  const text = `${r.err || ''}\n${r.out || ''}`;
  if (awsDenied(text)) return 'denied';
  if (awsSignedIn(r) === false) return 'signed-out';
  if (modelMissing(text)) return 'no-model';
  return 'error';
}
const firstLine = (r) => (r.timedOut ? 'AWS gave no answer in time' : String(r.err || r.out || '').trim().split(/\r?\n/).filter(Boolean).pop() || `aws ended with code ${r.code}`).slice(0, 300);
const regionArgs = (region) => (region ? ['--region', region] : []);

// Whether a profile is signed in already, asked the way the desk check asks (no sign-in is started): true, false, or
// null when AWS did not say.
export async function profileSignedIn({ profile, region, run = runAws, timeout = 20000 }) {
  return awsSignedIn(await run('aws', ['sts', 'get-caller-identity', '--profile', profile, ...regionArgs(region), '--output', 'json'], timeout));
}

// The request: one token, in Claude's own message format. InvokeModel rather than Converse, since the aws CLI had no
// converse command before 2.15 and both need the same permission (bedrock:InvokeModel).
const ONE_TOKEN = JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] });
// Tests one profile with one model: a one-token request for each of the model's ID forms until one works.
// { ok, kind: 'ok'|'denied'|'signed-out'|'no-model'|'error', detail, model }: model is the ID form that worked.
// signedIn: true when the caller has already asked; otherwise it is asked first, and a profile not signed in is not
// tested further. forms: false tries only the model as given.
export async function probeBedrock({ profile, model, region, run = runAws, signedIn, forms = true, timeout = 30000 }) {
  if (signedIn === undefined) signedIn = await profileSignedIn({ profile, region, run });
  if (signedIn === false) return { ok: false, kind: 'signed-out', detail: `Profile ${profile} is not signed in to AWS`, model };
  if (signedIn === null) return { ok: false, kind: 'error', detail: `AWS did not say whether profile ${profile} is signed in`, model };
  let worst = null;
  for (const id of forms ? modelForms(model, region) : [model]) {
    const r = await run('aws', ['bedrock-runtime', 'invoke-model', '--profile', profile, ...regionArgs(region), '--model-id', id,
      '--cli-binary-format', 'raw-in-base64-out', '--body', ONE_TOKEN, os.devNull], timeout);
    const kind = kindOf(r);
    if (kind === 'ok') return { ok: true, kind, detail: `Profile ${profile} can use ${id}`, model: id };
    if (kind === 'signed-out') return { ok: false, kind, detail: firstLine(r), model: id };
    // A denial says more than "no such model" (the model exists, the role may not use it); an error says least.
    const rank = { denied: 2, 'no-model': 1, error: 0 };
    if (!worst || rank[kind] > rank[worst.kind]) worst = { ok: false, kind, detail: firstLine(r), model: id };
  }
  return worst || { ok: false, kind: 'no-model', detail: 'No model to test', model };
}

// Runs fn over items, at most n at a time, keeping their order.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// After a turn was refused on Bedrock, the desk's own profile first: the failed model's other ID forms, then the desk's
// other models (others). It touches no other profile, so it may run by itself. current: the desk's profile; model: the
// model that failed; region: the desk's region (it overrides a profile's own, as in the session).
// { model, own }: model is one the desk's profile can use (null when none), own the probe of the failed model.
export async function findOwn({ current, model, region, others = [], run = runAws }) {
  const own = await probeBedrock({ profile: current, model, region, run });
  if (own.ok) return { model: own.model, own };
  if (own.kind === 'denied' || own.kind === 'no-model') {
    for (const m of others.filter((x) => bareModel(x) !== bareModel(model))) {
      const r = await probeBedrock({ profile: current, model: m, region, run, signedIn: true });
      if (r.ok) return { model: r.model, own };
    }
  }
  return { model: null, own };
}

// The other profiles in ~/.aws/config (parseAwsConfig's list), by name, in the file's order.
export const otherProfiles = (profiles, current) => [...new Set((profiles || []).map((p) => p.name))].filter((n) => n && n !== current);

// The other profiles, tested with the model: only when the person asks. Each signed-in one sends a request its AWS
// account logs (CloudTrail), and a burst of refusals across a company's accounts can look like probing to its security
// team. { profile: { name, model } | null, tested: { [profile]: probe result } }: the first profile, in the file's order,
// that a test proved can use the model, with the ID form that worked.
export async function findOtherProfile({ profiles, current, model, region, run = runAws, limit = 3 }) {
  const names = otherProfiles(profiles, current);
  const regionOf = (name) => region || (profiles || []).find((p) => p.name === name)?.region || '';
  const tested = {};
  await pool(names, limit, async (name) => { tested[name] = await probeBedrock({ profile: name, model, region: regionOf(name), run }); });
  const name = names.find((n) => tested[n].ok);
  return { profile: name ? { name, model: tested[name].model } : null, tested };
}

// The model a refused turn named (in the Bedrock ARN or the "selected model" message), else fallback.
export const failedModel = (text, fallback) => String(text || '').match(/(?:(?:us|eu|apac|ap|jp|au|ca|us-gov|global)\.)?anthropic\.claude[\w.:-]*\w/)?.[0] || fallback || '';

// findOwn's answer in plain words for the card under the error (markdown code spans): { text, model? } with a model to
// switch this session to, or { text, askOthers: n } to offer testing the n other profiles, or { text } alone.
export function ownOffer(r, { current, model, others = 0 }) {
  if (r.model && r.model === model) return {
    text: `A test with this desk's profile \`${current}\` and \`${model}\` works now, so the refusal may have passed. Send your message again.` };
  if (r.model && bareModel(r.model) === bareModel(model)) return { model: r.model,
    text: `This desk's profile \`${current}\` can use this model by its ID \`${r.model}\`, but not as \`${model}\`. Use \`${r.model}\` in this session?` };
  if (r.model) return { model: r.model,
    text: `This desk's profile \`${current}\` can use \`${r.model}\` but not \`${model}\`. Use \`${r.model}\` in this session?` };
  if (!others) return {
    text: `This desk's profile \`${current}\` can't use Claude on Bedrock, and no other AWS profile is set up on this computer. Your company needs to give you access to it.` };
  return { askOthers: others,
    text: `This desk's profile \`${current}\` can't use \`${model}\` or the desk's other Claude models. Another AWS profile on this computer might. ` +
      `Testing sends one small Bedrock request from each of the ${others} other profile${others === 1 ? '' : 's'} that is signed in (one not signed in is skipped); its AWS account logs that request.` };
}

// findOtherProfile's answer: { text, profile, model? }, model when the profile accepts only another ID form of the
// model this session uses (the switch sets it on the session too), or { text } when none works.
export function otherOffer(r, { current, model }) {
  if (r.profile) {
    const also = r.profile.model !== model;
    return { profile: r.profile.name, ...(also ? { model: r.profile.model } : {}),
      text: `Profile \`${r.profile.name}\` can use \`${r.profile.model}\`; profile \`${current}\` (this desk's) can't.` +
        (also ? ` It does not take \`${model}\`, the ID this session uses. Switch this desk to \`${r.profile.name}\`, and this session to \`${r.profile.model}\`?` : ` Switch this desk to \`${r.profile.name}\`?`) };
  }
  const signedIn = Object.values(r.tested || {}).filter((t) => t.kind !== 'signed-out');
  return { text: signedIn.length
    ? 'None of the AWS profiles signed in on this computer can use Claude on Bedrock. Your company needs to give you access to it.'
    : `None of the other AWS profiles on this computer is signed in, so none could be tested, and \`${current}\` can't use Claude on Bedrock.` };
}
