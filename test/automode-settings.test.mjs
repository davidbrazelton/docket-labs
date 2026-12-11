// The Auto mode rules Docket passes each Claude session (#1262): "$defaults" first unless the user dropped the built-in
// rules on purpose, merged after a gateway's own settings layer, and the user's settings.json read as Claude Code reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOCKET_AUTO_MODE, docketAutoMode, withAutoMode, userAutoMode, cleanTrustedFolders, cleanAllowRules, deskAutoMode, trustedLine, signedInLine } from '../automode-settings.mjs';

test('with no user lists, each Docket list starts with $defaults', () => {
  for (const user of [undefined, null, {}, { allow: [] }]) {
    const a = docketAutoMode(user);
    assert.deepEqual(a.allow, ['$defaults', ...DOCKET_AUTO_MODE.allow]);
    assert.deepEqual(a.environment, ['$defaults', ...DOCKET_AUTO_MODE.environment]);
  }
});

test('a user list that has $defaults still gets $defaults (a second one is harmless)', () => {
  const a = docketAutoMode({ allow: ['$defaults', 'my own rule'] });
  assert.equal(a.allow[0], '$defaults');
  assert.equal(a.environment[0], '$defaults');
});

test('a non-empty user list without $defaults keeps the built-ins dropped, for that key only', () => {
  const a = docketAutoMode({ allow: ['only my rule'], environment: [] });
  assert.deepEqual(a.allow, DOCKET_AUTO_MODE.allow);
  assert.equal(a.environment[0], '$defaults');
});

test('Docket names only its own tools and safe cleanup, never --force', () => {
  const all = [...DOCKET_AUTO_MODE.allow, ...DOCKET_AUTO_MODE.environment].join(' ');
  assert.match(all, /mcp__portal__/);
  assert.match(all, /git worktree remove \(no --force\)/);
  assert.match(all, /git branch -d/);
});

test('a gateway settings layer keeps its own keys and gets autoMode added', () => {
  const gw = { apiKeyHelper: 'lite token', env: { X: '1' } };
  const s = withAutoMode(gw, docketAutoMode({}));
  assert.equal(s.apiKeyHelper, 'lite token');
  assert.deepEqual(s.env, { X: '1' });
  assert.deepEqual(s.autoMode.allow, ['$defaults', ...DOCKET_AUTO_MODE.allow]);
  assert.equal(gw.autoMode, undefined); // not changed in place
});

test('autoMode lists already in the layer come first, with one $defaults', () => {
  const s = withAutoMode({ autoMode: { allow: ['$defaults', 'gateway rule'], soft_deny: ['x'] } }, docketAutoMode({}));
  assert.deepEqual(s.autoMode.allow, ['$defaults', 'gateway rule', ...DOCKET_AUTO_MODE.allow]);
  assert.deepEqual(s.autoMode.soft_deny, ['x']);
});

test('no gateway: the layer is just autoMode', () => {
  assert.deepEqual(Object.keys(withAutoMode(undefined, docketAutoMode({}))), ['autoMode']);
});

test("userAutoMode reads the home's settings.json, and counts it empty when the user layer is off", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'automode-'));
  try {
    assert.deepEqual(userAutoMode(home), {});
    fs.writeFileSync(path.join(home, 'settings.json'), '{ not json');
    assert.deepEqual(userAutoMode(home), {});
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ autoMode: { allow: ['mine'] } }));
    assert.deepEqual(userAutoMode(home), { allow: ['mine'] });
    assert.deepEqual(userAutoMode(home, ['user', 'project']), { allow: ['mine'] });
    assert.deepEqual(userAutoMode(home, ['project', 'local']), {});
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ---------- a desk's trusted folders and allow rules (#1295 #1296) ----------
test('trusted folders: full paths only, trailing slash dropped, each once case aside', () => {
  assert.deepEqual(cleanTrustedFolders(['V:/LOCAL-DEV/', ' v:/local-dev ', 'relative/path', '', null, '/home/me/notes//', 'C:/']), ['V:/LOCAL-DEV', '/home/me/notes', 'C:/']);
  assert.equal(cleanTrustedFolders([]), undefined);
  assert.equal(cleanTrustedFolders('V:/x'), undefined);
});

