// Watches (#1338): a watch's window, the note sessions get, and matching a writing step against what is watched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanWatch, isLive, liveWatches, watchesHolding, comingWatches, keptWatches, watchSig, watchNote, writeKind, matchCall, stopReason, KEEP_ENDED_MS } from '../watches.mjs';

const NOW = Date.parse('2026-12-07T09:00:00Z');
const H = 3600000;
const w = (over = {}) => cleanWatch({ what: 'Form test is live', until: NOW + 3 * H, targets: { paths: ['C:\\Work\\formtest'], ids: ['1AbCdEfGhIjK'], urls: ['forms.example.com'] }, ...over }, { now: NOW, id: 'w1' });

test('a watch needs what it is and something it depends on, and an until in the future', () => {
  assert.throws(() => cleanWatch({ targets: { paths: ['/x'] } }, { now: NOW }), /what is live/);
  assert.throws(() => cleanWatch({ what: 'x' }, { now: NOW }), /at least one thing/);
  assert.throws(() => cleanWatch({ what: 'x', also: 'counts', until: NOW - 1 }, { now: NOW }), /already past/);
  assert.throws(() => cleanWatch({ what: 'x', also: 'counts', from: NOW + 2 * H, until: NOW + H }, { now: NOW }), /after "from"/);
  assert.throws(() => cleanWatch({ what: 'x', also: 'counts', until: 'soon' }, { now: NOW }), /not a date/);
  const ok = cleanWatch({ what: 'x', also: 'the weekly counts', paths: 'C:\\a\nC:\\b, C:\\c' }, { now: NOW });
  assert.deepEqual(ok.targets.paths, ['C:\\a', 'C:\\b', 'C:\\c']);
  assert.equal(ok.until, null);
});

test('an edit keeps the id, the maker and the start, and changes what it is given', () => {
  const a = w({ by: { kind: 'session', id: 's1', title: 'Launch' } });
  const b = cleanWatch({ what: 'Form test, second wave' }, { now: NOW + H, was: a });
  assert.equal(b.id, 'w1'); assert.deepEqual(b.by, a.by); assert.equal(b.createdAt, NOW);
  assert.equal(b.what, 'Form test, second wave'); assert.deepEqual(b.targets, a.targets);
  assert.notEqual(watchSig([a]), watchSig([b]), 'a changed watch is told again');
});

test('a watch is live from its start until its until, and not once ended', () => {
  const a = w({ from: NOW + H });
  assert.equal(isLive(a, NOW), false);
  assert.deepEqual(comingWatches([a], NOW).map((x) => x.id), ['w1']);
  assert.equal(isLive(a, NOW + H), true);
  assert.equal(isLive(a, NOW + 3 * H - 1), true);
  assert.equal(isLive(a, NOW + 3 * H), false, 'ends at its until');
  assert.equal(isLive({ ...a, endedAt: NOW + 2 * H }, NOW + 2 * H), false, 'ended early');
  assert.equal(isLive(cleanWatch({ what: 'x', also: 'y' }, { now: NOW }), NOW + 1000 * H), true, 'no until: live until ended');
});

test('a watch a schedule keeps is live only while that schedule is on', () => {
  const a = w({ schedule: 'turn-on-check' });
  assert.equal(isLive(a, NOW, (id) => id === 'turn-on-check'), true);
  assert.equal(isLive(a, NOW, () => false), false);
  assert.deepEqual(liveWatches([a, w({ schedule: null })], NOW, () => false).length, 1);
});

test('ended watches are kept a week, then dropped', () => {
  const a = { ...w(), endedAt: NOW };
  assert.equal(keptWatches([a], NOW + KEEP_ENDED_MS - 1).length, 1);
  assert.equal(keptWatches([a], NOW + KEEP_ENDED_MS).length, 0);
  assert.equal(keptWatches([w()], NOW + 3 * H + KEEP_ENDED_MS).length, 0, 'run out at its until');
  assert.equal(keptWatches([w()], NOW).length, 1);
});

