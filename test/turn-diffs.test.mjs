// Tests for turn-diffs.mjs (#1667): a turn's diff covers its uncommitted edits and its commits, leaves the repository's
// own index and branches alone, follows a worktree made during the turn, and archiving takes its refs away. Real git in
// a temporary folder. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createTurnDiffs, foldersInTool, numstat, summaryText, osPath } from '../turn-diffs.mjs';

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-diffs-')));
const fwd = (p) => p.replace(/\\/g, '/');
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
// The app's spawner's shape: { code, out, err }.
const run = (cmd, args, { cwd, env: e, input } = {}) => new Promise((resolve) => {
  const p = spawn(cmd, args, { cwd, env: e });
  let out = '', err = '';
  p.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  p.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  p.on('close', (code) => resolve({ code, out, err }));
  p.stdin.end(input ?? undefined);
});
const td = createTurnDiffs({ run, env });

function repo() {
  const dir = tmp();
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'out/\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

test('a turn with an edit, a new file and a commit: one diff with all of it, the index and branch untouched', async () => {
  const dir = repo(), root = fwd(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n'); // an edit left uncommitted before the turn: not the turn's
  git(dir, 'add', 'a.txt');
  const began = await td.start([dir]);
  assert.ok(began.repos[root], 'the repository is snapshot when the turn starts');
  // the turn: commits a new file, edits another, adds an untracked one and an ignored one
  fs.writeFileSync(path.join(dir, 'b.txt'), 'bee\n'); git(dir, 'add', 'b.txt'); git(dir, 'commit', '-q', '-m', 'add b');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n2.5\n');
  fs.writeFileSync(path.join(dir, 'c.txt'), 'sea\n');
  fs.mkdirSync(path.join(dir, 'out')); fs.writeFileSync(path.join(dir, 'out', 'x.bin'), 'built');
  const branchBefore = git(dir, 'rev-parse', 'main'), stagedBefore = git(dir, 'diff', '--cached', '--name-only');
  const got = await td.finish(began, [dir], () => 'refs/docket/turns/s1/1');
  assert.equal(got.length, 1);
  const r = got[0];
  assert.deepEqual([r.files, r.add, r.del], [3, 3, 0]); // a.txt +1, b.txt +1, c.txt +1; out/ ignored
  assert.equal(r.commits.length, 1); assert.equal(r.commits[0].subject, 'add b');
  assert.equal(git(dir, 'rev-parse', 'main'), branchBefore, 'its branch is where the session left it');
  assert.equal(git(dir, 'diff', '--cached', '--name-only'), stagedBefore, 'what was staged is still staged');
  assert.ok(git(dir, 'status', '--porcelain').includes('?? c.txt'), 'a new file is still untracked');
  const p = await td.turnPatch(r.common, r.ref);
  assert.match(p.patch, /\+2\.5/);
  assert.match(p.patch, /b\/c\.txt/);
  assert.doesNotMatch(p.patch, /-three/, 'the edit made before the turn is not this turn\'s');
  const one = await td.turnPatch(r.common, r.ref, 'c.txt');
  assert.match(one.patch, /\+sea/); assert.doesNotMatch(one.patch, /2\.5/);
  // the branch view: on main with no remote, nothing to compare with; then a base is made
  assert.match((await td.branchPatch(root)).error, /on main itself/);
  git(dir, 'branch', 'master', git(dir, 'rev-list', '--max-parents=0', 'HEAD'));
  const b = await td.branchPatch(root);
  assert.equal(b.base, 'master');
  assert.match(b.patch, /\+bee/); assert.match(b.patch, /\+sea/);
  // archiving: its refs go
  await td.drop([r.common], 's1');
  assert.equal(git(dir, 'for-each-ref', 'refs/docket'), '');
});

test('a turn that changes nothing records nothing, and a folder outside git is skipped', async () => {
  const dir = repo(), plain = tmp();
  const began = await td.start([dir, plain]);
  assert.deepEqual(Object.keys(began.repos), [fwd(dir)]);
  assert.deepEqual(await td.finish(began, [dir, plain], () => 'refs/docket/turns/s2/1'), []);
  assert.equal(git(dir, 'for-each-ref', 'refs/docket'), '');
});

test('a worktree made during the turn is compared with where its branch started', async () => {
  const dir = repo(), wt = path.join(tmp(), 'wt');
  const began = await td.start([dir]);
  git(dir, 'worktree', 'add', '-q', '-b', 'feature', wt);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'one\nTWO\nthree\n');
  const got = await td.finish(began, [wt], (root) => `refs/docket/turns/s3/${root === fwd(wt) ? 'w' : 'm'}`);
  assert.equal(got.length, 1);
  assert.equal(got[0].root, fwd(wt));
  assert.deepEqual([got[0].files, got[0].add, got[0].del], [1, 1, 1]);
  // the ref lives in the shared git folder, so the diff reads after the worktree is gone
  git(dir, 'worktree', 'remove', '--force', wt);
  assert.match((await td.turnPatch(got[0].common, got[0].ref)).patch, /\+TWO/);
});

test('folders a tool call works in, for any brand\'s tools', () => {
  assert.deepEqual(foldersInTool({ file_path: 'C:/w/app/src/x.js' }, 'C:/w', 'win32'), ['C:/w/app/src']);
  assert.deepEqual(foldersInTool({ files: ['/w/a/x.js', '/w/b/y.js'], file_path: '/w/a/x.js, /w/b/y.js' }, '/w', 'linux'), ['/w/a', '/w/b']);
  assert.deepEqual(foldersInTool({ command: 'cd /c/w/app && git commit -m x' }, 'C:/w', 'win32').slice(-1).map(fwd), ['C:/w/app']);
  assert.deepEqual(foldersInTool({ file_path: 'relative.txt' }, '/w', 'linux'), []);
  assert.equal(osPath('/c/Projects/x', 'win32'), 'C:/Projects/x');
  assert.equal(osPath('/c/Projects/x', 'darwin'), '/c/Projects/x');
});

test('numstat sums and the summary line', () => {
  const s = numstat('3\t1\ta.js\n-\t-\tpic.png\n10\t0\tdir/{a => b}.js\n');
  assert.deepEqual([s.files, s.add, s.del], [3, 13, 1]);
  assert.equal(s.list[1].bin, true);
  assert.equal(summaryText(s), '3 files +13 −1');
  assert.equal(summaryText({ files: 1, add: 2, del: 0 }), '1 file +2 −0');
  assert.equal(summaryText({ files: 0 }), 'no file changes');
});
