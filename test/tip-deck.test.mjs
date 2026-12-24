// The Tips deck (#1429): its tips, the rules for their order, filters and showing by itself, and the rule each release
// follows: a new feature release (the middle version number) brings a tip, or a line in NO_TIP saying why not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { TIPS, CATS, NO_TIP, cmpVersion, tipsFor, tipOrder, tipChips, tipFilter, tipFresh, tipsStart, autoDue, tipRule, tipsNews, tipTier, RECENT } from '../tips.mjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('this release keeps the rule: a tip for its features, or a reason in NO_TIP', () => {
  assert.equal(tipRule(pkg.version), '');
});

test('the rule fails a new feature release with no tip, and passes a fix or a listed reason', () => {
  const tips = [{ id: 'a', version: '1.40.0' }];
  assert.equal(tipRule('1.40.3', tips, {}), '', 'a fix on the same feature release');
  assert.equal(tipRule('1.39.0', tips, {}), '');
  assert.match(tipRule('1.41.0', tips, {}), /1\.41\.0 is a new feature release \(1\.41\), but the newest tip is from 1\.40\.0/);
  assert.equal(tipRule('1.41.0', tips, { '1.41': 'internal' }), '');
  assert.match(tipRule('2.0.0', tips, {}), /newest tip/);
});

test('every tip is complete, with a unique id, a known category, and no version past this one', () => {
  const ids = new Set();
  for (const t of TIPS) {
    assert.match(t.id, /^[a-z0-9-]+$/, t.id);
    assert.ok(!ids.has(t.id), `${t.id} twice`); ids.add(t.id);
    assert.ok(CATS.includes(t.cat), `${t.id}: ${t.cat}`);
    assert.ok(t.title && t.text && t.icon, t.id);
    assert.ok(t.text.length <= 260, `${t.id} is long: keep a tip to a sentence or two`);
    if (t.version) { assert.match(t.version, /^\d+\.\d+\.\d+$/); assert.ok(cmpVersion(t.version, pkg.version) <= 0, `${t.id} is from a later version`); }
    if (t.os) assert.ok(['win', 'mac'].includes(t.os), t.id);
    if (t.where) assert.ok(/^menu:[a-z]+$/.test(t.where) || t.where.startsWith('#'), t.id);
  }
  for (const why of Object.values(NO_TIP)) assert.ok(why.length > 5);
});

// The deck stays small and plain (#1529): a feature release extends an existing tip before it adds one.
test('the deck stays small: at most 40 tips, 12 in a category', () => {
  assert.ok(TIPS.length <= 40, `${TIPS.length} tips: merge a new one into an existing tip, or drop one`);
  for (const c of CATS) assert.ok(TIPS.filter((t) => t.cat === c).length <= 12, `${c} has more than 12 tips`);
});

