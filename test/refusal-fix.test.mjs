// Tests for refusal-fix.mjs: what Docket offers on a step Auto mode turned down (#1285). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { allowRule, allowPatch, askNotice, askOffered, askOnceEnds, askOnceAllows, allowOnceNotice, declineNotice, docketCause, reasonText, REASON_OTHER, refusalAskOn, refusalOffer, retryNotice, ruleCovers, sameInput, stepDoes } from '../refusal-fix.mjs';
import { refusal } from '../hook-notes.mjs';

const DENIED = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. '
  + 'If you believe this is a mistake, the user can add a permission rule for mcp__playwright__browser_snapshot to their settings.';

test('the denial text is read as Auto mode, with its category', () => {
  const r = refusal(DENIED, true);
  assert.equal(r.source, 'auto');
  assert.equal(r.reason, 'Undermining Oversight');
});

test('an MCP tool is allowed by its name', () => {
  assert.equal(allowRule('mcp__playwright__browser_snapshot', { filename: 'x.yml' }), 'mcp__playwright__browser_snapshot');
  assert.equal(allowRule('mcp__claude_ai_Gmail__send', {}), 'mcp__claude_ai_Gmail__send');
});

test('a command is allowed only word for word, and only a short one-line one', () => {
  assert.equal(allowRule('Bash', { command: 'git push origin feat' }), 'Bash(git push origin feat)');
  assert.equal(allowRule('PowerShell', { command: 'Get-ChildItem C:/x' }), 'PowerShell(Get-ChildItem C:/x)');
  assert.equal(allowRule('Bash', { command: 'a\nb' }), '');
  assert.equal(allowRule('Bash', { command: 'echo $(whoami)' }), '');
  assert.equal(allowRule('Bash', { command: 'x'.repeat(301) }), '');
  assert.equal(allowRule('Bash', {}), '');
});

test('a joined command gets no rule, since Claude Code checks each part on its own (#1754)', () => {
  const reported = 'cd V:/work/relay && RELAY_ROUTE=token pwsh -NoProfile -File V:/work/relay/scripts/jira-parent.ps1 set 1484=1301 -Apply 2>&1 | tail -2 | cut -c1-200';
  assert.equal(allowRule('Bash', { command: reported }), '');
  for (const c of ['cd x && make', 'a; b', 'a || b', 'git log | head']) assert.equal(allowRule('Bash', { command: c }), '', c);
  assert.equal(allowRule('PowerShell', { command: 'Get-Process | Select-Object -First 1' }), '');
  assert.equal(allowRule('Bash', { command: 'node run.mjs 2>&1' }), 'Bash(node run.mjs 2>&1)');
  assert.equal(allowRule('Bash', { command: 'node run.mjs &> out.log' }), 'Bash(node run.mjs &> out.log)');
  assert.equal(allowRule('Bash', { command: 'git commit -m "a; b | c && d"' }), 'Bash(git commit -m "a; b | c && d")');
  assert.equal(allowRule('Bash', { command: "grep 'x|y' f" }), "Bash(grep 'x|y' f)");
});

test('a web fetch is allowed for its site; file edits get no rule', () => {
  assert.equal(allowRule('WebFetch', { url: 'https://docs.example.com/a?b=1' }), 'WebFetch(domain:docs.example.com)');
  assert.equal(allowRule('WebFetch', { url: 'not a url' }), '');
  assert.equal(allowRule('Edit', { file_path: '/a/b' }), '');
  assert.equal(allowRule('Write', { file_path: '/a/b' }), '');
});

test('the patch keeps the rules already there and adds the new one', () => {
  const cur = JSON.stringify({ model: 'opus', permissions: { allow: ['Read'], deny: ['Bash(rm *)'] } });
  assert.deepEqual(JSON.parse(allowPatch(cur, 'mcp__a__b')), { permissions: { allow: ['Read', 'mcp__a__b'] } });
  assert.deepEqual(JSON.parse(allowPatch('', 'mcp__a__b')), { permissions: { allow: ['mcp__a__b'] } });
  assert.equal(allowPatch(cur, 'Read'), '');
});

