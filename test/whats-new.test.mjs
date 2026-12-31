import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openItems, snooze, nudgeDue, nudgedAfter, SNOOZE_DAYS } from '../whats-new.mjs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('Not now puts a row away for a week, then it comes back if still open', () => {
  const items = [{ key: 'cache:a' }, { key: 'setup:a' }], now = Date.UTC(2026, 11, 8);
  const s = snooze({}, 'cache:a', now);
  assert.deepEqual(openItems(items, s, now).map((i) => i.key), ['setup:a']);
  assert.deepEqual(openItems(items, s, now + (SNOOZE_DAYS - 1) * 864e5).map((i) => i.key), ['setup:a'], 'still away the day before');
  assert.deepEqual(openItems(items, s, now + SNOOZE_DAYS * 864e5 + 1).map((i) => i.key), ['cache:a', 'setup:a'], 'back after a week');
  assert.deepEqual(Object.keys(snooze(s, 'setup:a', now + 8 * 864e5)), ['setup:a'], 'times gone by are dropped');
});

test('the card comes up once per new row, never once per row', () => {
  assert.equal(nudgeDue(['cost', 'cache:a'], []), true);
  const after = nudgedAfter(['cost', 'cache:a'], []);
  assert.equal(nudgeDue(['cost', 'cache:a'], after), false, 'closing it keeps them as shown');
  assert.equal(nudgeDue(['cost'], after), false, 'fewer rows: nothing new');
  assert.equal(nudgeDue(['cost', 'cache:a', 'setup:b'], after), true, 'a new suggestion brings it back once');
  assert.equal(nudgeDue([], []), false);
});

test('a row out of view (another desk) stays shown, and the list of shown keys has a limit', () => {
  const after = nudgedAfter(['reason:a'], []);
  const onB = nudgedAfter(['reason:b'], after);
  assert.equal(nudgeDue(['reason:a'], onB), false, 'back on desk a: it does not come up again');
  assert.equal(nudgedAfter(Array.from({ length: 250 }, (_, i) => 'k' + i), []).length, 200);
});

test('the usage checks and preference offers are rows of the Suggestions card, not corner cards; no Done list', () => {
  for (const id of ['reasonOffer', 'costOffer', 'cacheOffer', 'setupOffer', 'startOffer', 'summaryOffer', 'formsOffer', 'questionsOffer', 'wnNudge'])
    assert.ok(!page.includes(`id="${id}"`), `${id} is still a corner card`);
  assert.ok(!page.includes('id="pilotOffer"'), 'the autopilot engage card is gone (#1423)');
  assert.ok(page.includes('id="whatsNew"') && page.includes('id="tipsDeck"'));
  for (const k of ['cost', 'reason', 'questions', 'forms', 'plans', 'cache', 'setup', 'start', 'summary'])
    assert.match(page, new RegExp(`\\n  ${k}: \\{ items: `), `entry ${k}`);
  assert.ok(!/wnDone|sgRecord|addDone/.test(page), 'the Done list is gone');
  assert.match(page, /data-sg="later" data-key=/, 'each row has Not now');
  assert.match(page, /\['tips', 'Tips'\], \['suggestions', 'Suggestions'\]/, 'both in ☰ > Help');
});

test('the setup wizard asks about talk and display on the first run only', () => {
  assert.match(page, /const WIZ_STEPS = \['Name', 'AI brand', 'Sessions', 'Plans', 'Folders', 'Browser', 'Sign in', 'Talk & voice', 'Display', 'Done'\]/);
  assert.match(page, /const shownSteps = \(\) => WIZ_STEPS\.map\(\(s, i\) => \[s, i\]\)\.filter\(\(\[, i\]\) => \(first \|\| \(i !== TALK && i !== LOOK\)\) && !\(i === BROWSER && w\.noBrowser\)\)/);
});
