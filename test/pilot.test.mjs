// Tests for the autopilot's rules (pilot.mjs, #821), as kept for agents (#1399) since its guessing was retired (#1423):
// the level the rules give an item, the hard stops, a desk's rules as its page shows them, the daily limit, and the
// history of its past runs. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, STOPS, DEFAULT_RULES, cleanRules, permissionStops, itemStops, ruleFor, OWN_RUN, FROM_COMPUTER, migratePilot,
  runsToArchive, RUN_KEEP_MS, runsByDay, CAP_DEFAULT, deskCap, spentToday, openWaiting } from '../pilot.mjs';
import * as pilot from '../pilot.mjs';

const perm = (command, extra = {}) => ({ id: 'permission:1', kind: 'permission', desk: 'acme', tool: 'Bash', input: { command }, ...extra });
const level = (rules, item, own) => ruleFor(rules, item, own).level;

test('the guessing is gone: no suggest level, no learning, no runs to start', () => {
  for (const name of ['mayAnswer', 'maySuggest', 'promotable', 'confidence', 'learnLine', 'shadowOf', 'runSteps', 'runBrief', 'batchDelay', 'offerDesks', 'quickEngaged', 'pilotState', 'upgradeRules'])
    assert.equal(pilot[name], undefined, name);
  assert.ok(!Object.values(DEFAULT_RULES.kinds).includes('suggest'));
});

test('the safe defaults: permission prompts go ahead, every other kind and every hard stop asks', () => {
  assert.equal(level(DEFAULT_RULES, perm('npm test')), 'allow');
  for (const kind of Object.keys(KINDS).filter((k) => k !== 'permission')) assert.equal(level(DEFAULT_RULES, { kind, desk: 'acme' }), 'ask', kind);
  for (const st of Object.keys(STOPS)) assert.equal(DEFAULT_RULES.stops[st], 'ask', st);
});

test('suggest, the old learning level, reads as ask wherever it was saved', () => {
  const r = cleanRules({ kinds: { plan: 'suggest', card: 'allow' }, stops: { delete: 'suggest' }, desks: { a: { kinds: { offer: 'suggest' } } } });
  assert.deepEqual([r.kinds.plan, r.kinds.card, r.stops.delete, r.desks.a.kinds.offer], ['ask', 'allow', 'ask', 'ask']);
  assert.equal(level({ kinds: { handoff: 'suggest' } }, { kind: 'handoff', desk: 'acme' }), 'ask');
});

test('a merge stays with the person unless the rules name it', () => {
  const merge = { id: 'merge:s1:12', kind: 'merge', desk: 'acme' };
  assert.equal(level(DEFAULT_RULES, merge), 'ask');
  // allowing the kind alone is not enough: the hard stop still holds it
  const r = ruleFor({ kinds: { merge: 'allow' } }, merge);
  assert.equal(r.level, 'ask');
  assert.match(r.why, /hard stop: merging/);
  assert.equal(level({ kinds: { merge: 'allow' }, stops: { merge: 'allow' } }, merge), 'allow');
});

test('a permission prompt that hits a hard stop stays with the person', () => {
  const cases = {
    'gh pr merge 12 --squash': 'merge',
    'git push origin master': 'merge',
    'rm -rf build': 'delete',
    'Remove-Item -Recurse C:/x': 'delete',
    'git reset --hard origin/master': 'delete',
    'git push --force': 'delete',
    'gh auth token -u someone': 'secrets',
    'cat .env': 'secrets',
    'curl -X POST https://example.com/hook -d x': 'outside',
    'git push -u origin feature': 'push',
    'gh pr create --title x --body y': 'push',
    'gh issue comment 3 --body hi': 'outside',
    'npm publish': 'outside',
    'stripe charges create': 'money',
  };
  for (const [command, stop] of Object.entries(cases)) {
    assert.ok(permissionStops('Bash', { command }).includes(stop), `${command} -> ${stop}`);
    assert.equal(level({ kinds: { permission: 'allow' } }, perm(command)), 'ask', command);
  }
  for (const command of ['npm test', 'git status', 'ls -la', 'node --test test/pilot.test.mjs', 'git log --oneline -5', 'gh pr view 12', 'git diff']) {
    assert.deepEqual(permissionStops('Bash', { command }), [], command);
  }
});

