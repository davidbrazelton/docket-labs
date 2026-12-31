// Tests for the Docket plugin (plugin/) and docket-hooks.mjs. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pluginHooks, ownCopies, cleanDocketHooks, hooksFor, hooksOffFor } from '../docket-hooks.mjs';
import { check, writeCommandFile } from '../plugin/hooks/bash-cmdline-guard.mjs';
import { isOff } from '../plugin/hooks/off.mjs';
import { check as artifactCheck } from '../plugin/hooks/artifact-new-guard.mjs';
import { TEMPLATE } from '../plugin/hooks/compact-summary.mjs';
import { hookOutput as stepEstimateOutput } from '../plugin/hooks/step-estimate.mjs';

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const GUARD = path.join(PLUGIN, 'hooks', 'bash-cmdline-guard.mjs');
const BS = '\x5c';
const home = (settings) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-hooks-'));
  if (settings) fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify(settings));
  return d;
};
const globex = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "C:/x/hooks/bash-cmdline-guard.js"' }] }] } };

test('the plugin lists its hooks by their script names', () => {
  const list = pluginHooks(PLUGIN);
  assert.deepEqual(list.map((h) => [h.name, h.event, h.matcher]), [['bash-cmdline-guard', 'PreToolUse', 'Bash'], ['shift-first-edit', 'PreToolUse', 'Edit|Write|NotebookEdit|MultiEdit|Bash|PowerShell|search_replace|write|run_terminal_command'], ['watch-guard', 'PreToolUse', 'Edit|Write|NotebookEdit|MultiEdit|Bash|PowerShell|search_replace|write|run_terminal_command|mcp__.*'], ['step-estimate', 'PreToolUse', 'Bash|PowerShell'], ['artifact-new-guard', 'PreToolUse', 'Artifact'], ['big-output', 'PostToolUse', 'Bash|Read|Grep|mcp__.*'], ['compact-summary', 'PreCompact', '']]);
  assert.ok(fs.existsSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json')));
});

test('the guard file holds no backslash pair (the bug it guards against would corrupt it)', () => {
  assert.ok(!fs.readFileSync(GUARD, 'utf8').includes(BS + BS));
});

// A stand-in for writeCommandFile that keeps what it was given.
const fakeWrite = () => {
  const f = (cmd) => { f.written.push(cmd); return 'C:/T/docket-bash/cmd-1.sh'; };
  f.written = [];
  return f;
};
const cannotWrite = () => { throw new Error('disk full'); };

test('guard: a short command passes, a long one runs from a file', () => {
  const w = fakeWrite();
  assert.equal(check('ls -la', undefined, w), null);
  assert.equal(check("echo 'a' && ".repeat(10), undefined, w), null); // quotes cost 6 each, still short
  assert.equal(w.written.length, 0);
  const cmd = "echo '" + 'x'.repeat(8000) + "'";
  const long = check(cmd, undefined, w);
  assert.equal(long.permissionDecision, undefined); // never "allow": prompts and the Auto mode check still apply
  assert.match(long.updatedInput.command, /^\. 'C:\/T\/docket-bash\/cmd-1\.sh' # \d+ chars, over the Windows command-line limit: echo x+$/);
  assert.ok(long.updatedInput.command.length < 200);
  assert.deepEqual(w.written, [cmd]);
  assert.match(long.additionalContext, /from a file/);
});

test('guard: a backslash pair in a heredoc body runs from a file, elsewhere it is warned about', () => {
  const w = fakeWrite();
  const heredoc = `python - <<'EOF'\nprint('a${BS}${BS}nb')\nEOF`;
  const out = check(heredoc, undefined, w);
  assert.equal(out.permissionDecision, undefined);
  assert.equal(out.updatedInput.command, `. 'C:/T/docket-bash/cmd-1.sh' # heredoc with backslash pairs: python - <<EOF`);
  assert.deepEqual(w.written, [heredoc]);
  assert.match(check(`echo C:${BS}${BS}path`, undefined, w).additionalContext, /backslash pair/);
  assert.equal(check(`echo "a${BS}${BS}"`, undefined, w), null); // a pair right before a double quote survives
  assert.equal(check(`cat > f.txt <<'EOF'\nC:${BS}path\nEOF`, undefined, w), null); // a single backslash survives
  assert.equal(w.written.length, 1);
});

test('guard: when the file cannot be written, both cases are refused as before', () => {
  const long = check("echo '" + 'x'.repeat(8000) + "'", undefined, cannotWrite);
  assert.equal(long.permissionDecision, 'deny');
  assert.match(long.permissionDecisionReason, /too long for Windows/);
  const heredoc = check(`cat > f.txt <<'EOF'\nC:${BS}${BS}path\nEOF`, undefined, cannotWrite);
  assert.equal(heredoc.permissionDecision, 'deny');
  assert.equal(heredoc.updatedInput, undefined);
});

test('guard: the command file holds the command as given, deletes itself when sourced, and old ones are swept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-bash-'));
  const old = path.join(dir, 'cmd-old.sh');
  fs.writeFileSync(old, 'echo old\n');
  fs.utimesSync(old, new Date(Date.now() - 2 * 86400e3), new Date(Date.now() - 2 * 86400e3));
  const cmd = `cat <<'EOF'\na${BS}${BS}b\nEOF`;
  const file = writeCommandFile(cmd, dir);
  assert.ok(!file.includes(BS));
  assert.equal(fs.readFileSync(file, 'utf8'), `rm -f -- '${file}'\n${cmd}\n`);
  assert.ok(!fs.existsSync(old));
});

