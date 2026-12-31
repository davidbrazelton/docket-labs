// Programs started on the worker's thread (#1596): output, exit codes, a program that is not there, timeouts, input,
// and execFile's shape for the call sites written for it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSpawner } from '../spawn-worker.mjs';

const sp = createSpawner();
after(() => sp.close());
const node = (code) => [process.execPath, ['-e', code]];

test('output, error output and the exit code', async () => {
  const r = await sp.run(...node('process.stdout.write("hé"); process.stderr.write("warn"); process.exit(3)'));
  assert.deepEqual([r.code, r.out, r.err, r.timedOut, r.error], [3, 'hé', 'warn', false, undefined]);
});

test('a program that is not there says why, and never throws', async () => {
  const r = await sp.run('no-such-program-1596', []);
  assert.equal(r.code, null);
  assert.equal(r.error.code, 'ENOENT');
});

test('a program past its timeout is stopped', async () => {
  const r = await sp.run(...node('setTimeout(() => {}, 20000)'), { timeout: 300 });
  assert.equal(r.timedOut, true);
});

test('input is written to the program and closed', async () => {
  const r = await sp.run(...node('let t = ""; process.stdin.on("data", (d) => t += d).on("end", () => process.stdout.write(t.toUpperCase()))'), { input: 'abc' });
  assert.equal(r.out, 'ABC');
});

test('env and cwd reach the program', async () => {
  const r = await sp.run(...node('process.stdout.write(process.env.X1596 + "|" + process.cwd())'), { env: { ...process.env, X1596: 'yes' }, cwd: process.execPath.replace(/[\\/][^\\/]+$/, '') });
  assert.match(r.out, /^yes\|/);
});

test("execFile's shape: err on a failed start or a non-zero exit", async () => {
  const call = (cmd, args) => new Promise((resolve) => sp.execFile(cmd, args, { timeout: 5000 }, (err, out, errOut) => resolve({ err, out, errOut })));
  const ok = await call(...node('process.stdout.write("fine")'));
  assert.equal(ok.err, null); assert.equal(ok.out, 'fine');
  const bad = await call(...node('process.exit(2)'));
  assert.equal(bad.err.code, 2);
  const gone = await call('no-such-program-1596', []);
  assert.equal(gone.err.code, 'ENOENT');
});

test('many at once all come back', async () => {
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => sp.run(...node(`process.stdout.write("${i}")`))));
  assert.deepEqual(rs.map((r) => r.out), ['0', '1', '2', '3', '4', '5', '6', '7']);
});

test('a program that ended while the thread was held is not called timed out', async () => {
  // The worker's thread is held well past the timeout while a quick program ends, as many program starts at once hold it
  // on Windows; the program still comes back whole. (Holding it with real starts left it to luck: under a loaded machine
  // the quick program itself could take longer than the timeout.)
  const p = sp.run(...node('process.stdout.write("ok")'), { timeout: 200 });
  await sp.hold(1500);
  const r = await p;
  assert.equal(r.out, 'ok');
  assert.equal(r.timedOut, false);
});