test('connected services that send, spend or delete are hard stops; reading them is not', () => {
  assert.ok(permissionStops('mcp__claude_ai_Gmail__send_message', {}).includes('outside'));
  assert.ok(permissionStops('mcp__claude_ai_Slack__slack_send_message', {}).includes('outside'));
  assert.ok(permissionStops('mcp__claude_ai_Google_Drive__trash_file', {}).includes('delete'));
  assert.ok(permissionStops('mcp__portal__recycle', { paths: ['C:/x'] }).includes('delete'));
  assert.ok(permissionStops('mcp__portal__ask_desk', {}).includes('remote'));
  assert.deepEqual(permissionStops('mcp__claude_ai_Gmail__search_threads', {}), []);
  assert.deepEqual(permissionStops('mcp__portal__list_sessions', {}), []);
  assert.deepEqual(permissionStops('mcp__playwright__browser_click', {}), []);
  assert.ok(permissionStops('Write', { file_path: 'C:/work/.env' }).includes('secrets'));
  assert.ok(permissionStops('Read', { file_path: '/home/x/.ssh/id_rsa' }).includes('secrets'));
  assert.deepEqual(permissionStops('Edit', { file_path: 'C:/work/server.mjs' }), []);
});

test('deny declines; a hard stop set to deny lets an allowed kind be declined only', () => {
  assert.equal(level({ kinds: { card: 'deny' } }, { kind: 'card', desk: 'acme' }), 'deny');
  const rm = perm('rm -rf build');
  assert.equal(level({ kinds: { permission: 'allow' }, stops: { delete: 'deny' } }, rm), 'deny');
  assert.equal(level({ stops: { delete: 'allow' } }, rm), 'allow');
});

test("a desk's own rules lie over the general ones", () => {
  const rules = { kinds: { permission: 'allow' }, desks: { globex: { kinds: { permission: 'ask' } }, acme: { stops: { push: 'allow' } } } };
  assert.equal(level(rules, perm('npm test', { desk: 'globex' })), 'ask');
  assert.equal(level(rules, perm('npm test', { desk: 'acme' })), 'allow');
  assert.equal(level(rules, perm('git push -u origin x', { desk: 'acme' })), 'allow');
  assert.equal(level(rules, perm('git push -u origin x', { desk: 'other' })), 'ask');
});

test('a rules file in any shape is made safe', () => {
  assert.deepEqual(cleanRules(null), { ...DEFAULT_RULES, desks: {} });
  const r = cleanRules({ kinds: { permission: 'yes', merge: 'allow', bogus: 'allow' }, stops: { merge: 'allow', other: 'allow' }, desks: { a: { kinds: { card: 'allow', x: 'allow' }, stops: 'no' } } });
  assert.equal(r.kinds.permission, 'allow', 'a level it does not know keeps the default');
  assert.equal(r.kinds.merge, 'allow');
  assert.equal(r.kinds.bogus, undefined);
  assert.equal(r.stops.merge, 'allow');
  assert.equal(r.stops.other, undefined);
  assert.deepEqual(r.desks.a, { kinds: { card: 'allow' }, stops: {} });
});

test('every item kind maps to its hard stops', () => {
  assert.deepEqual(itemStops({ kind: 'merge' }), ['merge']);
  assert.deepEqual(itemStops({ kind: 'signin' }), ['signin']);
  assert.deepEqual(itemStops({ kind: 'cross' }), ['remote']);
  assert.deepEqual(itemStops({ kind: 'remote' }), ['remote']);
  assert.deepEqual(itemStops({ kind: 'offer' }), []);
  assert.equal(level(DEFAULT_RULES, perm('ls')), 'allow');
  for (const k of Object.values(KINDS)) assert.ok(k.decline === null || k.answers.includes(k.decline));
});

test('what a pilot run raised itself, and a card from another computer, stay with the person whatever the rules say', () => {
  const all = { kinds: Object.fromEntries(Object.keys(KINDS).map((k) => [k, 'allow'])), stops: Object.fromEntries(Object.keys(STOPS).map((k) => [k, 'allow'])) };
  const runs = new Set(['run1']), own = (i) => runs.has(i.session);
  for (const kind of Object.keys(KINDS)) assert.equal(level(all, { kind, desk: 'acme', session: 'run1' }, own), 'ask', kind);
  assert.equal(ruleFor(all, perm('ls', { desk: 'acme', session: 'run1' }), own).why, OWN_RUN);
  assert.equal(level(DEFAULT_RULES, perm('npm test', { desk: 'acme', session: 'work' }), own), 'allow');
  const far = { kind: 'inbox', desk: 'acme', fromComputer: 'LAPTOP' };
  assert.equal(ruleFor(all, far).why, FROM_COMPUTER);
  assert.equal(level(all, far), 'ask');
  assert.equal(level(all, { kind: 'inbox', desk: 'acme' }), 'allow'); // one from a desk on this computer goes by the rules
});

