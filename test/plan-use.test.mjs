// Plans on by default, carried only by sessions that use one (#605): who gets the full plan rules and tools, the two
// lines everyone else gets, the card that offers a plan, and the session menu item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plansOnFor, planUse, PLAN_HINT, planOfferDue, USE_PLAN_TEXT, closePlanOffers, expirePlanOffers, unwatchedRun, expireUnwatchedPlanOffers } from '../plan-use.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const plansMd = fs.readFileSync(path.join(root, 'prompts', 'optional', 'plans.md'), 'utf8');

test('plans are on for a desk that never chose, and off for one that chose none or a plan folder', () => {
  assert.equal(plansOnFor(undefined), true);
  assert.equal(plansOnFor(''), true);
  assert.equal(plansOnFor('docket'), true);
  assert.equal(plansOnFor('none'), false);
  assert.equal(plansOnFor('folder'), false);
});

test('a coordinator, a task holder and a child of a coordinator get the full rules and tools; others the short ones', () => {
  assert.equal(planUse({ on: true, own: true }), 'full', 'coordinates a plan');
  assert.equal(planUse({ on: true, holds: true }), 'full', 'holds a task');
  assert.equal(planUse({ on: true, parentOwns: true }), 'full', 'started by a coordinator, so it can claim its task');
  assert.equal(planUse({ on: true }), 'short', 'a plain session on a plans-on desk');
  assert.equal(planUse({ on: false, own: true }), 'none', 'plans off: nothing at all');
});

test('the short rules are two lines, far smaller than plans.md, and say how to start a plan', () => {
  const body = PLAN_HINT.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(body.length, 1, 'one paragraph under the heading');
  assert.ok(PLAN_HINT.length < plansMd.length / 4, `${PLAN_HINT.length} bytes against plans.md's ${plansMd.length}`);
  assert.match(PLAN_HINT, /mcp__portal__plan_create/);
  assert.match(PLAN_HINT, /mcp__portal__plan_claim_task/);
});

test('the server gives plans.md only to sessions that use a plan, and the short rules to the rest', () => {
  assert.match(server, /return use === 'full' \? optionalPrompt\('plans\.md'\) : use === 'short' \? PLAN_HINT : '';/);
  assert.match(server, /parentOwns: !!pid && all\.some\(\(p\) => p\.coordinator === pid\)/);
});

