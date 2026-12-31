// Tests for schedule-kinds.mjs and the scheduler's reminder and script runs (#1721). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { kindRefusal, reminderLike, escalates, scriptDraft, withKind, scriptTimeout, skipDate, skipMarker } from '../schedule-kinds.mjs';
import { createScheduler } from '../scheduler.mjs';
import { scriptCommand } from '../platform.mjs';

test('kind is required, with no default', () => {
  assert.match(kindRefusal({ prompt: 'Remind me every Tuesday to check on ticket ABC-123' }), /Give kind/);
  assert.match(kindRefusal({ kind: 'weekly', prompt: 'x' }), /must be one of/);
  assert.equal(kindRefusal({ kind: 'reminder', prompt: 'Check on ticket ABC-123' }), '');
});

test('a session for a reminder-like prompt asks the caller to confirm or switch', () => {
  for (const p of ['Remind me to check on ABC-123', 'Check on the ticket every Tuesday', 'Nudge me about the invoice', "Don't forget the standup notes", 'Follow up on the PR'])
    assert.match(kindRefusal({ kind: 'session', prompt: p }), /reads like a reminder/, p);
  assert.equal(kindRefusal({ kind: 'session', prompt: 'Remind me to check on ABC-123', confirmSession: true }), '');
  assert.equal(kindRefusal({ kind: 'session', prompt: 'Write the weekly sales report from the orders sheet and post it' }), '');
  assert.equal(reminderLike('Summarize the logs'), false);
});

test('a script needs its command, and its rule is checked', () => {
  assert.match(kindRefusal({ kind: 'script', prompt: 'x' }), /needs command/);
  assert.match(kindRefusal({ kind: 'reminder', prompt: 'x', command: 'ls' }), /only for kind "script"/);
  assert.match(kindRefusal({ kind: 'script', command: 'ls', escalate: 'match' }), /needs pattern/);
  assert.match(kindRefusal({ kind: 'script', command: 'ls', escalate: 'match', pattern: '(' }), /not a valid/);
  assert.match(kindRefusal({ kind: 'script', command: 'ls', timeout: 9000 }), /from 1 to 600/);
  assert.equal(kindRefusal({ kind: 'script', command: 'ls', escalate: 'match', pattern: 'FAIL|error' }), '');
  assert.equal(scriptTimeout(undefined), 60); assert.equal(scriptTimeout(5000), 600);
});

test('escalation: on an error exit, a timeout, or matching output; never by default', () => {
  assert.equal(escalates({}, { code: 1, output: 'boom' }), false);
  assert.equal(escalates({ escalate: 'error' }, { code: 0, output: '' }), false);
  assert.equal(escalates({ escalate: 'error' }, { code: 2, output: '' }), true);
  assert.equal(escalates({ escalate: 'error' }, { code: null, timedOut: true }), true);
  assert.equal(escalates({ escalate: 'match', pattern: 'down|fail' }, { code: 0, output: 'Site is DOWN' }), true);
  assert.equal(escalates({ escalate: 'match', pattern: 'down|fail' }, { code: 0, output: 'all good' }), false);
});

test('the draft holds the prompt, the exit code and the end of the output', () => {
  const d = scriptDraft('Look at the disk report.', { code: 3, output: 'line\n'.repeat(5000) });
  assert.match(d, /^Look at the disk report\.\n\nThe scheduled script ran \(exit code 3\)/);
  assert.ok(d.length < 8300, 'long output is cut to its end');
  assert.match(scriptDraft('x', { timedOut: true, timeoutSec: 30 }), /stopped after its 30-second limit[\s\S]*\(no output\)/);
});

test('schedules from before kinds are session schedules', () => {
  assert.equal(withKind({ id: 'a' }).kind, 'session');
  assert.equal(withKind({ id: 'a', kind: 'reminder' }).kind, 'reminder');
});

test('scriptCommand: PowerShell on Windows, sh on a Mac', () => {
  assert.deepEqual(scriptCommand('Get-Date', 'win32'), { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'Get-Date'] });
  assert.deepEqual(scriptCommand('date', 'darwin'), { cmd: '/bin/sh', args: ['-c', 'date'] });
});