test('the move to per desk: enabled stays, no desk engaged, the Autopilot desk archived and dropped, runs on desks kept (#973)', () => {
  const sessions = { a1: { client: 'ap', pilotRun: 't1' }, a2: { client: 'ap' }, a3: { client: 'ap', archived: true }, r1: { client: 't1', pilotRun: 't1' }, w1: { client: 't1' } };
  const old = { on: true, desk: 'ap', brand: 'grok', gear: 'full', session: null, going: { t1: { id: 'r1', at: 1, host: 't1' }, t2: { id: 'a1', at: 1, host: 'ap' } },
    runs: [{ id: 'r1' }], suggestions: { 'card:1': { answer: 'start' } }, history: { at: 1, count: 3 } };
  const m = migratePilot(old, sessions);
  assert.equal(m.changed, true);
  assert.deepEqual(m.archive, ['a1', 'a2'], "every session of the Autopilot desk not archived yet, none of another desk's");
  assert.equal(m.dropDesk, 'ap');
  assert.deepEqual(m.pilot, { on: true, going: { t1: { id: 'r1', at: 1, host: 't1' } }, runs: [{ id: 'r1' }], suggestions: { 'card:1': { answer: 'start' } }, history: { at: 1, count: 3 },
    engaged: {}, perDesk: true, movedNote: true });
  assert.deepEqual(migratePilot(m.pilot, sessions), { pilot: m.pilot, archive: [], dropDesk: null, changed: false });
  assert.deepEqual(migratePilot(undefined, sessions).changed, false);
});

test('finished runs stay a week in the list, then are archived', () => {
  const now = 100 * RUN_KEEP_MS, old = now - RUN_KEEP_MS - 1, fresh = now - 1000;
  const sessions = { a: { client: 'ap', createdAt: old }, b: { client: 'ap', createdAt: fresh }, d: { client: 'acme', createdAt: old } };
  assert.deepEqual(runsToArchive(sessions, [], now), [], "a desk's own work is never archived as a run");
  const desks = { ...sessions, g: { client: 'acme', createdAt: old, pilotRun: 'acme' }, h: { client: 'acme', createdAt: old, pilotRun: 'acme', archived: true }, i: { client: 'acme', createdAt: fresh, pilotRun: 'acme' } };
  assert.deepEqual(runsToArchive(desks, [], now), ['g']);
  assert.deepEqual(runsToArchive(desks, undefined, now), ['g']);
  assert.deepEqual(runsToArchive(undefined, null, now), []);
});

test("a desk's runs by day, newest first, each day with its cost", () => {
  const day = (t) => `d${Math.floor(t / 10)}`;
  const days = runsByDay([{ id: 'a', at: 1, cost: 0.1 }, { id: 'b', at: 12, cost: 0.2 }, { id: 'c', at: 15, cost: 0.05 }, { id: 'd', at: 3 }], day);
  assert.deepEqual(days.map((d) => [d.day, d.cost, d.runs.map((r) => r.id)]), [['d1', 0.25, ['c', 'b']], ['d0', 0.1, ['d', 'a']]]);
  assert.deepEqual(runsByDay(undefined), []);
});

test("a desk's daily limit: its own, else the default; today's spend counts only today's runs", () => {
  assert.equal(CAP_DEFAULT, 5);
  assert.equal(deskCap(undefined, 'd'), 5);
  assert.equal(deskCap({ d: 2.5 }, 'd'), 2.5);
  assert.equal(deskCap({ d: 0 }, 'd'), 0);
  assert.equal(deskCap({ d: -1, e: 'x' }, 'd'), 5, 'a bad value is the default');
  const day = (t) => (t < 100 ? 'yesterday' : 'today');
  assert.equal(spentToday([{ at: 50, cost: 9 }, { at: 150, cost: 1.25 }, { at: 160, cost: 2.5 }, { at: 170 }], 200, day), 3.75);
  const now = Date.now();
  assert.equal(spentToday([{ at: now - 2 * 86400e3, cost: 3 }, { at: now, cost: 0.5 }], now), 0.5);
});

test('what waits from cards and sign-ins leaves out archived sessions (#984)', () => {
  const p = (id, client, parentId, state = 'open') => ({ client, parentId, ev: { id, state } });
  const h = (id, client, sessionId) => ({ client, sessionId, ev: { id, state: 'open' } });
  const w = openWaiting({ proposals: [p('a', 'd1', 's1'), p('b', 'd1', 's2'), p('c', 'd1', 's1', 'started')], handoffs: [h('x', 'd1', 's2')],
    sessions: { s1: { client: 'd1', needsSignin: [{ site: 'x' }] }, s2: { client: 'd1', needsSignin: [{ site: 'y' }] } }, archived: (desk, id) => id === 's2' });
  assert.deepEqual(w.proposals.map((x) => x.ev.id), ['a']);
  assert.deepEqual(w.handoffs, []);
  assert.deepEqual(w.signins.map(([id]) => id), ['s1']);
});
