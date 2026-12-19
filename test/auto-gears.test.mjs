// Tests for auto-gears.mjs (#1718): which models Claude Code runs Auto on, what a desk's model list says about it, and
// the gears a session in Auto can use; with model-lists.mjs claudeList keeping supportsAutoMode, and shift-up.mjs
// shifting up within the gears it is given. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoRule, runsAuto, modeGears, modeGear } from '../auto-gears.mjs';
import { claudeList } from '../model-lists.mjs';
import { shiftUpFor } from '../shift-up.mjs';
import { GEARS, withOverrides } from '../gears.mjs';

test("Claude Code's rule: no Auto on models older than Opus 4.6, and through Bedrock none on Sonnet 4.6, Opus 4.6 or a Haiku but 5.5", () => {
  const ids = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-haiku-4-5', 'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-3-7-sonnet', 'claude-fable-5-1', 'claude-haiku-5-1'];
  assert.deepEqual(Object.fromEntries(ids.map((id) => [id, autoRule(id)])), {
    'claude-opus-5-5': true, 'claude-sonnet-5-5': true, 'claude-haiku-5-5': true, 'claude-sonnet-4-6': true, 'claude-opus-4-6': true,
    'claude-opus-4-7': true, 'claude-haiku-4-5': false, 'claude-opus-4-5': false, 'claude-sonnet-4-5': false, 'claude-3-7-sonnet': false, 'claude-fable-5-1': true, 'claude-haiku-5-1': true,
  });
  assert.deepEqual(Object.fromEntries(ids.map((id) => [id, autoRule(id, { thirdParty: true })])), {
    'claude-opus-5-5': true, 'claude-sonnet-5-5': true, 'claude-haiku-5-5': true, 'claude-sonnet-4-6': false, 'claude-opus-4-6': false,
    'claude-opus-4-7': true, 'claude-haiku-4-5': false, 'claude-opus-4-5': false, 'claude-sonnet-4-5': false, 'claude-3-7-sonnet': false, 'claude-fable-5-1': true, 'claude-haiku-5-1': false,
  });
  // Written as a Bedrock desk or Docket's gear list writes them, they are the same models.
  for (const id of ['claude-sonnet-4-6[1m]', 'us.anthropic.claude-sonnet-4-6-v1[1m]', 'global.anthropic.claude-sonnet-4-6', 'CLAUDE-SONNET-4-6']) assert.equal(autoRule(id, { thirdParty: true }), false, id);
  assert.equal(autoRule('us.anthropic.claude-opus-5-5-v1', { thirdParty: true }), true);
  assert.equal(autoRule('', { thirdParty: true }), true, 'no model named: nothing to refuse');
  for (const id of ['claude-opus-4-20250514', 'claude-sonnet-4-20250514', 'us.anthropic.claude-sonnet-4-20250514-v1:0']) assert.equal(autoRule(id), false, id);
});

