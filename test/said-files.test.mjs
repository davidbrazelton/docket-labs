import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { relPathRe, pathRe } from '../platform.mjs';
import { isCodeRef, writeSpans, madeBySession, needsItsServer, sameNameHints } from '../said-files.mjs';

// The paths a reply names that are not code references, as sessionFiles reads them.
const named = (text, re) => [...text.matchAll(re)].filter((m) => !isCodeRef(text, m.index + m[0].length)).map((m) => m[0]);

test('a code reference (path:line) names no file; a plain path still does (#1563)', () => {
  assert.deepEqual(named('The boot error is at index.html:17591, and saidFiles() at `index.html:12788`.', relPathRe()), []);
  assert.deepEqual(named('See server.mjs:120:5 and notes.md#L12.', relPathRe()), []);
  assert.deepEqual(named('The steps are in docs/setup/README.md; the mock is index.html: open it.', relPathRe()), ['docs/setup/README.md', 'index.html']);
  assert.deepEqual(named('Line C:\\Projects\\Docket\\index.html:17591 fails; the report is C:\\Work\\report.html.', pathRe('win32')), ['C:\\Work\\report.html']);
  assert.deepEqual(named('Line /Users/pat/app/index.html:40 fails; the report is /Users/pat/report.html.', pathRe('darwin')), ['/Users/pat/report.html']);
});

test('writeSpans: only steps that can write, a running one up to now, a background one to its turn end (#1563)', () => {
  const events = [
    { k: 'tool', name: 'Read', at: 100, endAt: 200 },
    { k: 'tool', name: 'Grep', at: 300, endAt: 400 },
    { k: 'tool', name: 'mcp__portal__present_file', at: 450, endAt: 460 },
    { k: 'tool', name: 'Bash', at: 1000, endAt: 2000 },
    { k: 'tool', name: 'Bash', at: 3000, endAt: 3100, input: { run_in_background: true } },
    { k: 'result', at: 9000 },
    { k: 'tool', name: 'PowerShell', at: 20000 },
  ];
  assert.deepEqual(writeSpans(events, 25000), [[1000, 2000], [3000, 9000], [20000, 25000]]);
});

test('madeBySession: changed during a writing step is made; changed by Docket\'s update between steps is not (#1563)', () => {
  const spans = [[100000, 110000]];
  assert.equal(madeBySession(108000, { started: 50000, spans, timed: true }), true);
  assert.equal(madeBySession(114000, { started: 50000, spans, timed: true }), true); // within the slack after the step
  assert.equal(madeBySession(200000, { started: 50000, spans, timed: true }), false); // the update pulled it mid-session
  assert.equal(madeBySession(200000, { started: 50000, spans: [], timed: true }), false); // a session that only read
  assert.equal(madeBySession(200000, { started: 50000, spans: [], timed: false }), true); // no step times: as before
  assert.equal(madeBySession(10000, { started: 500000, spans: [], timed: false }), false);
});

test('needsItsServer: an app page needs its server, a page made to stand alone does not (#1563)', () => {
  assert.equal(needsItsServer(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')), true); // Docket's own page
  assert.equal(needsItsServer('<script>const ws = new WebSocket(`ws://${location.host}/ws`);</script>'), true);
  assert.equal(needsItsServer("<script>fetch('/api/state').then(r => r.json())</script>"), true);
  assert.equal(needsItsServer('<script src="/app.js"></script>'), true);
  assert.equal(needsItsServer('<link rel="stylesheet" href="/style.css">'), true);
  assert.equal(needsItsServer('<!doctype html><title>Mock</title><style>body{margin:0}</style><script>document.body.append("hi")</script>'), false);
  assert.equal(needsItsServer('<script src="https://cdn.jsdelivr.net/npm/marked@12.0.0/marked.min.js"></script><script src="//cdn.example.com/x.js"></script><a href="/about">x</a>'), false);
  assert.equal(needsItsServer("<script>new WebSocket('wss://echo.example.com'); fetch('https://api.example.com/x')</script>"), false);
});

test('sameNameHints: files with the same name get the fewest folders that tell them apart (#1563)', () => {
  const files = sameNameHints([
    { name: 'index.html', folder: 'C:\\Work\\Docket' },
    { name: 'index.html', folder: 'C:\\Users\\pat\\AppData\\Local\\Temp\\claude\\proj\\abc\\scratchpad' },
    { name: 'README.md', folder: 'C:\\Work\\docs\\old' },
    { name: 'readme.md', folder: 'C:\\Work\\app\\old' },
    { name: 'report.pdf', folder: 'C:\\Work' },
  ]);
  assert.deepEqual(files.map((f) => f.where), ['Docket', 'scratchpad', 'docs\\old', 'app\\old', undefined]);
  assert.deepEqual(sameNameHints([{ name: 'a.md', folder: '/Users/pat/x' }, { name: 'a.md', folder: '/Users/pat/y/x' }], '/').map((f) => f.where), ['pat/x', 'y/x']);
});