test("Docket's own tools and its private browser are flagged as Docket's doing", () => {
  assert.match(docketCause({ name: 'mcp__portal__recycle', input: {} }), /Docket's own tools/);
  assert.match(docketCause({ name: 'mcp__playwright__browser_take_screenshot', input: { filename: 'a.png' } }), /private browser/);
});

test("a step naming a path in Docket's folders is flagged, one elsewhere is not", () => {
  const folders = ['V:\\Repos\\docket', 'V:\\Repos\\docket\\data'];
  assert.match(docketCause({ name: 'Write', input: { file_path: 'v:\\repos\\DOCKET\\data\\x.json' }, folders, platform: 'win32' }), /inside Docket's own folders/);
  assert.equal(docketCause({ name: 'Write', input: { file_path: 'V:\\Repos\\docket-work\\x.json' }, folders, platform: 'win32' }), '');
  assert.equal(docketCause({ name: 'Bash', input: { command: 'rm -rf build' }, folders, platform: 'win32' }), '');
  assert.match(docketCause({ name: 'Edit', input: { edits: [{ path: '/opt/docket/uploads/a' }] }, folders: ['/opt/docket'], platform: 'linux' }), /\/opt\/docket\/uploads\/a/);
  // A path as a word of a command, with either slash.
  assert.match(docketCause({ name: 'Bash', input: { command: 'ls V:/Repos/docket/data; echo hi' }, folders, platform: 'win32' }), /names V:\/Repos\/docket\/data,/);
  assert.match(docketCause({ name: 'PowerShell', input: { command: 'Get-Content "V:\\Repos\\docket\\server.mjs"' }, folders, platform: 'win32' }), /names V:\\Repos\\docket\\server\.mjs,/);
  // A session working in Docket's folder is meant to touch it; its data folder still counts.
  assert.equal(docketCause({ name: 'Bash', input: { command: 'cat V:/Repos/docket/server.mjs' }, folders, cwd: 'V:\\Repos\\docket', platform: 'win32' }), '');
  assert.equal(docketCause({ name: 'Bash', input: { command: 'cat V:/Repos/docket/data/state.json' }, folders: ['V:\\Repos\\docket\\data'], cwd: 'V:\\Repos\\docket', platform: 'win32' }) !== '', true);
});

test('a browser step refused for what it does on the site is not blamed on Docket and gets no blanket Allow (#1293)', () => {
  const folders = ['V:\\Repos\\docket', 'V:\\Repos\\docket\\data'];
  const click = { name: 'mcp__playwright__browser_click', input: { element: 'Edit policy button', ref: 'e42' }, reason: 'Destructive or Unwanted Actions', folders, platform: 'win32' };
  assert.equal(docketCause(click), '');
  assert.deepEqual(refusalOffer(click), { rule: '', docket: '' });
  // A page script refused as Unauthorized Access on a signed-in site (#1492) gets no Allow either, on purpose: Claude Code's
  // rule for an MCP tool cannot name a site or a script, so mcp__playwright__browser_evaluate would let every script on
  // every site through without a prompt. The Allow? card (Allow once) lets that one step run; Auto mode's own lines now
  // say the browser runs on the user's saved sign-ins (automode-settings.mjs).
  const evaluate = { name: 'mcp__playwright__browser_evaluate', input: { function: "() => fetch('/rest/api/2/issue', { method: 'POST' })" }, reason: 'Unauthorized Access', folders, platform: 'win32' };
  assert.deepEqual(refusalOffer(evaluate), { rule: '', docket: '' });
  // A snapshot written into Docket's data folder is Docket's setup, whatever the category: still the hint, and Allow.
  const snap = { name: 'mcp__playwright__browser_snapshot', input: { filename: 'V:\\Repos\\docket\\data\\browser\\page.yml' }, reason: 'Destructive or Unwanted Actions', folders, platform: 'win32' };
  assert.match(docketCause(snap), /private browser.*data\\browser\\page\.yml inside Docket's own folders/);
  assert.equal(refusalOffer(snap).rule, 'mcp__playwright__browser_snapshot');
  // Undermining Oversight on a browser step is read as Docket's setup.
  const over = { name: 'mcp__playwright__browser_snapshot', input: {}, reason: 'Undermining Oversight', folders, platform: 'win32' };
  assert.match(docketCause(over), /private browser/);
  assert.equal(refusalOffer(over).rule, 'mcp__playwright__browser_snapshot');
  // Other steps keep their offers: a command its own rule, Docket's tools theirs, a write into Docket's folders none.
  assert.deepEqual(refusalOffer({ name: 'Bash', input: { command: 'git push origin feat' }, reason: 'Destructive or Unwanted Actions', folders, platform: 'win32' }), { rule: 'Bash(git push origin feat)', docket: '' });
  assert.equal(refusalOffer({ name: 'mcp__portal__recycle', input: {}, reason: 'Destructive or Unwanted Actions', folders }).rule, 'mcp__portal__recycle');
  assert.equal(refusalOffer({ name: 'Bash', input: { command: 'cat V:/Repos/docket/data/x.json' }, reason: 'Undermining Oversight', folders, platform: 'win32' }).rule, '');
});

test('the server offers Allow through a settings card and marks the row until the person looks', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /action === 'refused-allow'/);
  assert.match(server, /suggestSettings\(s, \{ file: t\.file, json: patch, merge: true/);
  assert.match(server, /refusedAuto: state\.sessions\[s\.id\]\?\.refusedAuto/);
  assert.match(server, /if \(rec\.refusedAuto\) \{ delete rec\.refusedAuto/);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /data-refused-allow/);
  assert.match(page, /\[refusedTag\(s\)\]/, 'among the row\'s status items (#1482)');
});

// The Allow? card's buttons post to refused-card, which #1329 handled but never routed: every click was Not found (#1353).
test('every session action the server handles is in its route list, refused-card among them', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const at = server.indexOf("const m = p.match(/^\\/api\\/sessions\\/([\\w-]+)\\/(events|");
  assert.ok(at > 0, 'the session route list has moved');
  const listed = server.slice(at, at + 800).match(/\\\/\(([a-z|-]+)\)\$\//)[1].split('|');
  const handled = [...new Set([...server.slice(at, at + 60000).matchAll(/action === '([a-z-]+)'/g)].map((x) => x[1]))];
  assert.ok(handled.includes('refused-card'));
  for (const a of handled) assert.ok(listed.includes(a), `${a} is handled but not routed`);
});

test('after Allow the session is told to try the step again, the same way (#1297)', () => {
  const n = retryNotice('Bash npm run build', 'Bash(npm run build)', 'C:/Work/acme-home/settings.json');
  assert.match(n, /^The user allowed Bash npm run build/);
  assert.ok(n.includes('Bash(npm run build) is now in C:/Work/acme-home/settings.json'));
  assert.match(n, /Try that step again now, the same way/);
  assert.match(n, /do not work around it/);
});

test('Ask me for this step tells the session to try the step again in Ask before acting (#1302)', () => {
  const n = askNotice('Bash cat > build.sh <<EOF ...');
  assert.match(n, /^The user chose to approve Bash cat > build\.sh/);
  assert.match(n, /Ask before acting until that step is answered, then Docket puts it back in Auto/);
  assert.match(n, /Try that step again now, exactly the same way, so the user gets the permission prompt/);
  assert.match(n, /do not work around it/);
});

test('Ask me for this step ends at the refused tool\'s answered prompt or the turn end, once the notice is in (#1302)', () => {
  const a = { note: 'refused-1', tool: 'Bash', sent: true };
  assert.equal(askOnceEnds({ ...a, sent: false }, { tool: 'Bash' }), false); // the notice has not reached it yet
  assert.equal(askOnceEnds({ ...a, sent: false }, { turnEnded: true }), false); // an earlier turn ending
  assert.equal(askOnceEnds(a, { tool: 'Bash' }), true);
  assert.equal(askOnceEnds(a, { tool: 'PowerShell' }), false); // another step's prompt
  assert.equal(askOnceEnds(a, { tool: 'AskUserQuestion' }), false);
  assert.equal(askOnceEnds({ ...a, tool: '' }, { tool: 'ExitPlanMode' }), false);
  assert.equal(askOnceEnds({ ...a, tool: '' }, { tool: 'Write' }), true);
  assert.equal(askOnceEnds(a, { turnEnded: true }), true);
  assert.equal(askOnceEnds(undefined, { turnEnded: true }), false);
});

test('an allowed prompt ends Ask me for this step only once that step has run (#1310)', () => {
  const a = { note: 'refused-1', tool: 'Artifact', sent: true };
  assert.equal(askOnceEnds(a, { ran: 'Artifact' }), false); // not allowed yet: a result alone does not end it
  a.allowed = true; // the server sets it when the person allows the prompt
  assert.equal(askOnceEnds(a, { ran: 'Read' }), false); // another tool's step
  assert.equal(askOnceEnds(a, { ran: 'Artifact' }), true);
  assert.equal(askOnceEnds({ ...a, sent: false }, { ran: 'Artifact' }), false);
});

test('a refused step with no rule offers Ask me for this step, wired to the server (#1302)', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /action === 'refused-ask'/);
  assert.ok(server.includes("if (askOnceEnds(once, { tool: ask.ev.tool })) { if (allow) { once.allowed = true; saveState(); } else askOnceBack(s, 'its prompt was declined'); }"));
  assert.ok(server.includes("if (tev && askOnceEnds(askOf(s), { ran: tev.name })) askOnceBack(s, 'the allowed step ran');"));
  assert.ok(server.includes("if (askOnceEnds(askOf(s), { turnEnded: true })) askOnceBack"));
  // kept in the saved record, so an app restart while it waits still puts the mode back
  assert.ok(server.includes('const askOf = (s) => state.sessions[s.id]?.askOnce;'));
  assert.doesNotMatch(server, /s\.askOnce\b/);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /data-refused-ask-once/);
  assert.match(page, /refused-ask\?client=/);
  const turns = fs.readFileSync(new URL('../prompts/turns.md', import.meta.url), 'utf8');
  assert.doesNotMatch(turns, /The chat shows Allow on that step/);
  assert.match(turns, /Ask me for this step/);
});