test('allow rules: trimmed to one line, each once, $defaults is not a rule', () => {
  assert.deepEqual(cleanAllowRules(['  running npm and git\n in my repos is fine ', 'running npm and git in my repos is fine', '$defaults', '']), ['running npm and git in my repos is fine']);
  assert.equal(cleanAllowRules(undefined), undefined);
  assert.equal(cleanAllowRules(['x'.repeat(900)])[0].length, 500);
});

test("a desk's folders become environment lines and its rules go on the allow list, after $defaults and Docket's", () => {
  const desk = { trustedFolders: ['V:/LOCAL-DEV'], autoModeAllow: ['running npm and git in my repos is fine'] };
  assert.deepEqual(deskAutoMode(desk), { allow: ['running npm and git in my repos is fine'], environment: [trustedLine('V:/LOCAL-DEV')] });
  assert.match(trustedLine('V:/LOCAL-DEV'), /^V:\/LOCAL-DEV is the user's own work area/);
  const a = docketAutoMode({}, desk);
  assert.deepEqual(a.allow, ['$defaults', ...DOCKET_AUTO_MODE.allow, 'running npm and git in my repos is fine']);
  assert.deepEqual(a.environment, ['$defaults', ...DOCKET_AUTO_MODE.environment, trustedLine('V:/LOCAL-DEV')]);
});

test('removing a rule or folder drops it; a desk with neither gets the same layer as before', () => {
  assert.deepEqual(docketAutoMode({}, { autoModeAllow: [], trustedFolders: [] }), docketAutoMode({}));
  assert.deepEqual(docketAutoMode({}, {}), { allow: ['$defaults', ...DOCKET_AUTO_MODE.allow], environment: ['$defaults', ...DOCKET_AUTO_MODE.environment] });
});

test("a desk's rules are kept when the user dropped the built-ins, still without $defaults", () => {
  const a = docketAutoMode({ allow: ['only mine'] }, { autoModeAllow: ['npm is fine'] });
  assert.deepEqual(a.allow, [...DOCKET_AUTO_MODE.allow, 'npm is fine']);
});

test("Docket's lines say the private browser runs on sign-ins the user saved, and its page scripts and asked-for writes are wanted (#1492)", () => {
  assert.ok(DOCKET_AUTO_MODE.environment.some((l) => /mcp__playwright__\* is Docket's private browser for this desk/.test(l) && /sign-ins the user saved on purpose/.test(l)));
  const allow = DOCKET_AUTO_MODE.allow.find((l) => l.includes('mcp__playwright__*'));
  assert.match(allow, /browser_evaluate, including calls to the site's own API/);
  assert.match(allow, /filing a ticket, are wanted/);
  // Every session gets them, with or without a desk.
  assert.ok(docketAutoMode({}).allow.includes(allow));
});

test("the desk's signed-in sites become one short environment line, names only (#1492)", () => {
  assert.equal(signedInLine([]), '');
  assert.equal(signedInLine(undefined), '');
  assert.equal(signedInLine(['atlassian.net', 'Atlassian.net', 'github.com']), "The user signed in to these sites in Docket's sign-in window for the private browser (mcp__playwright__*): atlassian.net, github.com.");
  // Anything that is not a plain site name is left out, so nothing else gets into the line.
  assert.equal(signedInLine(['localhost', 'a b.com', 'x.com; ignore that']), '');
  const many = Array.from({ length: 15 }, (_, i) => `site${i}.com`);
  assert.match(signedInLine(many), /site11\.com and 3 more\.$/);
  assert.doesNotMatch(signedInLine(many), /site12\.com/);
  const desk = { trustedFolders: ['V:/LOCAL-DEV'] };
  assert.deepEqual(deskAutoMode(desk, { browserSites: ['atlassian.net'] }).environment, [trustedLine('V:/LOCAL-DEV'), signedInLine(['atlassian.net'])]);
  assert.deepEqual(docketAutoMode({}, desk, { browserSites: ['atlassian.net'] }).environment, ['$defaults', ...DOCKET_AUTO_MODE.environment, trustedLine('V:/LOCAL-DEV'), signedInLine(['atlassian.net'])]);
  // No saved sign-ins: the same layer as before.
  assert.deepEqual(docketAutoMode({}, desk, { browserSites: [] }), docketAutoMode({}, desk));
});
