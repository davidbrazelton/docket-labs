// Dropped tasks are not progress (#1430): the Plan section's strip has no cell for them, the done/total count and the
// phase counts leave them out, and the badge's hover counts no "dropped" among its states. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPlanStore } from '../plans.mjs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const slice = (start, end = '\n}') => { const a = page.indexOf(start), b = page.indexOf(end, a); assert.ok(a > 0 && b > a, `${start} has moved`); return page.slice(a, b + end.length); };
const planBarSteps = new Function(`${slice('const planBarSteps = ', ';\n')}\nreturn planBarSteps;`)();
const PLAN_WORD = { open: 'open', claimed: 'in progress', done: 'done', in_review: 'in review', waiting_on_user: 'waiting on you', waiting_outside: 'waiting outside Docket', sent_back: 'sent back', dropped: 'dropped' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const planBreakdown = new Function('PLAN_WORD', 'plural', `${slice('function planBreakdown(b) {')}\nreturn planBreakdown;`)(PLAN_WORD, plural);

function droppedPlan() {
  const s = createPlanStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'plan-dropped-')) });
  const tasks = ['A', 'B', 'C', 'D', 'E'].map((title) => ({ kind: 'build', title }));
  const p = s.create({ title: 'Ship', tasks, coordinator: 'c1', phases: ['Build'] });
  for (const id of ['T1', 'T2']) s.update(p.id, id, { state: 'done' }, 'c1');
  s.update(p.id, 'T3', { state: 'dropped', note: 'Not needed.' }, 'c1');
  for (const id of ['T1', 'T2', 'T3', 'T4', 'T5']) s.update(p.id, id, { phase: 'Build' }, 'c1');
  return { s, p: s.read(p.id) };
}

test('the progress strip has no cell for a dropped step, in plan order or by phase', () => {
  const { p } = droppedPlan();
  const steps = planBarSteps(p.tasks.map((t) => [t, '']));
  assert.deepEqual(steps.map(([t]) => t.id), ['T1', 'T2', 'T4', 'T5']);
  assert.deepEqual(planBarSteps([[p.tasks[2], 'Build']]), [], 'a phase of only dropped steps draws no strip');
});

test('the done/total count, the phase count and the badge hover leave dropped steps out', () => {
  const { s, p } = droppedPlan();
  assert.deepEqual(s.rollup(p.id), { done: 2, total: 4 });
  assert.deepEqual(s.phaseRollup(p.id), [{ name: 'Build', done: 2, total: 4 }]);
  const hover = planBreakdown(s.breakdown(p.id));
  assert.match(hover, /2 done\n2 open/);
  assert.doesNotMatch(hover, /^\d+ dropped$/m, 'no dropped count among the states');
  assert.match(hover, /5 tasks made \(T1–T5\); 1 dropped, not counted\./);
});
