// Tests for update-mode.mjs: why files changed, and when typing holds an update. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { changeReason, updateBranch, gitOut, typingNow, typingHolds, TYPING_QUIET_MS, TYPING_CAP_MS } from '../update-mode.mjs';

test('why files changed: Docket\'s own pull (auto or Update now) vs a change made outside it', () => {
  assert.equal(changeReason({ pulledBy: 'auto', from: 'a', to: 'b' }).short, 'taking in an update (auto)');
  assert.equal(changeReason({ pulledBy: 'now', from: 'a', to: 'b' }).short, 'taking in an update (Update now)');
  const pulled = changeReason({ pulledBy: null, from: '1111111aaaa', to: '2222222bbbb' });
  assert.equal(pulled.short, 'files changed on disk outside an update');
  assert.equal(pulled.moved, true);
  assert.match(pulled.detail, /1111111 → 2222222 without Docket pulling it/);
  const edited = changeReason({ pulledBy: null, from: '1111111', to: '1111111' });
  assert.equal(edited.moved, false);
  assert.match(edited.detail, /without a new git commit/);
  assert.equal(changeReason({ pulledBy: null, from: '', to: '2222222' }).moved, false); // start commit unknown: not claimed as a pull
});

test('typing counts for a minute after the last keystroke the page reported', () => {
  const t = 1_000_000;
  assert.equal(typingNow(t, t), true);
  assert.equal(typingNow(t, t + 59_999), true);
  assert.equal(typingNow(t, t + TYPING_QUIET_MS), false); // a full minute with no keystroke: not typing
  assert.equal(typingNow(t, t + 5 * 60000), false);
  assert.equal(typingNow(0, t), false); // no keystroke yet since the app started
  assert.equal(typingNow(undefined, t), false);
  assert.equal(typingNow(t + 1000, t), false); // a time from the future (clock changed) does not hold anything
  assert.equal(TYPING_QUIET_MS, 60000); // the same minute as TYPING_IDLE in index.html
});

test('typing holds one wait for 15 minutes at most, however long the pings keep coming (#965)', () => {
  const since = 1_000_000;
  assert.equal(typingHolds(since, since, since), true); // typing as the wait begins: held
  assert.equal(typingHolds(since + 14 * 60000, since + 14 * 60000 + 30000, since), true); // a keystroke 30 s ago, 14.5 min in
  assert.equal(typingHolds(since + TYPING_CAP_MS - 1000, since + TYPING_CAP_MS, since), false); // still pinging, but 15 min are up
  assert.equal(typingHolds(since + 3 * 3600000, since + 3 * 3600000, since), false); // the 3-hour hold of #965 cannot happen
  assert.equal(typingHolds(since, since + TYPING_QUIET_MS, since), false); // a minute with no keystroke: not typing, cap or not
  assert.equal(typingHolds(since, since + 1000), true); // no wait going on (the arrow's "busy now"): no cap, only the minute
  assert.equal(typingHolds(0, since, since), false);
  assert.equal(TYPING_CAP_MS, 15 * 60000);
});

test('the page says you are typing only on a keystroke, not on coming back to a draft (#965)', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /addEventListener\('input', \(e\) => \{ if \(e\.isTrusted\) typingOn\(true\); \}\)/);
  assert.match(page, /if \(ping === true && [^\n]*api\('\/api\/typing-now', \{ session: typing\.id \}\)/);
  const resume = page.match(/function typingResume\(\) \{[^\n]*/)[0];
  assert.match(resume, /typingOn\(\)/); // the typing-time clock runs on again, but with no ping
  assert.doesNotMatch(resume, /typingOn\(true\)/);
});