// Git's bash on Windows (the one Claude Code runs; plain "bash" there may be WSL's), else the system's.
const BASH = process.platform !== 'win32' ? 'bash'
  : [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/bin/bash.exe'].find((p) => p && fs.existsSync(p));
test('guard: a sourced command file runs as written in the same shell (bash)', { skip: !BASH || spawnSync(BASH, ['-c', 'true']).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-bash-'));
  const cmd = `mkdir -p sub && cd sub && X=kept\ncat <<'EOF'\na${BS}${BS}nb\nEOF\nfalse`;
  const file = writeCommandFile(cmd, dir);
  // The same shape Claude Code runs: eval of the (short) command, then the cwd it ends in.
  const r = spawnSync(BASH, ['-c', `cd "${dir.split(BS).join('/')}" && . '${file}'; echo "status=$? x=$X dir=$(basename "$PWD")"`], { encoding: 'utf8' });
  assert.equal(r.stdout, `a${BS}${BS}nb\nstatus=1 x=kept dir=sub\n`);
  assert.ok(!fs.existsSync(file));
});

test('the off list: DOCKET_HOOKS_OFF names a hook by its short name', () => {
  assert.equal(isOff('bash-cmdline-guard', { DOCKET_ENGINE: 'claude', DOCKET_HOOKS_OFF: 'a, bash-cmdline-guard' }), true);
  assert.equal(isOff('bash-cmdline-guard', { DOCKET_ENGINE: 'claude', DOCKET_HOOKS_OFF: 'bash-cmdline' }), false);
  assert.equal(isOff('bash-cmdline-guard', { DOCKET_ENGINE: 'grok' }), false);
  // Outside a Docket session (grok run from a terminal with a Grok home that keeps Docket's hook file) it does nothing.
  assert.equal(isOff('bash-cmdline-guard', {}), true);
});

test('the guard script exits quietly when turned off, and answers when on (Windows only)', { skip: process.platform !== 'win32' }, () => {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'x'.repeat(9000), description: 'Long one', timeout: 5000 } });
  const run = (env) => spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8', env: { ...process.env, DOCKET_ENGINE: 'claude', ...env } });
  const on = JSON.parse(run({ DOCKET_HOOKS_OFF: '' }).stdout).hookSpecificOutput;
  assert.equal(on.permissionDecision, undefined);
  assert.equal(on.updatedInput.description, 'Long one'); // the other fields go along
  assert.equal(on.updatedInput.timeout, 5000);
  const file = on.updatedInput.command.match(/^\. '([^']+)'/)[1];
  assert.equal(fs.readFileSync(file, 'utf8'), `rm -f -- '${file}'\n${'x'.repeat(9000)}\n`);
  fs.unlinkSync(file);
  const off = run({ DOCKET_HOOKS_OFF: 'bash-cmdline-guard' });
  assert.equal(off.status, 0);
  assert.equal(off.stdout, '');
});

