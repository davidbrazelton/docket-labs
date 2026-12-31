// A send an agent's rules hold for the user (#1854): what each answer to its card means, what a run is told, and that a
// form Docket declines so the run picks for itself is not a refused step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldChoice, runRules, HOLD_LINE } from '../agents.mjs';
import { refusal, refusalNoted, refusalCounts } from '../hook-notes.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');

test("the card's buttons, and the person's own words", () => {
  assert.equal(heldChoice('Send it as written.'), 'sent');
  assert.equal(heldChoice('Send this edited text instead, exactly as written:\n\nHi Pat'), 'edited');
  assert.equal(heldChoice('Not now. Keep holding it.'), 'held');
  assert.equal(heldChoice('yes, but say Friday'), 'answered');
  assert.equal(heldChoice(''), 'answered');
});

test('a local run is told to hold a send with the tool; a cloud run, which has no Docket tools, is not', () => {
  const a = { name: 'Pat', role: 'Keep the inbox.', autonomy: 'decide' };
  assert.ok(runRules(a, 'Acme').includes(HOLD_LINE));
  assert.ok(!runRules(a, 'Acme', { cloud: true }).includes('hold_for_you'));
});

test('the decline that has a run pick for itself names the tool', () => {
  const m = server.match(/const AGENT_DECIDES = "([^"]+)"/);
  assert.ok(m && m[1].includes('mcp__portal__hold_for_you'));
});

test("a form the agent's rules had the run pick is not a refused step", () => {
  const text = server.match(/const AGENT_DECIDES = "([^"]+)"/)[1];
  for (const meta of [undefined, { permission_decision: { decision: 'deny', reason_type: 'permissionPromptTool' } }]) {
    const r = refusal(text, true, meta);
    assert.equal(r.source, 'agent');
    assert.equal(refusalNoted(r), false);
    assert.equal(refusalCounts(r), false);
  }
});

test('hold_for_you asks for no permission', () => {
  assert.match(server, /const SESSION_TOOLS = \[[^\]]*'hold_for_you'/);
});