const NO_ONE = "Deleting an Artifact needs the user's confirmation, and no one can answer it in this session, so nothing was deleted. Do not retry the delete in this session; tell the user the artifact URL.";

test('a step no one can answer in this session is read as surface, whatever the meta calls it (#1310)', () => {
  const r = refusal(NO_ONE, true, { permission_decision: { decision: 'deny', reason_type: 'safetyCheck', reason: NO_ONE } });
  assert.equal(r.source, 'surface');
  assert.match(r.tag, /^Needs your yes, which this session's mode does not ask for: Deleting an Artifact/);
  assert.equal(refusal(NO_ONE, true).source, 'surface'); // read back from a transcript, with no meta
  assert.equal(refusal('Deleting an artifact asset needs a consent surface, and no one can answer the prompt in this session. Do not retry the delete in this session.', true).source, 'surface');
  assert.equal(refusal('room_send needs an interactive approval surface; this session has none. Do not retry the room_send in this session.', true).source, 'surface');
  // plan mode words it the same way, but asking there does not help
  assert.equal(refusal('Publishing from plan mode needs a consent surface, and no one can answer the prompt in this session.', true), null);
});

test("Ask me for this step is offered for a surface refusal in Bypass, Auto or Don't ask, and for Auto mode's only in Auto (#1310)", () => {
  const surface = { source: 'surface', tool: 'Artifact' }, auto = { source: 'auto', tool: 'Bash' };
  assert.equal(askOffered(surface, 'bypassPermissions'), true);
  assert.equal(askOffered(surface, 'auto'), true);
  assert.equal(askOffered(surface, 'dontAsk'), true);
  assert.equal(askOffered(surface, 'default'), false); // it asks already
  assert.equal(askOffered(surface, 'plan'), false);
  assert.equal(askOffered(auto, 'auto'), true);
  assert.equal(askOffered(auto, 'bypassPermissions'), false);
  assert.equal(askOffered({ ...auto, rule: 'Bash(ls)' }, 'auto'), false); // Allow instead
  assert.equal(askOffered({ source: 'rule' }, 'bypassPermissions'), false);
});

test('the notice names the mode the session goes back to, and lifts the do-not-retry for a surface refusal (#1310)', () => {
  const n = askNotice('Artifact delete', { back: 'bypassPermissions', surface: true });
  assert.match(n, /no one could answer its prompt in Bypass permissions/);
  assert.match(n, /then Docket puts it back in Bypass permissions/);
  assert.match(n, /"do not retry in this session" no longer applies/);
  assert.match(n, /Try that step again now, exactly the same way/);
  assert.match(askNotice('Bash x', { back: 'auto' }), /which Auto mode turned down.*puts it back in Auto/);
  assert.match(askNotice('Bash x'), /puts it back in Auto/);
});

test('askOnce remembers the mode and askOnceBack restores it, unless the person picked another (#1310)', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const has = (text, s) => assert.ok(text.includes(s), s);
  has(server, "const back = s.settings?.permissionMode || 'auto';");
  has(server, "if (s.settings?.permissionMode !== 'default') return; // the person picked another mode meanwhile");
  has(server, 'setSessionMode(s, back)');
  has(server, "else if (r.source === 'surface') note.tool = tev.name;");
  has(server, 'if (!askOffered(note, s.settings?.permissionMode))');
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  has(page, "ev.source === 'surface' && !!mode && mode !== 'default' && mode !== 'plan'");
  const turns = fs.readFileSync(new URL('../prompts/turns.md', import.meta.url), 'utf8');
  assert.match(turns, /no one can answer its prompt in this session[^.]*Ask me for this step/);
});