test('a session without a plan gets one-line plan tool descriptions and no argument notes', () => {
  const defs = server.slice(server.indexOf('function planToolDefs'), server.indexOf('function portalToolDefs'));
  assert.match(defs, /const full = planUseOf\(parent\) === 'full';/);
  assert.match(defs, /const d = \(t, text\) => full \? t\.describe\(text\) : t;/);
  // Every tool's description goes through say(long, short), and every short one is one short line.
  const tools = defs.match(/tool\('plan_\w+',/g);
  assert.equal(tools.length, 12);
  const shorts = [...defs.matchAll(/say\("(?:[^"\\]|\\.)*",\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1\)/g)].map((m) => m[2]);
  assert.equal(shorts.length, 12, 'each plan tool has a short description');
  for (const s of shorts) assert.ok(s.length <= 110 && !s.includes('\n'), s);
  assert.equal(defs.match(/\.describe\(/g).length, 1, 'argument notes only through d(), so a plain session gets none');
});

test('the first plan tool a session without the rules calls hands it plans.md, once', () => {
  const fn = server.slice(server.indexOf('function withPlanRules'), server.indexOf('// The card that offers a plan'));
  assert.match(fn, /ls\.planRules !== 'short'/);
  assert.match(fn, /ls\.planRules = 'given';/);
  assert.match(fn, /optionalPrompt\('plans\.md'\)/);
  assert.match(server, /const reply = \(text, isError = false\) => withPlanRules\(parent,/);
});

test('the card that offers a plan shows once, with two child sessions open together, and never with a plan', () => {
  assert.equal(planOfferDue({ on: true, openChildren: 1 }), false, 'one child is not enough');
  assert.equal(planOfferDue({ on: true, openChildren: 2 }), true, 'a second child while the first is open');
  assert.equal(planOfferDue({ on: true, openChildren: 3, offered: true }), false, 'shown once: Not now is remembered');
  assert.equal(planOfferDue({ on: true, own: true, openChildren: 2 }), false, 'it already has a plan');
  assert.equal(planOfferDue({ on: false, openChildren: 2 }), false, 'plans off');
  // The app checks after each child the session starts (not the ones the user started under it), counting the open ones.
  const start = server.slice(server.indexOf('function startChild'), server.indexOf('function updateCard'));
  assert.doesNotMatch(start, /childStarts/);
  assert.match(start, /if \(ps\) offerPlan\(ps\);/);
  assert.match(server, /rec\.planOffered = true;/);
  assert.match(server, /open = openKidsOf\(s\.id\);\r?\n  if \(!rec \|\| !planOfferDue\(\{ on: plansOn\(client\), own: !!sessionPlans\(client, s\.id\)\.own, openChildren: open,/);
});

test('children started one after another never bring the card; overlapping ones do (#1350)', () => {
  // A fix child, closed, then one follow-up child: at each start only one child is open.
  let offered = false;
  for (const open of [1, 1]) offered ||= planOfferDue({ on: true, openChildren: open, offered });
  assert.equal(offered, false, 'sequential children');
  // A second child started while the first is still open.
  offered = false;
  for (const open of [1, 2]) offered ||= planOfferDue({ on: true, openChildren: open, offered });
  assert.equal(offered, true, 'overlapping children');
  // Open = live, not ended and not archived: closing (archiving) or ending a child takes it out of the count.
  const fn = server.slice(server.indexOf('function openKidsOf'), server.indexOf('function expirePlanOfferOf'));
  assert.match(fn, /c\.parentId === id && c\.status !== 'ended' && !state\.sessions\[c\.id\]\?\.archived/);
});

test('an open plan card expires once none of its children is open, or the session is done with none open (#1350)', () => {
  const card = () => ({ ev: { k: 'plan-offer', id: 'p1', state: 'open' } });
  const still = [card()];
  assert.deepEqual(expirePlanOffers(still, 1), [], 'a child is still open');
  assert.equal(still[0].ev.state, 'open');
  const gone = [card(), { ev: { k: 'plan-offer', id: 'p0', state: 'dismissed' } }, { ev: { k: 'handoff', state: 'open' } }];
  const evs = expirePlanOffers(gone, 0);
  assert.deepEqual(evs.map((e) => e.id), ['p1'], 'only the open plan card');
  assert.equal(gone[0].ev.state, 'expired');
  assert.equal(gone[1].ev.state, 'dismissed', 'a card already answered stays as it was');
  assert.equal(gone[2].ev.state, 'open', 'other cards are left alone');
  // The app checks when a child changes (closes, is archived or ended) and when the session marks its turn done.
  assert.match(server, /function pushParentOf\(id\) \{\r?\n  const c = live\.get\(id\);\r?\n  expirePlanOfferOf\(/);
  assert.match(server, /if \(label === 'done'\) expirePlanOfferOf\(parent\.id\);/);
  assert.match(page, /st === 'expired' \? 'Keep these sessions in a plan\? Closed: none of its sessions is open any more'/);
});

test('the page draws the card, and Use a plan and the session menu item both ask the session for a plan', () => {
  assert.match(page, /case 'plan-offer': \{/);
  assert.match(page, /Keep these sessions in a plan\?/);
  assert.match(page, /data-act="use"\$\{tip\('poffer-use'\)\}>Use a plan</);
  assert.match(page, /data-act="no"\$\{tip\('poffer-no'\)\}>Not now</);
  assert.match(page, /if \(t\.dataset\.act === 'use'\) return usePlan\(id, t\.dataset\.poffer\);/);
  assert.match(page, /if \(act === 'use-plan'\) await usePlan\(id\);/);
  assert.match(page, /\/api\/sessions\/\$\{id\}\/use-plan\?client=/);
  assert.match(server, /if \(action === 'use-plan' && req\.method === 'POST'\)/);
  assert.match(server, /await noticeToSession\(client\.id, id, USE_PLAN_TEXT, \{ byPerson: true \}\);/); // the person pressed it: counts as them acting (#637)
  assert.match(USE_PLAN_TEXT, /mcp__portal__plan_create/);
});

// sessionMenuItems from the page, on made-up facts.
function menu(f) {
  const fn = page.slice(page.indexOf('// ---------- session menu'), page.indexOf('// A toggle shows ✓ while on'));
  return new Function(fn + '\nreturn sessionMenuItems;')()(f).map((i) => i[0]);
}
test('the session menu has Use a plan for this work only on a plans-on desk, for a session with no plan', () => {
  const base = { archived: false, live: true, cwd: 'C:/x', editors: [], soundOn: true };
  assert.ok(menu({ ...base, plansOn: true, hasPlan: false }).includes('use-plan'));
  assert.ok(!menu({ ...base, plansOn: true, hasPlan: true }).includes('use-plan'), 'it already coordinates one');
  assert.ok(!menu({ ...base, plansOn: false }).includes('use-plan'), 'plans off or a plan folder');
  assert.ok(!menu({ ...base, archived: true, plansOn: true }).includes('use-plan'), 'archived');
  const facts = page.slice(page.indexOf('function sessionMenuFacts'), page.indexOf('function openSessionMenu'));
  assert.match(facts, /plansOn: plansOnDesk\(S\.client\)/);
  assert.match(page, /const plansOnDesk = \(id\) => \{ const c = S\.clients\.find\(\(x\) => x\.id === id\); return !!c && !c\.remote && !\['none', 'folder'\]\.includes\(c\.planSystem\); \};/);
});

test('a session that makes its own plan has its open plan-offer cards closed, however the plan came (#839)', () => {
  const open = { k: 'plan-offer', id: 'planoffer_a', state: 'open' }, dismissed = { k: 'plan-offer', id: 'planoffer_b', state: 'dismissed' };
  const other = { k: 'offer', id: 'o1', state: 'open' };
  const cards = [{ ev: open }, { ev: dismissed }, { ev: other }];
  assert.deepEqual(closePlanOffers(cards, false), [], 'no plan of its own: nothing closes');
  assert.equal(open.state, 'open');
  assert.deepEqual(closePlanOffers(cards, true), [open], 'only the open plan-offer changes');
  assert.equal(open.state, 'planned');
  assert.equal(dismissed.state, 'dismissed');
  assert.equal(other.state, 'open', 'other cards stay as they are');
  assert.deepEqual(closePlanOffers(cards, true), [], 'already closed');
  // Wired where a plan gets a coordinator (plansChanged covers plan_create and plan_take_over), on a handoff, and for
  // cards saved open before this, at start; the page says so on the closed card.
  assert.match(server, /broadcast\(\{ t: 'plans', client: client\.id \}\);\r?\n  closePlanOffersOf\(client, plan\?\.coordinator\);/);
  assert.match(server, /closePlanOffersOf\(client, next\.id\);/);
  assert.match(server, /for \(const p of plansOf\(c\)\.list\(\)\) closePlanOffersOf\(c, p\.coordinator\)/);
  assert.match(page, /st === 'planned' \? 'This session made a plan'/);
});

test('a session that says its child sessions need no plan never gets the card (#1086)', () => {
  assert.equal(planOfferDue({ on: true, openChildren: 2, noPlan: true }), false, 'no_plan on its start');
  assert.equal(planOfferDue({ on: true, openChildren: 5, noPlan: true }), false, 'later children too');
  // start_session keeps the flag on the parent's record before the child starts, and offerPlan reads it from there.
  const tool = server.slice(server.indexOf("tool('start_session'"), server.indexOf("tool('propose_handoff'"));
  assert.match(tool, /no_plan: z\.boolean\(\)\.optional\(\)/);
  assert.match(tool, /if \(noPlan && state\.sessions\[parent\.id\]\) \{ state\.sessions\[parent\.id\]\.noPlan = true; saveState\(\); \}/);
  assert.ok(tool.indexOf('.noPlan = true') < tool.indexOf('startChild(parent'), 'set before startChild offers the card');
  assert.match(server, /offered: !!rec\.planOffered, noPlan: !!rec\.noPlan[,}]/);
});

test('no plan card in an agent, autopilot or schedule run, nor in any session under one (#1868)', () => {
  assert.equal(planOfferDue({ on: true, openChildren: 2, unwatched: true }), false, 'no one watches the run');
  assert.equal(planOfferDue({ on: true, openChildren: 2, unwatched: false }), true, 'unchanged without it');
  const sessions = {
    run: { agentId: 'hank' }, kid: { parentId: 'run' }, grandkid: { parentId: 'kid' },
    pilot: { pilotRun: true }, sched: { scheduleId: 'daily' }, schedKid: { parentId: 'sched' },
    mine: {}, myKid: { parentId: 'mine' },
  };
  for (const id of ['run', 'kid', 'grandkid', 'pilot', 'sched', 'schedKid']) assert.equal(unwatchedRun(id, sessions), true, id);
  for (const id of ['mine', 'myKid', 'missing']) assert.equal(unwatchedRun(id, sessions), false, id);
  assert.equal(unwatchedRun('a', { a: { parentId: 'b' }, b: { parentId: 'a' } }), false, 'a loop in parents ends');
  // Both the card and start_session's note ask it.
  assert.match(server, /noPlan: !!rec\.noPlan, unwatched: unwatchedRun\(s\.id, state\.sessions\) \}\)\) return;/);
});

test('plan cards already open on such runs close as expired when the app starts (#1868)', () => {
  const open = (id) => ({ ev: { k: 'plan-offer', id, state: 'open' } });
  const sessions = {
    run: { agentId: 'hank', cards: [open('p1'), { ev: { k: 'handoff', state: 'open' } }] },
    kid: { parentId: 'run', cards: [open('p2'), { ev: { k: 'plan-offer', id: 'p3', state: 'dismissed' } }] },
    mine: { cards: [open('p4')] },
  };
  assert.deepEqual(expireUnwatchedPlanOffers(sessions).map((e) => e.id), ['p1', 'p2']);
  assert.equal(sessions.run.cards[0].ev.state, 'expired');
  assert.equal(sessions.run.cards[1].ev.state, 'open', 'other cards are left alone');
  assert.equal(sessions.kid.cards[1].ev.state, 'dismissed');
  assert.equal(sessions.mine.cards[0].ev.state, 'open', 'a session the user watches keeps its card');
  assert.deepEqual(expireUnwatchedPlanOffers(sessions), [], 'nothing left the second time');
  assert.match(server, /if \(state\.sessions && expireUnwatchedPlanOffers\(state\.sessions\)\.length\) setTimeout\(\(\) => saveState\(\), 0\);/);
});