test('each tip reads plainly: a short title, one or two short sentences, no filler', () => {
  const filler = /\b(seamless(ly)?|effortless(ly)?|simply|just|easily|no need|etc\.?|you can)\b/i;
  for (const t of TIPS) {
    assert.ok(t.title.length <= 40, `${t.id}: keep the title to 40 characters`);
    assert.ok(t.text.length <= 200, `${t.id}: keep the text to 200 characters`);
    assert.ok((t.text.match(/[\w)"”…][.!?](\s|$)/g) || []).length <= 2, `${t.id}: at most two sentences`);
    assert.doesNotMatch(`${t.title} ${t.text}`, filler, `${t.id}: say it without filler words`);
    assert.ok(!t.text.toLowerCase().startsWith(t.title.toLowerCase()), `${t.id}: the text repeats the title`);
  }
});

test('every Show me points at something the page has; no tip closes the deck by itself (#1564)', () => {
  assert.ok(!page.includes('TIP_TRY'), 'Try it is gone');
  for (const t of TIPS) {
    assert.ok(!('try' in t), `${t.id}: no try`);
    if (t.where?.startsWith('menu:')) assert.match(page, new RegExp(`\\['${t.where.slice(5)}', '`), `${t.id}: ${t.where}`);
    else if (t.where) { const id = /^#([\w-]+)/.exec(t.where)[1]; assert.ok(page.includes(`id="${id}"`), `${t.id}: ${t.where}`); }
  }
});

test('each tip with a screenshot has its image, and the images stay small', () => {
  const dir = new URL('../tips/', import.meta.url);
  for (const t of TIPS.filter((x) => x.shot)) {
    const f = new URL(`${t.id}.webp`, dir);
    assert.ok(fs.existsSync(f), `tips/${t.id}.webp is missing: run node scripts/tip-shots.mjs ${t.id}`);
    assert.ok(fs.statSync(f).size < 60e3, `tips/${t.id}.webp is over 60 KB`);
  }
});

test('no two tips share a picture, and no picture is left without its tip', () => {
  const dir = new URL('../tips/', import.meta.url), seen = new Map();
  for (const f of fs.readdirSync(dir)) {
    assert.ok(TIPS.some((t) => t.shot && `${t.id}.webp` === f), `tips/${f} has no tip with a shot: remove it`);
    const sum = createHash('sha256').update(fs.readFileSync(new URL(f, dir))).digest('hex');
    assert.ok(!seen.has(sum), `tips/${f} is the same picture as tips/${seen.get(sum)}`);
    seen.set(sum, f);
  }
});

const tips = [{ id: 'core', cat: 'Sessions' }, { id: 'old', version: '1.5.0', cat: 'Voice' }, { id: 'new', version: '1.7.0', cat: 'Sessions' },
  { id: 'win', version: '1.6.0', cat: 'Setup', os: 'win' }, { id: 'later', version: '1.9.0', cat: 'Voice' }];

test('a tip is from this update, recent or older, by its middle version (#1564)', () => {
  assert.equal(tipTier({ version: '1.341.0' }, '1.341.2'), 'update', 'the middle version running');
  assert.equal(tipTier({ version: '1.340.0' }, '1.341.0'), 'recent');
  assert.equal(tipTier({ version: `1.${341 - RECENT}.0` }, '1.341.0'), 'recent', `the last ${RECENT} before it`);
  assert.equal(tipTier({ version: `1.${340 - RECENT}.0` }, '1.341.0'), 'older');
  assert.equal(tipTier({}, '1.341.0'), 'older', 'a core tip');
  const mine = tipOrder([{ id: 'core' }, { id: 'old', version: '1.300.0' }, { id: 'now', version: '1.341.0' }, { id: 'mid', version: '1.338.0' }]);
  assert.deepEqual(mine.map((t) => tipTier(t, '1.341.0')), ['update', 'recent', 'older', 'older'], 'newest first puts the tiers in order');
});

test('a computer sees the tips for its kind, up to the version it runs', () => {
  assert.deepEqual(tipsFor(tips, { os: 'mac', running: '1.8.0' }).map((t) => t.id), ['core', 'old', 'new']);
  assert.deepEqual(tipsFor(tips, { os: 'win', running: '1.8.0' }).map((t) => t.id), ['core', 'old', 'new', 'win']);
});

test('unseen first, newest first; New, All and each category', () => {
  const mine = tipsFor(tips, { os: 'win', running: '1.8.0' });
  assert.deepEqual(tipOrder(mine, ['new']).map((t) => t.id), ['win', 'old', 'core', 'new']);
  assert.deepEqual(tipFilter(mine, ['new'], 'new').map((t) => t.id), ['win', 'old', 'core']);
  assert.deepEqual(tipFilter(mine, ['new'], 'all').map((t) => t.id), ['win', 'old', 'core', 'new'], 'seen tips stay under All');
  assert.deepEqual(tipFilter(mine, ['new'], 'Sessions').map((t) => t.id), ['core', 'new'], 'and under their category');
  assert.deepEqual(tipChips(mine, ['new']).map((c) => `${c.key}:${c.n}`), ['new:3', 'all:4', 'Sessions:2', 'Voice:1', 'Setup:1']);
});

test('an update brings the tips newer than the version last run; a first start brings none', () => {
  assert.deepEqual(tipsStart({ tips, running: '1.7.2', last: '1.5.4' }), { last: '1.7.2', fresh: ['new', 'win'] });
  assert.deepEqual(tipsStart({ tips, running: '1.7.2', last: '1.5.4', seen: ['new'] }).fresh, ['win'], 'one seen already');
  assert.deepEqual(tipsStart({ tips, running: '1.7.2', last: '' }), { last: '1.7.2', fresh: [] });
  assert.deepEqual(tipsStart({ tips, running: '', last: '1.5.0' }), { last: '1.5.0', fresh: [] }, 'no running version known: nothing changes');
});

test('after an update the deck lists only the tips it brought that are still unseen (#1460)', () => {
  const mine = tipsFor(tips, { os: 'win', running: '1.8.0' }); // A and B (new, win) from the update; old and core unseen too
  const { fresh } = tipsStart({ tips, running: '1.7.2', last: '1.5.4' });
  assert.deepEqual(tipFresh(mine, [], fresh).map((t) => t.id), ['new', 'win'], 'not old or core');
  assert.deepEqual(tipFresh(mine, ['new'], fresh).map((t) => t.id), ['win'], 'one seen since');
  assert.deepEqual(tipFresh(mine, ['new', 'win'], fresh), [], 'all seen: nothing to show');
  assert.equal(autoDue({ fresh: tipFresh(mine, ['new', 'win'], fresh), unseen: 2, day: '2026-12-08', lastDay: '2026-12-08' }), '', 'so no deck for the update');
  assert.deepEqual(tipFresh(tipsFor(tips, { os: 'mac', running: '1.8.0' }), [], fresh).map((t) => t.id), ['new'], 'a tip for the other kind of computer is left out');
});

test('the deck shows by itself after an update, else once a day, never on day one or when turned off', () => {
  assert.equal(autoDue({ fresh: ['a'], unseen: 5, day: '2026-12-08', lastDay: '2026-12-08' }), 'update', 'an update, even on a day it showed');
  assert.equal(autoDue({ unseen: 5, day: '2026-12-08', lastDay: '2026-12-07' }), 'daily');
  assert.equal(autoDue({ unseen: 5, day: '2026-12-08', lastDay: '2026-12-08' }), '', 'once a day');
  assert.equal(autoDue({ unseen: 0, day: '2026-12-08', lastDay: '' }), '', 'every tip seen');
  assert.equal(autoDue({ unseen: 5, day: '2026-12-08', first: true }), '', 'a first visit');
  assert.equal(autoDue({ on: false, fresh: ['a'], unseen: 5, day: '2026-12-08' }), '', 'turned off');
});

test('the deck is in ☰ > Help, the tour ends on it, and the server hands out its rules and images', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /'\/tips\.mjs': \['tips\.mjs'/);
  assert.match(server, /\/\^\\\/\(tips\|offers\)\\\/\[a-z0-9-\]\+\\\.webp\$\//);
  for (const f of page.match(/\/offers\/[a-z0-9-]+\.webp/g)) // the pictures in a suggestion (#1731)
    assert.ok(fs.statSync(new URL('..' + f, import.meta.url)).size < 60e3, `${f.slice(1)} is missing or over 60 KB: run node scripts/tip-shots.mjs clean-offer`);
  assert.match(page, /if \(act === 'tips'\) tipOpen\(\);/);
  assert.match(page, /\$\('tourWn'\)\.onclick = \(\) => \{ endTour\(\); tipOpen\(\); \};/);
});

test('a waiting update lists the tips newer than the running version, newest first, read from its tips.mjs (#1518)', () => {
  const text = fs.readFileSync(new URL('../tips.mjs', import.meta.url), 'utf8');
  const all = tipsNews(text, '0.0.1');
  assert.deepEqual(all.map((t) => t.id).sort(), TIPS.filter((t) => t.version).map((t) => t.id).sort(), 'every versioned tip is read');
  for (const t of all) assert.equal(t.title, TIPS.find((x) => x.id === t.id).title);
  const src = String.raw`  { id: 'b', version: '1.10.0', cat: 'Setup', title: "It's new",
  { id: 'a', version: '1.9.0', title: 'Old' },
  { id: 'c', version: '1.11.2', icon: 'x', title: 'Don\'t miss' },
  { id: 'core', cat: 'Setup', title: 'No version' },`;
  assert.deepEqual(tipsNews(src, '1.9.0'), [{ id: 'c', version: '1.11.2', title: "Don't miss" }, { id: 'b', version: '1.10.0', title: "It's new" }]);
  assert.deepEqual(tipsNews(src, ''), [], 'no running version: nothing to compare');
  assert.deepEqual(tipsNews('', '1.0.0'), []);
});
