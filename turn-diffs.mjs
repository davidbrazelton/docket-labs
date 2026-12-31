// What each turn changed (#1667): for every git repository a session works in, a snapshot of its working tree when
// a turn starts and when it ends, as git commits that no branch points to. A turn's diff is then one git diff between
// the two, and covers both edits left uncommitted and commits made during the turn. Nothing is copied: a snapshot is a
// tree written from a copy of the repository's own index (so unchanged files are not read again), and the turn's end
// commit is kept alive by one ref, refs/docket/turns/<session>/<n>, which archiving the session deletes.
// Everything git is asked goes through run(cmd, args, { cwd, env, timeout, input, maxBuffer }) => { code, out, err },
// the app's off-thread spawner, so the tests can give it a git of their own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { foldersInCommand } from './links.mjs';

export const REF_ROOT = 'refs/docket/turns';
export const MAX_TURNS = 100; // per session; older ones lose their record and their ref
export const MAX_REPOS = 10; // repositories followed per session, the latest kept
const MAX_UNTRACKED = 500; // a folder with more new files than this snapshots only tracked ones: build output nobody ignored
const MAX_UNTRACKED_BYTES = 5 * 1024 * 1024; // a new file bigger than this is left out of the snapshot
const MAX_DIRS = 20; // folders looked at per turn
export const PATCH_LINES = 6000; // a diff with more changed lines than this sends its file list, and each file on request

// The author of the snapshot commits: never the person's own name, and git needs one even where none is set.
const WHO = { GIT_AUTHOR_NAME: 'Docket', GIT_AUTHOR_EMAIL: 'docket@localhost', GIT_COMMITTER_NAME: 'Docket', GIT_COMMITTER_EMAIL: 'docket@localhost' };
// A snapshot must not hold the repository's own locks (a session's git status or commit could then fail) or ask for anything.
const QUIET = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };

// A folder as git on this computer takes it: Git Bash's /c/Projects is C:/Projects on Windows.
export function osPath(p, platform = process.platform) {
  const s = String(p || '').trim().replace(/^["']|["']$/g, '');
  if (platform === 'win32') { const m = s.match(/^\/([a-z])(\/.*)?$/i); if (m) return `${m[1].toUpperCase()}:${m[2] || '/'}`; }
  return s;
}
const absolute = (p) => /^[a-z]:[\\/]/i.test(p) || p.startsWith('/') || p.startsWith('\\\\');

// The folders one tool call worked in: its shell command's cd and git -C folders, and the folder of each file it
// edited or wrote. Any tool's input is read the same way, so Claude's, Codex's and Grok's tools all count.
export function foldersInTool(input, cwd, platform = process.platform) {
  const out = [];
  if (!input || typeof input !== 'object') return out;
  if (typeof input.command === 'string') {
    const f = foldersInCommand(input.command, cwd);
    out.push(...f.folders, ...(f.last ? [f.last] : []));
  }
  const files = [input.file_path, input.notebook_path, input.path, ...(Array.isArray(input.files) ? input.files : [])];
  for (const f of files) {
    if (typeof f !== 'string' || !f || f.includes(', ')) continue; // Codex joins several into one label; its files list has each
    const p = osPath(f, platform);
    if (absolute(p)) out.push((platform === 'win32' ? path.win32 : path.posix).dirname(p));
  }
  return [...new Set(out.map((d) => osPath(d, platform)).filter(Boolean))];
}

// Sums a git diff --numstat: { files, add, del, list: [{ path, add, del, bin }] }. A binary file counts as a file only.
export function numstat(text) {
  const list = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^(-|\d+)\t(-|\d+)\t(.+)$/);
    if (!m) continue;
    const bin = m[1] === '-';
    list.push({ path: m[3], add: bin ? 0 : Number(m[1]), del: bin ? 0 : Number(m[2]), ...(bin ? { bin: true } : {}) });
  }
  return { files: list.length, add: list.reduce((a, x) => a + x.add, 0), del: list.reduce((a, x) => a + x.del, 0), list };
}

// The one-line summary for the Details panel: "3 files +42 −7".
export const summaryText = (t) => !t ? '' : !t.files ? 'no file changes' : `${t.files} file${t.files === 1 ? '' : 's'} +${t.add} −${t.del}`;

// The base a branch is compared with: the remote's default branch, else master or main.
const BASES = ['origin/HEAD', 'origin/master', 'origin/main', 'master', 'main'];

