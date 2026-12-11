// Hidden desks never reach the person (#1367): the one check (notify-gate.mjs), and a guard that fails when an alert
// in the page (desktop notification, chime, cache tone, Read aloud) or a notice from the app skips it. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mayNotify } from '../notify-gate.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').split(/\r?\n/);
const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');

// a1 (shown) and h1 (hidden); sessions: top on h1, kid on a1 started by top, grandkid on a1, own on a1.
const desks = { top: 'h1', kid: 'a1', grandkid: 'a1', own: 'a1', loopA: 'a1', loopB: 'a1' };
const parents = { kid: 'top', grandkid: 'kid', loopA: 'loopB', loopB: 'loopA' };
const env = { deskOf: (id) => desks[id], parentOf: (id) => parents[id] || null, hidden: (d) => d === 'h1' };

test('a session on a hidden desk, and every session under it on any desk, never notifies', () => {
  assert.equal(mayNotify('top', env), false);
  assert.equal(mayNotify('kid', env), false, 'a child on a shown desk, started from a hidden one');
  assert.equal(mayNotify('grandkid', env), false);
});

test('a session with nothing hidden above it notifies, and a loop of parents ends', () => {
  assert.equal(mayNotify('own', env), true);
  assert.equal(mayNotify('loopA', env), true);
});

// The page: each place that alerts must sit in a top-level statement (the function or handler it is in) that asks
// mayNotify, or be one of the few below, each for its own reason. A new alert path fails here until it is gated.
const SINKS = [/new Notification\(/, /\btalk\?\.(settled|signinNeeded|turnEnded|childReport)\(/, /(?<![.\w])notify\(/, /\bbeepFor\(/, /\bchime\(/, /\bcacheTone\(/];
const EXEMPT = {
  notify: 'its callers ask mayNotify, and it asks again itself',
  beepFor: 'called only from notify, which asks mayNotify',
  chime: 'the chime itself',
  cacheTone: 'the tone itself',
  checkCacheWarnings: 'plays only for what cacheDue lets through, and cacheDue asks mayNotify',
  toggleSound: 'a sample chime when you turn sound on',
  drawRemoteAsks: 'another computer asking to connect: not from any desk',
  keyWire: 'the Key\'s ▶ buttons play each sound on request',
};
const statementOf = (i) => { while (i > 0 && !/^[A-Za-z_$(]/.test(page[i])) i--; return i; };
const nameOf = (line) => (line.match(/^(?:async )?function (\w+)|^(?:const|let) (\w+)/) || []).slice(1).find(Boolean) || line.slice(0, 60);

test('every alert in the page goes through mayNotify', () => {
  const bad = [];
  page.forEach((line, i) => {
    if (!SINKS.some((r) => r.test(line)) || /^\s*\/\//.test(line)) return;
    const start = statementOf(i), name = nameOf(page[start]);
    if (EXEMPT[name] || page.slice(start, i + 1).join('\n').includes('mayNotify(')) return;
    bad.push(`index.html:${i + 1} (in ${name}): ${line.trim().slice(0, 120)}`);
  });
  assert.deepEqual(bad, [], 'an alert that skips mayNotify (gate it, or add it to EXEMPT with the reason)');
});

test('the page\'s other ways to reach you ask mayNotify too', () => {
  const body = (name) => { const i = page.findIndex((l) => new RegExp(`^(?:async )?function ${name}\\(`).test(l)); assert.ok(i >= 0, name); let j = i + 1; while (j < page.length && page[j] !== '}') j++; return page.slice(i, j + 1).join('\n'); };
  assert.match(body('cacheDue'), /mayNotify\(/, 'the cache tone');
  assert.match(body('readNeedOf'), /muted: [^,]*mayNotify\(/, 'Read aloud: a quiet session reads as muted');
  assert.match(body('waitingCount'), /mayNotify\(/, 'the count on desk tabs and in the title');
  assert.match(body('nextWaiting'), /mayNotify\(/, 'Read aloud\'s "next waiting"');
  assert.match(body('mayNotify'), /\.quiet/, 'the app\'s word on a session counts, for a desk hidden on another computer');
});

test('the app marks quiet what it sends pages and other computers, from the one check', () => {
  assert.match(server, /import \{ mayNotify \} from '\.\/notify-gate\.mjs'/);
  const summary = server.slice(server.indexOf('function summary(s)'), server.indexOf('\n}', server.indexOf('function summary(s)')));
  assert.match(summary, /notifies\(s\.id\) \? \{\} : \{ quiet: true \}/, 'live sessions');
  assert.match(server, /client\.hidden \|\| !notifies\(r\.sessionId\) \? \{ quiet: true \}/, 'saved sessions in the list');
  assert.match(server, /!== hiddenWas\) for \(const s of live\.values\(\)\) pushSession\(s\)/, 'hiding or showing a desk sends its sessions again');
});