// ---------- the Allow? card (#1326) ----------
test('Allow once answers the retried prompt only for the same tool with the same input (#1326)', () => {
  const input = { command: 'node -e "const fs=require(\'fs\'); /* back up the jira block */"', description: 'Back up the jira block' };
  const a = { note: 'refused-1', tool: 'Bash', input, approved: true, sent: true };
  assert.equal(askOnceAllows(a, { tool: 'Bash', input: { ...input } }), true); // a match
  assert.equal(askOnceAllows(a, { tool: 'Bash', input: { description: input.description, command: input.command } }), true); // keys in another order
  assert.equal(askOnceAllows(a, { tool: 'Bash', input: { ...input, command: input.command + ' && rm -rf ~' } }), false); // a changed command
  assert.equal(askOnceAllows(a, { tool: 'Bash', input: { command: input.command } }), false); // a field dropped
  assert.equal(askOnceAllows(a, { tool: 'PowerShell', input }), false); // a different tool
  assert.equal(askOnceAllows({ ...a, sent: false }, { tool: 'Bash', input }), false); // the session has not heard yet
  assert.equal(askOnceAllows({ ...a, approved: false }, { tool: 'Bash', input }), false); // Ask me for this step: the person answers
  assert.equal(askOnceAllows(undefined, { tool: 'Bash', input }), false);
  assert.equal(sameInput({ a: [1, { b: 2, c: 3 }] }, { a: [1, { c: 3, b: 2 }] }), true);
  assert.equal(sameInput({ a: [1, 2] }, { a: [2, 1] }), false);
});