test('acting on a question form or an Allow? card holds an update like typing; a card nobody touches does not (#1679)', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const cards = page.match(/const ANSWER_CARDS = '([^']+)'/)[1];
  for (const c of ['.qform[data-qform]', '.perm[data-perm]', '.rcard[data-rcard]', '.qask']) assert.ok(cards.includes(c), c);
  const now = page.match(/function answeringNow\(\) \{[\s\S]*?\n\}/)[0];
  assert.match(now, /api\('\/api\/typing-now', \{ session: id \}\)/);
  assert.match(now, /now - typing\.pinged < 5000\) return/); // at most every 5 seconds, shared with the keystrokes
  assert.doesNotMatch(now, /typingOn/); // the hold only, not typing time
  // Only a person's click or key in the card: drawing it, or a card waiting untouched, sends nothing.
  assert.match(page, /for \(const t of \['pointerdown', 'keydown'\]\) \$\('events'\)\.addEventListener\(t, \(e\) => \{ if \(e\.isTrusted && e\.target\.closest\?\.\(ANSWER_CARDS\)\) answeringNow\(\); \}\)/);
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  // A waiting question alone still holds nothing: the restart leaves asks out.
  assert.match(server, /function restartHolds\(\) \{[\s\S]*?notQuiet\(quietRows\(\), Date\.now\(\), \{ jobs: appJobs, asks: false \}\)/);
  // The route takes the session in the path too, as a remote desk's computer is asked (remoteTypingNow).
  const route = new RegExp(server.match(/const typingNowAt = req\.method === 'POST' && \/(.+)\/\.exec\(p\);/)[1]);
  assert.equal(route.exec('/api/typing-now')[1], undefined);
  assert.equal(route.exec('/api/sessions/abc-1/typing-now')[1], 'abc-1');
  assert.equal(route.exec('/api/sessions/a/b/typing-now'), null);
});

// A failed git call is not a branch (#1463): server.mjs's run() resolves { code: -1, out: e.message } when git can't
// be started, and a git that ran and refused gives its own code and its error as out.
const run = (cmd, args) => new Promise((resolve) => {
  const p = spawn(cmd, args, { windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => resolve({ code, out })); p.on('error', (e) => resolve({ code: -1, out: e.message }));
});
const noBranchNote = (b) => assert.ok(!b.branch && !/not master|git branch/.test(JSON.stringify(b)), JSON.stringify(b));

test('updateBranch: git that can\'t be started (spawn ENOENT) takes the no-git route, with the error', async () => {
  const missing = () => run('git-not-on-this-computer-1463', ['rev-parse', '--abbrev-ref', 'HEAD']);
  assert.equal((await missing()).code, -1);
  let looked = 0;
  const b = await updateBranch(missing, () => { looked++; return { ok: false }; });
  assert.equal(looked, 1, 'it looks for a Git again');
  assert.match(b.noGit, /Git could not be run \(spawn git-not-on-this-computer-1463 ENOENT\)/);
  noBranchNote(b);
});

test('updateBranch: git exiting non-zero is never the branch', async () => {
  const refused = { code: 128, out: "fatal: detected dubious ownership in repository at 'C:/Work/acme'\n" };
  const gone = await updateBranch(async () => refused, () => ({ ok: false }));
  assert.match(gone.noGit, /Git could not be run \(fatal: detected dubious ownership/); noBranchNote(gone);
  // A Git is still found, but reading the branch fails again: the check fails, and says why.
  const stuck = await updateBranch(async () => refused, () => ({ ok: true }));
  assert.match(stuck.failed, /Git could not read this folder's branch \(fatal: detected dubious ownership/); noBranchNote(stuck);
  // A Git found by looking again (another one put on the PATH) reads it.
  let n = 0;
  const found = await updateBranch(async () => (n++ ? { code: 0, out: 'master\n' } : { code: -1, out: 'spawn git ENOENT' }), () => ({ ok: true }));
  assert.deepEqual(found, { branch: 'master' });
  assert.deepEqual(await updateBranch(async () => ({ code: 0, out: 'my-fix\n' }), () => assert.fail('no need to look')), { branch: 'my-fix' });
  assert.match((await updateBranch(async () => ({ code: 1, out: '' }), () => ({ ok: true }))).failed, /git exited with 1/);
});

test('gitOut: only a call that worked gives its output', () => {
  assert.equal(gitOut({ code: 0, out: 'abc123\n' }), 'abc123');
  assert.equal(gitOut({ code: -1, out: 'spawn git ENOENT' }), '');
  assert.equal(gitOut({ code: 128, out: 'fatal: not a git repository' }), '');
});