test("a desk's list says it first; the rule answers when the list has no word on the model", () => {
  const entry = { at: 1, models: [{ id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', auto: false }, { id: 'claude-opus-4-6', name: 'Opus 4.6', auto: true }, { id: 'claude-opus-5-5', name: 'Opus 5.5' }] };
  assert.equal(runsAuto(entry, 'claude-sonnet-4-6', { thirdParty: false }), false, 'the list refuses it although the rule would not');
  assert.equal(runsAuto(entry, 'claude-sonnet-4-6[1m]', { thirdParty: false }), false, 'however the gear writes it');
  assert.equal(runsAuto(entry, 'claude-opus-4-6', { thirdParty: true }), true, 'the list allows it although the rule would not');
  assert.equal(runsAuto(entry, 'claude-opus-5-5', { thirdParty: true }), true, 'listed with no word: the rule');
  assert.equal(runsAuto(entry, 'claude-haiku-4-5', { thirdParty: true }), false, 'not listed: the rule');
  assert.equal(runsAuto(null, 'claude-sonnet-4-6', { thirdParty: true }), false, 'no list: the rule');
  assert.equal(runsAuto(null, 'claude-sonnet-4-6', { thirdParty: false }), true);
});

// The gears of a computer that took Sonnet 4.6 (1M) as its top gear on a new-model card, as this one did.
const gears = withOverrides(GEARS.claude, { top: { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', key: 'claude-sonnet-4-6' } });
const ids = (list) => list.map((g) => g.id);
const runs = (g) => autoRule(g.id, { thirdParty: true });

test('a session in Auto uses the gears that run it; in any other mode all of them', () => {
  assert.deepEqual(ids(gears), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6']);
  assert.deepEqual(ids(modeGears(gears, 'auto', runs)), ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
  for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions', undefined]) assert.deepEqual(ids(modeGears(gears, mode, runs)), ids(gears), String(mode));
  assert.deepEqual(ids(modeGears(gears, 'auto', () => false)), ids(gears), 'none runs Auto: Shift is not held back');
  const top = gears[3], opus = gears[2];
  assert.equal(modeGear(gears, 'auto', runs, top), opus, 'in Auto, the top gear gives way to the highest that runs it');
  const low = withOverrides(GEARS.claude, { replace: { haiku: { id: 'claude-haiku-4-5', name: 'Haiku 4.5' } } });
  assert.equal(modeGear(low, 'auto', runs, low[0]).id, 'claude-sonnet-5-5', 'a low gear that cannot gives way to the nearest above that runs it');
  assert.equal(modeGear(gears.slice(0, 3), 'auto', runs, top), opus, 'one not among the gears: the highest that runs it');
  assert.equal(modeGear(gears, 'auto', runs, gears[0]), gears[0], 'one that runs it stays');
  assert.equal(modeGear(gears, 'acceptEdits', runs, top), top, 'another mode keeps it');
  assert.equal(modeGear(gears, 'auto', runs, undefined), undefined);
});

test("claudeList keeps Claude Code's supportsAutoMode as auto, and only from a list that has the field", () => {
  const rows = [
    { value: 'opus', resolvedModel: 'us.anthropic.claude-opus-5-5-v1', displayName: 'Opus 5.5', supportsAutoMode: true },
    { value: 'claude-sonnet-4-6[1m]', resolvedModel: 'us.anthropic.claude-sonnet-4-6-v1[1m]', displayName: 'Sonnet 4.6 (1M context)' },
    { value: 'haiku', resolvedModel: 'us.anthropic.claude-haiku-5-5-v1', displayName: 'Haiku 5.5', supportsAutoMode: true },
  ];
  assert.deepEqual(claudeList(rows), [
    { id: 'claude-opus-5-5', name: 'Opus 5.5', run: 'us.anthropic.claude-opus-5-5-v1', auto: true },
    { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6 (1M context)', run: 'us.anthropic.claude-sonnet-4-6-v1', auto: false },
    { id: 'claude-haiku-5-5', name: 'Haiku 5.5', run: 'us.anthropic.claude-haiku-5-5-v1', auto: true },
  ]);
  assert.deepEqual(claudeList(rows.map(({ supportsAutoMode, ...r }) => r)).map((m) => 'auto' in m), [false, false, false], 'an older Claude Code that never sends it: no word');
});

test('shift-up goes to the top of the gears it is given, and of all of them when given none', () => {
  const shift = { model: 'shift' };
  assert.equal(shiftUpFor({ settings: shift, brand: 'claude', gear: 'claude-haiku-5-5', tool: 'Edit', input: {}, gears: modeGears(gears, 'auto', runs) }).to.id, 'claude-opus-5-5');
  assert.equal(shiftUpFor({ settings: shift, brand: 'claude', gear: 'claude-opus-5-5', tool: 'Edit', input: {}, gears: modeGears(gears, 'auto', runs) }), null, 'on the top gear it can use already');
  assert.equal(shiftUpFor({ settings: shift, brand: 'claude', gear: 'claude-haiku-5-5', tool: 'Edit', input: {}, gears }).to.id, 'claude-sonnet-4-6');
  assert.equal(shiftUpFor({ settings: shift, brand: 'claude', gear: 'claude-haiku-5-5', tool: 'Edit', input: {} }).to.id, 'claude-opus-5-5', 'no list given: gearsOf, the built-in gears here');
});

test('a list saved by v1.371.1 (noAuto) still keeps an Auto session off that model until it is fetched again', () => {
  const entry = { models: [{ id: 'claude-kite-2-1', name: 'Kite 2.1', noAuto: true }, { id: 'claude-hawk-2-1', name: 'Hawk 2.1' }] };
  assert.equal(runsAuto(entry, 'claude-kite-2-1'), false);
  assert.equal(runsAuto(entry, 'claude-hawk-2-1'), true);
});