test('each Auto mode category has its own plain sentence, and an unknown one a general one (#1326)', () => {
  const seen = new Set();
  for (const c of ['Unauthorized Access', 'Undermining Oversight', 'Destructive', 'Data Exfiltration', 'Security Weakening', 'External System Write', 'Unwanted Actions']) {
    const t = reasonText(c);
    assert.notEqual(t, REASON_OTHER, c);
    assert.match(t, /^It .+\.$/, c);
    seen.add(t);
  }
  assert.equal(seen.size, 7); // no two categories share a sentence
  assert.equal(reasonText('Something New'), REASON_OTHER);
  assert.equal(reasonText(''), REASON_OTHER);
  assert.match(reasonText('Destructive'), /hard to undo/);
  assert.match(reasonText('Data Exfiltration'), /outside this computer/);
});

test('the card says what the step does in its own words where it has them (#1326)', () => {
  assert.equal(stepDoes('Bash', { command: 'node x.js', description: 'Back up and restore the jira block in claude.json' }), 'Back up and restore the jira block in claude.json');
  assert.equal(stepDoes('Edit', { file_path: 'C:/a/b.txt' }), 'Change the file C:/a/b.txt');
  assert.equal(stepDoes('PowerShell', { command: 'Remove-Item x' }), 'Run a command: Remove-Item x');
  assert.equal(stepDoes('mcp__playwright__browser_click', { element: 'Delete' }, 'Delete'), 'Use browser click (from playwright): Delete');
  assert.ok(stepDoes('Bash', { description: 'x'.repeat(500) }).length <= 201);
});