test('the note lists each live watch, and says so once they have all ended', () => {
  const n = watchNote([w({ by: { kind: 'session', id: 's1', title: 'Launch' } })]);
  assert.match(n, /^\(From Docket: live on this desk now, one watch:/);
  assert.match(n, /"Form test is live" \[watch w1\]/);
  assert.match(n, /C:\\Work\\formtest; 1AbCdEfGhIjK; forms\.example\.com/);
  assert.match(n, /added by the session "Launch", id s1/);
  assert.match(n, /tell the user/);
  assert.equal(watchNote([], false), '');
  assert.match(watchNote([], true), /no watches are live/);
});

test('reading steps are not writing steps', () => {
  assert.equal(writeKind('Read', { file_path: 'C:\\Work\\formtest\\a.json' }), null);
  assert.equal(writeKind('Bash', { command: 'cat C:/Work/formtest/a.json | grep x 2>&1' }), null);
  assert.equal(writeKind('Bash', { command: 'ls > /dev/null' }), null);
  assert.equal(writeKind('Bash', { command: 'node -e "[1].map((x) => x)"' }), null);
  assert.equal(writeKind('mcp__claude_ai_Google_Sheets__get_values', {}), null);
  assert.equal(writeKind('mcp__claude_ai_Google_Sheets__list_sheets', {}), null);
  assert.equal(writeKind('mcp__portal__add_watch', {}), null, "Docket's own tools are left alone");
  assert.equal(writeKind('Edit', {}), 'file');
  assert.equal(writeKind('PowerShell', { command: 'Set-Content -Path x.txt -Value 1' }), 'shell');
  assert.equal(writeKind('Bash', { command: 'echo hi >> notes.txt' }), 'shell');
  assert.equal(writeKind('Bash', { command: 'git -C ../x commit -m y' }), 'shell');
  assert.equal(writeKind('Bash', { command: 'curl -X POST https://forms.example.com/api' }), 'shell');
  assert.equal(writeKind('mcp__claude_ai_Google_Sheets__update_values', {}), 'record');
  assert.equal(writeKind('mcp__forms__batch_update', {}), 'record');
});

const call = (tool, input, cwd = 'C:\\Work\\other') => matchCall({ tool, input, cwd, platform: 'win32' }, [w()]);
test('a file edit inside a watched folder is a hit; one outside it is not', () => {
  assert.equal(call('Edit', { file_path: 'C:\\Work\\formtest\\rules.json' })[0]?.target, 'C:\\Work\\formtest');
  assert.equal(call('Write', { file_path: 'c:/work/FormTest/a/b.txt' }).length, 1, 'case and slashes do not matter on Windows');
  assert.equal(call('Edit', { file_path: 'C:\\Work\\formtest2\\x.json' }).length, 0, 'a folder whose name only starts the same');
  assert.equal(call('Edit', { file_path: 'C:\\Work\\other\\x.json' }).length, 0);
  assert.equal(call('Read', { file_path: 'C:\\Work\\formtest\\rules.json' }).length, 0);
  assert.equal(call('Edit', { file_path: 'x.json' }, 'C:\\Work\\formtest').length, 1, 'a relative path in a watched folder');
});

test('a shell command that writes a watched path, or writes inside a watched folder, is a hit', () => {
  assert.equal(call('Bash', { command: 'rm -rf /c/Work/formtest/cache' }).length, 1, 'a Git Bash path');
  assert.equal(call('PowerShell', { command: 'Remove-Item "C:\\Work\\formtest\\old.csv"' }).length, 1);
  assert.equal(call('Bash', { command: 'sed -i s/a/b/ ../formtest/rules.json' }).length, 1, 'relative to its folder');
  assert.equal(call('Bash', { command: 'git commit -am fix' }, 'C:\\Work\\formtest').length, 1, 'run inside the watched folder');
  assert.equal(call('Bash', { command: 'cat ../formtest/rules.json' }).length, 0, 'reads only');
  assert.equal(call('Bash', { command: 'git status' }, 'C:\\Work\\formtest').length, 0, 'reads only, even inside it');
  assert.equal(call('Bash', { command: 'cp a.txt b.txt' }).length, 0, 'writes elsewhere');
});

// #1559: a session started in the watched folder, running steps that write elsewhere or only read.
const IN = 'C:\\Work\\formtest';
test('a leading cd moves the folder a step runs in and resolves its relative paths from', () => {
  assert.equal(call('Bash', { command: 'cd /c/Work/standards && git pull --ff-only 2>&1 | tail -2; cat /c/Work/formtest/NOTES.md' }, IN).length, 0, 'pulls elsewhere, then only reads the watched folder');
  assert.equal(call('Bash', { command: 'cd /c/Work/standards; git commit -am x' }, IN).length, 0, 'cd then ;');
  assert.equal(call('Bash', { command: 'cd "C:/Work/standards" && echo x > a.txt' }, IN).length, 0, 'a quoted folder');
  assert.equal(call('PowerShell', { command: 'Set-Location -Path C:\\Work\\standards; git pull' }, IN).length, 0);
  assert.equal(call('Bash', { command: 'cd /c/Work/formtest && git commit -am x' }).length, 1, 'a cd into the watched folder');
  assert.equal(call('Bash', { command: 'cd ../formtest && echo x >> log.csv' }).length, 1, 'a relative cd');
  assert.equal(call('Bash', { command: '(cd /c/Work/standards && git pull); git commit -am x' }, IN).length, 1, 'a ( … ) group keeps its cd to itself');
  assert.equal(call('Bash', { command: 'cd "$DIR" && git pull' }, IN).length, 1, 'a folder it cannot tell keeps the session\'s');
  assert.equal(call('Bash', { command: 'git pull' }, IN).length, 1, 'still a hit: run inside the watched folder');
});

test('quoted strings and heredoc bodies are not redirects', () => {
  const sql = 'timeout 150 python /c/Work/secrets/db.py "SELECT id FROM leads WHERE created_ts >= \'2026-12-01\'"';
  assert.equal(writeKind('Bash', { command: sql }), null);
  assert.equal(call('Bash', { command: sql }, IN).length, 0);
  assert.equal(writeKind('Bash', { command: 'echo "a > b" | grep a' }), null);
  assert.equal(writeKind('Bash', { command: "node -e 'const f = (x) => x > 1'" }), null);
  assert.equal(writeKind('Bash', { command: "python - <<'EOF'\nprint(1 if a >= 2 else 0)\nEOF" }), null, 'a heredoc body');
  assert.equal(writeKind('PowerShell', { command: "$q = @'\nWHERE a >= 1\n'@\nWrite-Output $q" }), null, 'a here-string');
  assert.equal(call('Bash', { command: "cat > /c/Work/formtest/q.sql <<'EOF'\nSELECT 1\nEOF" }).length, 1, 'the heredoc\'s own target counts');
  assert.equal(call('Bash', { command: 'echo "x" > "C:/Work/formtest/a b.txt"' }).length, 1, 'a quoted redirect target');
  assert.equal(call('Bash', { command: 'bash -c "rm -rf /c/Work/formtest/cache"' }).length, 1, 'a command handed to a shell in quotes');
  assert.equal(call('Bash', { command: 'powershell -Command "Remove-Item C:\\Work\\formtest\\a.txt"' }).length, 1);
});

test('a step whose write targets can all be told, all outside, is let through even when started inside', () => {
  const pad = 'C:/Users/SAM~1.LEE/AppData/Local/Temp/claude/C--Work-formtest/0b1c/scratchpad';
  assert.equal(call('Bash', { command: `cd "${pad}" && cat > q2.sql <<'EOF'\nSELECT a FROM t WHERE b > 2\nEOF` }, IN).length, 0, 'the scratchpad');
  assert.equal(call('Bash', { command: `echo x > ${pad}/out.txt` }, IN).length, 0);
  assert.equal(call('Bash', { command: 'cp notes.md /c/Work/other/notes.md' }, IN).length, 0, 'a cp out of the folder');
  assert.equal(call('Bash', { command: 'mv -f a.txt b.txt -t /c/Work/other' }, IN).length, 0, 'mv -t');
  assert.equal(call('Bash', { command: "sed -i -e 's/a/b/' /c/Work/other/x.txt" }, IN).length, 0);
  assert.equal(call('Bash', { command: 'grep x log.csv | tee /c/Work/other/hits.txt' }, IN).length, 0);
  assert.equal(call('Bash', { command: 'echo x >> history.csv' }, IN).length, 1, 'a relative target in the folder');
  assert.equal(call('Bash', { command: 'cp /c/Work/other/a.txt .' }, IN).length, 1, 'a cp into the folder');
  assert.equal(call('Bash', { command: "sed -i 's/a/b/' rules.json" }, IN).length, 1);
  assert.equal(call('Bash', { command: 'rm -f "$OUT"' }, IN).length, 1, 'a target it cannot tell');
  assert.equal(call('Bash', { command: 'echo x > /c/Work/other/a.txt && npm install' }, IN).length, 1, 'one step it cannot tell');
  const named = [cleanWatch({ what: 'x', paths: [pad] }, { now: NOW, id: 'w4' })];
  assert.equal(matchCall({ tool: 'Bash', input: { command: `echo x > ${pad}/out.txt` }, cwd: IN, platform: 'win32' }, named).length, 1, 'a watch that names the scratchpad');
});

test('a record ID or a URL in a writing step is a hit', () => {
  assert.equal(call('mcp__claude_ai_Google_Sheets__update_values', { spreadsheetId: '1AbCdEfGhIjK', range: 'A1' })[0]?.target, '1AbCdEfGhIjK');
  assert.equal(call('mcp__claude_ai_Google_Sheets__update_values', { url: 'https://docs.example.com/spreadsheets/d/1AbCdEfGhIjK/edit' }).length, 1);
  assert.equal(call('mcp__claude_ai_Google_Sheets__update_values', { spreadsheetId: '1AbCdEfGhIjKLM' }).length, 0, 'a longer ID that only starts the same');
  assert.equal(call('mcp__claude_ai_Google_Sheets__get_values', { spreadsheetId: '1AbCdEfGhIjK' }).length, 0, 'reads only');
  assert.equal(call('mcp__forms__update_form', { url: 'https://forms.example.com/f/123' })[0]?.target, 'forms.example.com');
  assert.equal(call('mcp__forms__update_form', { url: 'https://eu.forms.example.com/f/1' }).length, 1, 'a subdomain');
  assert.equal(call('mcp__forms__update_form', { url: 'https://notforms.example.com/f/1' }).length, 0);
  assert.equal(call('Bash', { command: 'curl -X POST https://forms.example.com/api/rules -d x=1' }).length, 1);
  assert.equal(call('Bash', { command: 'curl https://forms.example.com/api/rules' }).length, 0, 'a GET only reads');
  assert.equal(call('Edit', { file_path: 'C:\\Work\\other\\links.md', new_string: 'https://forms.example.com' }).length, 0, 'a file edit is matched on its path only');
});

test('a URL target with a path matches only under that path', () => {
  const live = [cleanWatch({ what: 'x', urls: ['https://api.example.com/v2/forms/77'] }, { now: NOW, id: 'w2' })];
  const m = (u) => matchCall({ tool: 'mcp__api__post_request', input: { url: u }, platform: 'linux' }, live).length;
  assert.equal(m('https://api.example.com/v2/forms/77/fields'), 1);
  assert.equal(m('https://api.example.com/v2/forms/78'), 0);
});

test('posix paths match on a Mac, case kept', () => {
  const live = [cleanWatch({ what: 'x', paths: ['~/work/launch'] }, { now: NOW, id: 'w3' })];
  const m = (p) => matchCall({ tool: 'Write', input: { file_path: p }, home: '/Users/sam', platform: 'darwin' }, live).length;
  assert.equal(m('/Users/sam/work/launch/a.txt'), 1);
  assert.equal(m('/Users/sam/work/Launch/a.txt'), 0);
});

test('the stop reason says not to work around it', () => {
  assert.match(stopReason(w(), 'C:\\Work\\formtest', 'stop'), /The user chose Stop.*do not get the same result another way/);
  assert.match(stopReason(w(), 'x', 'timeout'), /Nobody answered/);
});

test('the server, the hook and the page are wired to it', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const hooks = JSON.parse(fs.readFileSync(new URL('../plugin/hooks/hooks.json', import.meta.url), 'utf8'));
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const t of ['add_watch', 'list_watches', 'end_watch']) assert.ok(server.includes(`tool('${t}'`), t);
  assert.ok(server.includes("'/api/hooks/watch-check'"));
  assert.ok(hooks.hooks.PreToolUse.some((g) => g.hooks.some((h) => h.command.includes('watch-guard.mjs'))));
  assert.ok(page.includes("case 'watch-hit'"));
});

test('a watch never holds its own keeper: the schedule\'s runs, or the session that added it (#1558)', () => {
  const bySched = { id: 'w1', by: { kind: 'schedule', id: 's1' } }, tied = { id: 'w2', schedule: 's1', by: { kind: 'person' } };
  const bySession = { id: 'w3', by: { kind: 'session', id: 'sess-a' } }, byPerson = { id: 'w4', by: { kind: 'person' } }, other = { id: 'w5', by: { kind: 'schedule', id: 's2' } };
  const all = [bySched, tied, bySession, byPerson, other];
  const ids = (who) => watchesHolding(all, who).map((x) => x.id);
  assert.deepEqual(ids({ sessionId: 'run-1', scheduleId: 's1' }), ['w3', 'w4', 'w5']); // a run of s1
  assert.deepEqual(ids({ sessionId: 'sess-a', scheduleId: null }), ['w1', 'w2', 'w4', 'w5']); // the session that added w3
  assert.deepEqual(ids({ sessionId: 'sess-b' }), ['w1', 'w2', 'w3', 'w4', 'w5']); // anyone else: all of them
});
