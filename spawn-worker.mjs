// Starting a program from the app's one thread holds everything else on it while Windows creates the process: about
// 10 ms on a quiet computer, but 0.3 to 1.4 s on one busy with sessions (antivirus and the process count), measured on
// the app under load (#1596). The app starts programs every few seconds in the background (the screen-lock check, the
// process listing, git and gh), so those go through this worker thread: the wait for Windows is on its thread, and
// the page, the tools and the runner traffic keep going. Only the start itself moves; output is still collected the
// same way. Programs started for the person (a terminal, an editor) still start on the app's thread.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { spawn } from 'node:child_process';

// Claude Code's context figures for a desk and model (compactPoint in server.mjs): the Claude library starts
// claude.exe for that, the slowest program start of all. Asked one at a time, so a start with many desks and models
// does not start them all at once.
let usageQueue = Promise.resolve();
async function contextUsage(options, timeout) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  async function* never() { await new Promise(() => {}); }
  const q = query({ prompt: never(), options });
  let timer;
  try {
    const u = await Promise.race([q.getContextUsage(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no answer in ${timeout} ms`)), timeout); })]);
    return { usage: { isAutoCompactEnabled: !!u.isAutoCompactEnabled, autoCompactThreshold: u.autoCompactThreshold ?? null } };
  } finally { clearTimeout(timer); q.close(); }
}

// The Claude library's list of a desk's saved sessions (listSessions): it reads the start and end of every
// conversation file, which held the app for seconds per desk at each start. The library finds the files from
// CLAUDE_CONFIG_DIR, which a worker has its own copy of; asked one at a time like contextUsage.
async function sessionList(home) {
  const { listSessions } = await import('@anthropic-ai/claude-agent-sdk');
  process.env.CLAUDE_CONFIG_DIR = home;
  return { rows: await listSessions({}) };
}

// The worker: one request per program, answered with { id, code, out, err, timedOut, error }.
if (!isMainThread && workerData?.spawner) {
  parentPort.on('message', ({ id, kind, options, cmd, args, env, cwd, timeout, input, maxBuffer }) => {
    if (kind === 'contextUsage' || kind === 'listSessions') {
      const job = kind === 'contextUsage' ? () => contextUsage(options, timeout || 60000) : () => sessionList(options.home);
      usageQueue = usageQueue.then(job).then((r) => parentPort.postMessage({ id, ...r }),
        (e) => parentPort.postMessage({ id, error: { message: e?.message || String(e) } }));
      return;
    }
    // Tests only: holds this thread for `timeout` ms, as Windows does while it starts other programs.
    if (kind === 'hold') { const end = Date.now() + timeout; while (Date.now() < end); return parentPort.postMessage({ id }); }
    let out = '', err = '', timedOut = false, done = false, size = 0;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); parentPort.postMessage({ id, out, err, timedOut, ...r }); };
    let proc;
    try { proc = spawn(cmd, args, { env, cwd, windowsHide: true }); } catch (e) { return finish({ code: null, error: { message: e.message, code: e.code } }); }
    // This thread can itself be held while Windows starts other programs: when it gets back, the timer runs before the
    // exit that came meanwhile is read. So the timer looks once more after that reading (setImmediate) and leaves a
    // program that has ended alone.
    const timer = timeout ? setTimeout(() => setImmediate(() => {
      if (done || proc.exitCode !== null || proc.signalCode !== null) return;
      timedOut = true; proc.kill();
    }), timeout) : null;
    const take = (d, to) => { size += d.length; if (maxBuffer && size > maxBuffer) { proc.kill(); return; } if (to === 1) out += d; else err += d; };
    proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8'); // a character split between two pieces stays whole
    proc.stdout.on('data', (d) => take(d, 1));
    proc.stderr.on('data', (d) => take(d, 2));
    proc.on('error', (e) => finish({ code: null, error: { message: e.message, code: e.code } }));
    proc.on('close', (code) => finish({ code }));
    if (input != null) { proc.stdin.on('error', () => {}); proc.stdin.end(input); } else proc.stdin.end();
  });
}

// The app's side. run(cmd, args, { env, cwd, timeout, input, maxBuffer }) resolves to { code, out, err, timedOut,
// error }: code is null when the program could not start (error says why: { message, code }, e.g. ENOENT). Never
// rejects. A worker that stops is started again on the next call; calls it held resolve with an error.
export function createSpawner({ Worker: W = Worker, url = new URL(import.meta.url) } = {}) {
  let worker = null, next = 0;
  const waiting = new Map();
  const failAll = (message) => { for (const r of waiting.values()) r({ code: null, out: '', err: '', timedOut: false, error: { message } }); waiting.clear(); };
  function start() {
    worker = new W(url, { workerData: { spawner: true } });
    worker.unref();
    worker.on('message', (m) => { const r = waiting.get(m.id); if (!r) return; waiting.delete(m.id); r(m); if (!waiting.size) worker?.unref(); });
    worker.on('error', (e) => { worker = null; failAll(`the program starter stopped: ${e.message}`); });
    worker.on('exit', () => { worker = null; failAll('the program starter stopped'); });
  }
  function ask(msg) {
    if (!worker) start();
    const id = ++next;
    worker.ref(); // a program under way keeps the app up, as it would if started here
    return new Promise((resolve) => { waiting.set(id, resolve); worker.postMessage({ id, ...msg }); });
  }
  const run = (cmd, args = [], { env = process.env, cwd, timeout = 30000, input, maxBuffer } = {}) => ask({ cmd, args, env: { ...env }, cwd, timeout, input, maxBuffer });
  // Claude Code's { isAutoCompactEnabled, autoCompactThreshold } for these Claude library options (plain data only:
  // env, settings, cwd, model), or { error }.
  const contextUsage = (options, timeout = 60000) => ask({ kind: 'contextUsage', options, timeout });
  // The Claude library's listSessions({}) for the Claude home `home`: { rows } or { error }.
  const sessionList = (home) => ask({ kind: 'listSessions', options: { home } });
  // execFile's shape, for the call sites written for it: cb(err, stdout, stderr), err set when the program could not
  // start, ran past its timeout, or ended with an exit code other than 0 (err.code is then that exit code).
  function execFile(cmd, args, opts, cb) {
    run(cmd, args, opts).then((r) => {
      let e = null;
      if (r.error) e = Object.assign(new Error(r.error.message), { code: r.error.code });
      else if (r.timedOut) e = Object.assign(new Error(`${cmd} ran past ${opts?.timeout} ms`), { killed: true, signal: 'SIGTERM' });
      else if (r.code !== 0) e = Object.assign(new Error(`${cmd} exited with ${r.code}: ${r.err.trim().split(/\r?\n/)[0] || ''}`), { code: r.code });
      cb(e, r.out, r.err);
    });
  }
  return { run, execFile, contextUsage, sessionList, hold: (ms) => ask({ kind: 'hold', timeout: ms }), close: () => { const w = worker; worker = null; failAll('closed'); return w?.terminate(); } };
}