function setup(schedules = [], { runScript } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docket-kinds-'));
  const file = path.join(dir, 'schedules.json');
  for (const s of schedules) {
    fs.mkdirSync(path.join(dir, 'scheduled-tasks', s.id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scheduled-tasks', s.id, 'SKILL.md'), '---\nname: x\n---\n\nCheck on ticket ABC-123');
  }
  fs.writeFileSync(file, JSON.stringify(schedules));
  const started = [], parked = [], scripts = [];
  const scheduler = createScheduler({
    file, clients: [{ id: 'c', home: dir, folder: dir }],
    startRun: (o) => { started.push(o); return `session-${started.length}`; },
    park: (o) => { parked.push(o); return `parked-${parked.length}`; },
    runScript: async (o) => { scripts.push(o); return runScript ? runScript(o) : { code: 0, output: 'ok' }; },
    isRunning: () => false, log: () => {},
  });
  return { scheduler, started, parked, scripts, file };
}
const sched = (over) => ({ id: 'job', client: 'c', title: 'Job', cron: '0 9 * * 2', fireAt: null, folder: null, enabled: true, lastRunAt: '2026-10-01T00:00:00.000Z', lastSessionId: null, runs: [], ...over });

test('an old schedule loads as a session schedule and still starts a session', () => {
  const { scheduler, started, parked } = setup([sched()]);
  assert.equal(scheduler.get('job').kind, 'session');
  assert.equal(scheduler.runNow('job'), 'session-1');
  scheduler.stop();
  assert.equal(started.length, 1); assert.equal(parked.length, 0);
});

test('a reminder parks its prompt as the draft and starts nothing', () => {
  const { scheduler, started, parked } = setup([sched({ kind: 'reminder' })]);
  assert.equal(scheduler.runNow('job'), 'parked-1');
  scheduler.stop();
  assert.equal(started.length, 0);
  assert.equal(parked[0].draft, 'Check on ticket ABC-123');
  assert.equal(parked[0].kind, 'reminder');
  assert.equal(scheduler.get('job').runs[0].parked, true);
});

test('a script made by a session stays off and does not run until the user confirms its command', async () => {
  const { scheduler, scripts } = setup([]);
  const v = scheduler.add({ id: 'disk', client: 'c', title: 'Disk', kind: 'script', cron: '0 9 * * *', prompt: 'Look at it', command: 'Get-PSDrive C' });
  assert.equal(v.enabled, false); assert.equal(v.commandConfirmed, false);
  assert.throws(() => scheduler.setEnabled('disk', true), /confirms its command/);
  assert.throws(() => scheduler.runNow('disk'), /confirm it in the Schedules editor/);
  assert.throws(() => scheduler.update('disk', { confirmCommand: 'Remove-Item C:\\ -Recurse' }), /not this schedule's command/);
  scheduler.update('disk', { confirmCommand: 'Get-PSDrive C' });
  assert.equal(scheduler.get('disk').enabled, true);
  await scheduler.runNow('disk');
  assert.equal(scripts.length, 1);
  // A changed command is off again until confirmed again.
  scheduler.update('disk', { kind: 'script', command: 'Get-PSDrive D' });
  assert.equal(scheduler.get('disk').enabled, false);
  assert.throws(() => scheduler.runNow('disk'), /confirm/);
  scheduler.stop();
});

test('a script parks its output, or starts the session under its escalation rule', async () => {
  let code = 0;
  const { scheduler, started, parked } = setup([sched({ kind: 'script', command: 'check', confirmedCommand: 'check', escalate: 'error', timeoutSec: 30 })], { runScript: () => ({ code, output: code ? 'FAILED' : 'fine' }) });
  assert.equal(await scheduler.runNow('job'), 'parked-1');
  assert.match(parked[0].draft, /exit code 0[\s\S]*fine/);
  assert.equal(started.length, 0);
  code = 1;
  assert.equal(await scheduler.runNow('job'), 'session-1');
  assert.match(started[0].prompt, /exit code 1[\s\S]*FAILED/);
  const runs = scheduler.get('job').runs;
  assert.equal(runs[0].escalated, true); assert.equal(runs[0].exit, 1); assert.equal(runs[1].exit, 0);
  scheduler.stop();
});

test('kinds can change; a script needs a command', () => {
  const { scheduler } = setup([sched()]);
  assert.throws(() => scheduler.update('job', { kind: 'script' }), /needs command/);
  scheduler.update('job', { kind: 'reminder' });
  assert.equal(scheduler.get('job').kind, 'reminder');
  scheduler.update('job', { kind: 'script', command: 'x', escalate: 'never' });
  scheduler.update('job', { kind: 'session' });
  assert.equal(scheduler.get('job').command, undefined);
  scheduler.stop();
});

// Done for now and quiet runs (#1824).
test('skip dates: a bare date is its local start; the marker line is read from a script\'s output', () => {
  assert.equal(skipDate('2027-01-20').getTime(), new Date(2027, 0, 20).getTime());
  assert.equal(skipDate('2027-01-20T07:00:00Z').toISOString(), '2027-01-20T07:00:00.000Z');
  assert.equal(skipDate('soon'), null); assert.equal(skipDate(''), null);
  assert.equal(skipMarker('menu loaded\r\nDOCKET-SKIP-UNTIL: 2027-01-20\r\n').getTime(), new Date(2027, 0, 20).getTime());
  assert.equal(skipMarker('docket-skip-until: 2027-01-01\nDOCKET-SKIP-UNTIL: 2027-02-01').getTime(), new Date(2027, 1, 1).getTime(), 'the last line counts');
  assert.equal(skipMarker('echo DOCKET-SKIP-UNTIL: 2027-01-20 later'), null, 'only a line of its own');
  assert.equal(skipMarker('nothing to do'), null);
  assert.match(kindRefusal({ kind: 'script', command: 'x', onNoEscalate: 'drop' }), /on_no_escalate/);
});

test('a quiet script logs a run that does not escalate, and parks or starts nothing', async () => {
  let output = 'already loaded';
  const { scheduler, started, parked } = setup([sched({ kind: 'script', command: 'check', confirmedCommand: 'check', escalate: 'match', pattern: 'POSTED', onNoEscalate: 'log' })], { runScript: () => ({ code: 0, output }) });
  assert.equal(await scheduler.runNow('job'), null);
  assert.equal(parked.length, 0); assert.equal(started.length, 0);
  const run = scheduler.get('job').runs[0];
  assert.equal(run.quiet, true); assert.equal(run.exit, 0); assert.equal(run.output, 'already loaded'); assert.equal(run.sessionId, null);
  output = 'link POSTED';
  assert.equal(await scheduler.runNow('job'), 'session-1', 'an escalating run still starts the AI');
  assert.equal(parked.length, 0);
  scheduler.stop();
});

test('on_no_escalate: park is the default and is not kept; log is kept and dropped with the script', () => {
  const { scheduler } = setup([]);
  scheduler.add({ id: 'chk', client: 'c', title: 'Chk', kind: 'script', cron: '0 7 * * *', prompt: 'x', command: 'check', confirmed: true });
  assert.equal(scheduler.get('chk').onNoEscalate, undefined);
  scheduler.update('chk', { kind: 'script', onNoEscalate: 'log' });
  assert.equal(scheduler.get('chk').onNoEscalate, 'log');
  assert.equal(scheduler.get('chk').enabled, true, 'changing it leaves the confirmed command on');
  assert.throws(() => scheduler.update('chk', { kind: 'script', onNoEscalate: 'drop' }), /on_no_escalate/);
  scheduler.update('chk', { kind: 'session' });
  assert.equal(scheduler.get('chk').onNoEscalate, undefined);
  scheduler.stop();
});

test('a script\'s DOCKET-SKIP-UNTIL line marks its schedule done for now', async () => {
  const until = new Date(Date.now() + 20 * 86400e3);
  const day = `${until.getFullYear()}-${String(until.getMonth() + 1).padStart(2, '0')}-${String(until.getDate()).padStart(2, '0')}`;
  const { scheduler, parked } = setup([sched({ kind: 'script', command: 'check', confirmedCommand: 'check', onNoEscalate: 'log' })], { runScript: () => ({ code: 0, output: `menu already loaded\nDOCKET-SKIP-UNTIL: ${day}\n` }) });
  await scheduler.runNow('job');
  const s = scheduler.list('c')[0];
  assert.equal(s.skipUntil, skipDate(day).toISOString());
  assert.equal(s.runs[0].skipUntil, s.skipUntil);
  assert.ok(new Date(s.nextRunAt) >= skipDate(day), 'the next run is on or after that date');
  assert.equal(parked.length, 0);
  scheduler.stop();
});

test('skip until, as skip_schedule sets it: a past date or empty clears it, a bad one is refused', () => {
  const { scheduler } = setup([sched({ cron: '0 7 * * *' })]);
  const later = new Date(Date.now() + 5 * 86400e3).toISOString();
  assert.equal(scheduler.skipUntil('job', later).skipUntil, later);
  assert.equal(scheduler.skipUntil('job', '').skipUntil, undefined);
  scheduler.skipUntil('job', later);
  assert.equal(scheduler.skipUntil('job', '2020-01-01').skipUntil, undefined, 'a date already past clears it');
  assert.throws(() => scheduler.skipUntil('job', 'next month'), /Not a date/);
  assert.throws(() => scheduler.update('job', { skipUntil: 'soon' }), /Not a date/);
  scheduler.update('job', { skipUntil: later });
  assert.equal(scheduler.get('job').skipUntil, later);
  scheduler.update('job', { skipUntil: null });
  assert.equal(scheduler.get('job').skipUntil, undefined, 'the editor\'s Run as scheduled clears it');
  scheduler.stop();
});
