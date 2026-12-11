// Tests for tools-missing.mjs: noticing a session that runs without Docket's tools (#1586). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portalAtInit, toolsSuspect, liveVerdict } from '../tools-missing.mjs';

test('the start says whether the portal server was connected and its tools listed', () => {
  assert.deepEqual(portalAtInit([{ name: 'portal', status: 'connected' }], ['Read', 'mcp__portal__mark_turn']), { connected: true, named: true });
  assert.deepEqual(portalAtInit([{ name: 'portal', status: 'failed' }, { name: 'playwright', status: 'connected' }], ['Read', 'mcp__playwright__browser_click']), { connected: false, named: false });
  assert.deepEqual(portalAtInit([{ name: 'portal', status: 'connected' }], [{ name: 'mcp__portal__start_session' }]), { connected: true, named: true });
  assert.deepEqual(portalAtInit(undefined, undefined), { connected: false, named: false });
});

test('a session whose start was fine and whose list was fetched is not asked', () => {
  assert.equal(toolsSuspect({ init: { connected: true, named: true }, listed: true }), false);
});

test('a start without the portal server or its tools, or a list never fetched, is asked', () => {
  assert.equal(toolsSuspect({ init: { connected: false, named: false }, listed: true }), true);
  assert.equal(toolsSuspect({ init: { connected: true, named: false }, listed: true }), true);
  assert.equal(toolsSuspect({ init: { connected: true, named: true }, listed: false }), true);
});

test('after an app restart, with nothing known, it is asked once', () => {
  assert.equal(toolsSuspect({ init: null, listed: null }), true);
  assert.equal(toolsSuspect({ init: null, listed: null, verified: true }), false);
  assert.equal(toolsSuspect({ init: null, listed: true }), false);
});

test('once the tools were seen in this process it is not asked again, unless the card is up', () => {
  assert.equal(toolsSuspect({ init: { connected: false, named: false }, listed: false, verified: true }), false);
  assert.equal(toolsSuspect({ init: { connected: true, named: true }, listed: true, shown: true }), true);
});

test('what the session says decides: missing, there, or not known yet', () => {
  const tools = [{ name: 'mark_turn' }];
  assert.equal(liveVerdict([{ name: 'portal', status: 'connected', tools }]), 'ok');
  assert.equal(liveVerdict([{ name: 'portal', status: 'connected' }]), 'ok'); // an older CLI without the tools field
  assert.equal(liveVerdict([{ name: 'portal', status: 'connected', tools: [] }]), 'missing');
  assert.equal(liveVerdict([{ name: 'portal', status: 'failed', error: 'timed out' }]), 'missing');
  assert.equal(liveVerdict([{ name: 'playwright', status: 'connected', tools }]), 'missing');
});

test('a connection still coming up, or no answer, never shows the card', () => {
  assert.equal(liveVerdict([{ name: 'portal', status: 'pending' }]), 'wait');
  assert.equal(liveVerdict(null), 'wait');
  assert.equal(liveVerdict(undefined), 'wait');
});
