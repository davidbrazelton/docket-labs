// Docket's stall stop is shown as Docket's, not the person's, and the turn it ends is no error (#1561).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal, refusalNoted, refusalCounts, stopFor, errorLines, askedStopEnd } from '../hook-notes.mjs';

const DECLINE = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const EDE = '[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use';

test("the step Docket's stall stop cut off is Docket's, not the person's", () => {
  const r = refusal(DECLINE, true);
  assert.equal(r.source, 'person');
  const stop = { by: 'docket', at: Date.now(), tool: 'toolu_1', minutes: 11 };
  const d = stopFor(r, 'toolu_1', stop);
  assert.deepEqual(d, { source: 'docket', reason: 'no answer for 11 min', tag: 'Stopped by Docket: no answer for 11 min' });
  assert.equal(refusalCounts(d), false, 'not counted in "N steps refused"');
  assert.equal(refusalNoted(d), false, 'no second line: the stall note already says it');
  // another step cut off by the same stop is Docket's too, without the stall's reason
  assert.equal(stopFor(r, 'toolu_2', stop).tag, 'Stopped by Docket: it stopped the turn');
  assert.equal(stopFor(r, 'toolu_2', { by: 'docket', at: Date.now() }).source, 'docket');
  // the person's own Stop: theirs, but no refusal
  const mine = stopFor(r, 'toolu_1', { by: 'person', at: Date.now() });
  assert.deepEqual(mine, { source: 'stopped', reason: 'stopped', tag: 'Stopped by you' });
  assert.equal(refusalCounts(mine), false);
  assert.equal(refusalNoted(mine), false);
  // no stop: left as it was
  assert.equal(stopFor(r, 'toolu_1', null), r);
  assert.equal(stopFor(null, 'toolu_1', stop), null);
  const auto = refusal('Permission for this action has been denied. Reason: no.', true);
  assert.equal(stopFor(auto, 'toolu_1', stop), auto, 'only the decline wording is the stop');
  assert.equal(refusalCounts(r), true);
});

test("Claude Code's [ede_diagnostic] lines are left out of an error's text", () => {
  assert.equal(errorLines([EDE]), '');
  assert.equal(errorLines(['', EDE, 'API Error: 529 overloaded']), 'API Error: 529 overloaded');
  assert.equal(errorLines(['line one\n' + EDE + '\nline two']), 'line one\nline two');
  assert.equal(errorLines(undefined), '');
});

test('a turn ended by a stop Docket or the person asked for is no error', () => {
  const now = Date.now(), m = { type: 'result', subtype: 'error_during_execution', is_error: true, result: '', errors: [EDE] };
  assert.equal(askedStopEnd(m, { by: 'docket', at: now - 4000, tool: 'toolu_1', minutes: 11 }, now), true);
  assert.equal(askedStopEnd(m, { by: 'person', at: now - 1000 }, now), true);
  assert.equal(askedStopEnd({ ...m, errors: ['[Request interrupted by user]'] }, { by: 'person', at: now }, now), true);
  // no stop asked, an old one, a real error, or another kind of failure: still an error
  assert.equal(askedStopEnd(m, null, now), false);
  assert.equal(askedStopEnd(m, { by: 'person', at: now - 10 * 60000 }, now), false);
  assert.equal(askedStopEnd({ ...m, errors: ['API Error: 500 internal'] }, { by: 'person', at: now }, now), false);
  assert.equal(askedStopEnd({ ...m, subtype: 'error_max_turns' }, { by: 'person', at: now }, now), false);
});