export function createTurnDiffs({ run, platform = process.platform, tmpDir = os.tmpdir(), env = process.env } = {}) {
  const genv = { ...env, ...QUIET };
  const git = (cwd, args, more = {}) => run('git', args, { cwd, env: { ...genv, ...(more.env || {}) }, timeout: more.timeout || 30000, input: more.input, maxBuffer: more.maxBuffer });
  const ok = (r) => r && r.code === 0;
  const line1 = (r) => (r.out || '').trim().split(/\r?\n/)[0] || '';

  // The repository a folder is in: { root, common } (both absolute, with forward slashes), or null when it is not in
  // one or is gone. Remembered a minute, since one turn asks for the same folders often.
  const repoHit = new Map();
  async function repoOf(dir) {
    const d = osPath(dir, platform);
    if (!d || !absolute(d)) return null;
    const hit = repoHit.get(d);
    if (hit && Date.now() - hit.at < 60000) return hit.repo;
    let repo = null;
    if (fs.existsSync(d)) {
      const r = await git(d, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-path', 'index'], { timeout: 10000 });
      const [root, common, index] = ok(r) ? r.out.trim().split(/\r?\n/) : [];
      if (root && common) repo = { root: root.replace(/\\/g, '/'), common: common.replace(/\\/g, '/'), index };
    }
    repoHit.set(d, { at: Date.now(), repo });
    return repo;
  }

  // The working tree as a tree object, without touching the repository's index: { tree, head } (head '' before the
  // first commit), or null. Tracked files go through a copy of the index, so only files changed since git last looked
  // are read; new files not ignored are added too, unless there are very many or they are big.
  async function treeNow(root) {
    const repo = await repoOf(root);
    if (!repo) return null;
    const tmp = path.join(tmpDir, `docket-turn-${randomUUID()}.index`);
    try {
      try { fs.copyFileSync(repo.index, tmp); } catch {} // no index yet: git starts an empty one
      const e = { env: { GIT_INDEX_FILE: tmp } };
      // at once, so the snapshot is taken as close to the turn's end as can be: a next turn may start straight after
      const [u, o, h] = await Promise.all([git(root, ['add', '-u', '--', '.'], { ...e, timeout: 60000 }),
        git(root, ['ls-files', '-z', '-o', '--exclude-standard'], { maxBuffer: 8 * 1024 * 1024 }), git(root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { timeout: 10000 })]);
      if (!ok(u)) return null;
      const news = ok(o) ? o.out.split('\0').filter((f) => f && !f.endsWith('/')) : [];
      if (news.length && news.length <= MAX_UNTRACKED) {
        const small = news.filter((f) => { try { return fs.statSync(path.join(root, f)).size <= MAX_UNTRACKED_BYTES; } catch { return false; } });
        if (small.length) await git(root, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...e, input: small.join('\0'), timeout: 60000 });
      }
      const w = await git(root, ['write-tree'], e);
      if (!ok(w)) return null;
      return { tree: line1(w), head: ok(h) ? line1(h) : '' };
    } finally { try { fs.rmSync(tmp, { force: true }); } catch {} }
  }
  async function commit(root, tree, parents, message) {
    const r = await git(root, ['commit-tree', tree, ...parents.filter(Boolean).flatMap((p) => ['-p', p]), '-m', message], { env: WHO, timeout: 10000 });
    return ok(r) ? line1(r) : '';
  }

  // A turn starts: the snapshot of each folder's repository. Returns { at, repos: { root: { common, base, head } } }.
  async function start(dirs) {
    const at = Date.now(), repos = {};
    for (const d of dirs.slice(0, MAX_DIRS)) {
      const repo = await repoOf(d);
      if (!repo || repos[repo.root]) continue;
      const now = await treeNow(repo.root);
      const base = now && await commit(repo.root, now.tree, [now.head], 'Docket: working tree when a turn started');
      if (base) repos[repo.root] = { common: repo.common, base, head: now.head, tree: now.tree };
    }
    return { at, repos };
  }

  // A turn ended. began: start()'s answer (or null); dirs: every folder the turn worked in, with the ones it started
  // in. Each repository that changed gets a commit with the start as its first parent (and the turn's last commit as
  // its second, so commits made in the turn stay with it) and the ref ref(root); one that only showed up during the
  // turn is compared with where its HEAD was when the turn started. Returns [{ root, common, ref, tip, files, add,
  // del, commits: [{ sha, subject }] }] for the repositories that changed.
  async function finish(began, dirs, refFor) {
    const out = [], seen = new Set(), startIso = new Date(began?.at || Date.now()).toISOString();
    const roots = [...Object.keys(began?.repos || {})];
    for (const d of dirs.slice(0, MAX_DIRS)) { const r = await repoOf(d); if (r && !roots.includes(r.root)) roots.push(r.root); }
    for (const root of roots) {
      if (seen.has(root)) continue; seen.add(root);
      const repo = began?.repos?.[root] ? { root, common: began.repos[root].common } : await repoOf(root);
      if (!repo || !fs.existsSync(root)) continue;
      const now = await treeNow(root);
      if (!now) continue;
      let base = began?.repos?.[root]?.base, head0 = began?.repos?.[root]?.head;
      if (!base) { // new this turn: HEAD as it was when the turn started, else the first HEAD the folder had
        const at = await git(root, ['rev-parse', '-q', '--verify', `HEAD@{${startIso}}`], { timeout: 10000 });
        base = ok(at) ? line1(at) : '';
        if (!base) { const log = await git(root, ['reflog', 'show', '--format=%H', 'HEAD'], { timeout: 10000 }); base = (ok(log) && log.out.trim().split(/\r?\n/).pop()) || now.head; }
        head0 = base;
        if (!base) continue;
      }
      const was = began?.repos?.[root]?.tree || line1(await git(root, ['rev-parse', `${base}^{tree}`], { timeout: 10000 }));
      if (was === now.tree && head0 === now.head) continue; // nothing changed here
      const tip = await commit(root, now.tree, [base, now.head !== head0 ? now.head : ''], 'Docket: working tree when a turn ended');
      if (!tip) continue;
      const ref = refFor(repo.root);
      if (!ok(await git(root, ['update-ref', ref, tip], { timeout: 10000 }))) continue;
      const st = numstat((await git(root, ['diff', '--numstat', '-M', `${tip}^1`, tip], { maxBuffer: 4 * 1024 * 1024 })).out);
      if (!st.files && head0 === now.head) { await git(root, ['update-ref', '-d', ref], { timeout: 10000 }); continue; } // only an untracked file came and went
      let commits = [];
      if (head0 && now.head && head0 !== now.head) {
        const l = await git(root, ['log', '--format=%h%x09%s', '-n', '30', `${head0}..${now.head}`], { timeout: 10000 });
        if (ok(l)) commits = l.out.split('\n').filter(Boolean).map((x) => { const [sha, ...s] = x.split('\t'); return { sha, subject: s.join('\t').slice(0, 200) }; });
      }
      out.push({ root: repo.root, common: repo.common, ref, tip, files: st.files, add: st.add, del: st.del, commits });
    }
    return out;
  }

  // The diff of one recorded turn in one repository, read from its ref through the shared git folder (the worktree
  // may be gone): { files: numstat list, patch } with patch '' when it is too big, unless file names one file.
  async function turnPatch(common, ref, file) {
    const gd = ['--git-dir', common];
    const tip = await git(path.dirname(common), [...gd, 'rev-parse', '-q', '--verify', ref], { timeout: 10000 });
    if (!ok(tip)) return { error: 'This turn\'s record is gone from the repository.' };
    return diffBetween(path.dirname(common), gd, `${line1(tip)}^1`, line1(tip), file);
  }
  async function diffBetween(cwd, gd, a, b, file) {
    const st = numstat((await git(cwd, [...gd, 'diff', '--numstat', '-M', a, b], { maxBuffer: 8 * 1024 * 1024 })).out);
    const one = file ? ['--', file] : [];
    if (!file && st.add + st.del > PATCH_LINES) return { ...st, patch: '', big: true };
    const p = await git(cwd, [...gd, 'diff', '-M', '--no-color', '--no-ext-diff', a, b, ...one], { maxBuffer: 16 * 1024 * 1024 });
    return { ...st, patch: ok(p) ? p.out : '', ...(ok(p) ? {} : { big: true }) };
  }

  // The whole branch against its base, working tree included: { base, ...diff } or { error }.
  async function branchPatch(root, file) {
    if (!fs.existsSync(root)) return { error: 'This folder is gone.' };
    const branch = line1(await git(root, ['branch', '--show-current'], { timeout: 10000 }));
    let baseName = '', mb = '';
    for (const b of BASES) {
      if (b === branch) continue; // the folder is on master itself: its remote copy may still be a base
      const r = await git(root, ['merge-base', 'HEAD', b], { timeout: 10000 });
      if (ok(r)) { baseName = b === 'origin/HEAD' ? line1(await git(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])) || b : b; mb = line1(r); break; }
    }
    if (!mb) return { error: branch && BASES.includes(branch) ? `This folder is on ${branch} itself, with no remote copy of it to compare with.` : 'No master or main branch to compare with.' };
    const now = await treeNow(root);
    if (!now) return { error: 'Git could not read this folder.' };
    return { base: baseName, branch, ...(await diffBetween(root, [], mb, now.tree, file)) };
  }

  // Archiving: every ref this session left, in each repository it worked in.
  async function drop(commons, sessionId) {
    for (const common of commons) {
      if (!fs.existsSync(common)) continue;
      const gd = ['--git-dir', common];
      const l = await git(path.dirname(common), [...gd, 'for-each-ref', '--format=%(refname)', `${REF_ROOT}/${sessionId}/`], { timeout: 10000 });
      const refs = ok(l) ? l.out.split('\n').map((x) => x.trim()).filter(Boolean) : [];
      if (refs.length) await git(path.dirname(common), [...gd, 'update-ref', '--stdin'], { input: refs.map((r) => `delete ${r}\n`).join(''), timeout: 30000 });
    }
  }
  async function dropRefs(common, refs) {
    if (refs.length && fs.existsSync(common)) await git(path.dirname(common), ['--git-dir', common, 'update-ref', '--stdin'], { input: refs.map((r) => `delete ${r}\n`).join(''), timeout: 30000 });
  }

  return { repoOf, treeNow, start, finish, turnPatch, branchPatch, drop, dropRefs };
}