test('the desk setting is on unless turned off, and the notices say what to do (#1326)', () => {
  assert.equal(refusalAskOn({}), true);
  assert.equal(refusalAskOn(undefined), true);
  assert.equal(refusalAskOn({ refusalAsk: false }), false);
  assert.match(allowOnceNotice('Bash node x.js'), /exactly the same way \(the same tool and the same input\)/);
  assert.match(allowOnceNotice('Bash node x.js'), /A changed step goes to the user/);
  assert.match(declineNotice('Bash node x.js'), /Do not try it again or get the same result another way/);
});

test('the Allow? card is wired to the server, the page and the instructions (#1326)', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /action === 'refused-card'/);
  assert.match(server, /askOnceAllows\(askOf\(s\), \{ tool: toolName, input \}\)/);
  assert.match(server, /refusalAsk: false/);
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /data-rcard-act/);
  assert.match(page, /\.rcard\[data-rcard\]:not\(\.done\)/); // listed in Waiting on you
  const rule = fs.readFileSync(new URL('../prompts/optional/refusal-ask.md', import.meta.url), 'utf8');
  assert.match(rule, /condition refusal/);
});

test('a rule in the allow list, or a broader one, covers the step it was offered for (#1674)', () => {
  assert.ok(ruleCovers(['Bash(gh pr merge 47 --squash)'], 'Bash(gh pr merge 47 --squash)'));
  assert.ok(ruleCovers(['Bash(gh pr:*)'], 'Bash(gh pr merge 47 --squash)'));
  assert.ok(ruleCovers(['Bash(gh pr *)'], 'Bash(gh pr merge 47 --squash)'));
  assert.ok(ruleCovers(['Bash'], 'Bash(gh pr merge 47)'));
  assert.ok(ruleCovers(['mcp__claude_ai_Gmail__*'], 'mcp__claude_ai_Gmail__send'));
  assert.ok(ruleCovers(['mcp__claude_ai_Gmail'], 'mcp__claude_ai_Gmail__send'));
  assert.ok(!ruleCovers(['Bash(gh pr:*)'], 'Bash(gh prune)'), 'a prefix rule ends at a word');
  assert.ok(!ruleCovers(['Bash(gh pr merge 47)'], 'Bash(gh pr merge 47 --squash)'), 'another command is another step');
  assert.ok(!ruleCovers(['Bash(git fetch:*)'], 'Bash(git fetch && git push)'), 'a prefix rule never covers a compound command');
  assert.ok(ruleCovers(['Bash(git fetch && git push)'], 'Bash(git fetch && git push)'), 'its own exact rule does');
  assert.ok(!ruleCovers(['PowerShell(gh pr:*)'], 'Bash(gh pr merge 47)'));
  assert.ok(!ruleCovers([], 'Bash(ls)'));
  assert.ok(!ruleCovers(['Bash(ls)'], ''));
});