test('cleanDocketHooks keeps real names once and drops an empty list', () => {
  assert.deepEqual(cleanDocketHooks({ off: ['bash-cmdline-guard', ' bash-cmdline-guard ', 'bad name!', ''] }), { off: ['bash-cmdline-guard'] });
  assert.equal(cleanDocketHooks({ off: [] }), undefined);
  assert.equal(cleanDocketHooks(undefined), undefined);
});

test('a home that wires its own copy (Globex) skips Docket\'s, so it never runs twice', () => {
  const h = home(globex);
  assert.deepEqual(ownCopies(h, ['bash-cmdline-guard']), ['bash-cmdline-guard']);
  const [g] = hooksFor({ home: h }, PLUGIN);
  assert.equal(g.ownCopy, true);
  assert.equal(hooksOffFor({ home: h }, PLUGIN), 'bash-cmdline-guard');
});

test('a company gets every Docket hook unless it turns one off', () => {
  const h = home(null);
  assert.equal(hooksOffFor({ home: h }, PLUGIN), '');
  assert.equal(hooksOffFor({ home: h, docketHooks: { off: ['bash-cmdline-guard'] } }, PLUGIN), 'bash-cmdline-guard');
  assert.equal(hooksOffFor({ home: h, docketHooks: { off: ['not-a-docket-hook'] } }, PLUGIN), '');
});

test('artifact guard: a session may update an existing artifact but not make a new one', () => {
  const url = 'https://claude.ai/artifact/abc123';
  assert.equal(artifactCheck({ action: 'publish', file_path: 'C:/r/report.html', url }), null);
  assert.equal(artifactCheck({ file_path: 'C:/r/report.html', url }), null); // no action means publish
  for (const a of ['list', 'read', 'open', 'pin', 'unpin', 'delete']) assert.equal(artifactCheck({ action: a, url }), null);
  assert.equal(artifactCheck({ action: 'publish', file_path: 'C:/r/new.html' }).permissionDecision, 'deny');
  assert.equal(artifactCheck({ file_path: 'C:/r/new.html', url: '  ' }).permissionDecision, 'deny');
  assert.match(artifactCheck({ action: 'quickstart', intent: 'deck' }).permissionDecisionReason, /Publish as artifact/);
});

test('compact-summary prints the summary template, short, and nothing when turned off (#747)', () => {
  assert.ok(TEMPLATE.length < 10000);
  for (const h of ['Objective', 'Requirements', 'Decisions', 'Work State', 'Next Move', 'Relevant Files', 'Important Context']) assert.match(TEMPLATE, new RegExp('## ' + h));
  assert.match(TEMPLATE, /At most 15 paths/);
  assert.match(TEMPLATE, /SHAs/);
  assert.match(TEMPLATE, /merged/);
  assert.match(TEMPLATE, /Leave out CLAUDE\.md/);
  const script = path.join(PLUGIN, 'hooks', 'compact-summary.mjs');
  const input = JSON.stringify({ hook_event_name: 'PreCompact', trigger: 'auto' });
  const on = spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...process.env, DOCKET_ENGINE: 'claude', DOCKET_HOOKS_OFF: '' } });
  assert.equal(on.status, 0);
  assert.equal(on.stdout.trim(), TEMPLATE);
  const off = spawnSync(process.execPath, [script], { input, encoding: 'utf8', env: { ...process.env, DOCKET_ENGINE: 'claude', DOCKET_HOOKS_OFF: 'compact-summary' } });
  assert.equal(off.stdout, '');
});

test('step-estimate: the app note becomes additional context, and no note says nothing', () => {
  assert.equal(stepEstimateOutput({}), null);
  assert.equal(stepEstimateOutput(null), null);
  assert.deepEqual(stepEstimateOutput({ note: 'usually 2m' }), { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'usually 2m' } });
});
