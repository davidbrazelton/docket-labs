// The phone app's files (#1794, relay/phone/): what it is served with and what it talks to agree with Docket's side,
// so a QR code a computer shows opens the app, and the app reaches the relay that computer is on. The app itself was
// tried in a browser against a test copy (see the pull request); here only what can drift apart is checked.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DESK_RELAY_URL, remoteMessage } from '../remote.mjs';
import { PHONE_APP_URL } from '../phone.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'relay', 'phone');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');

test('the app reaches the relay every Docket uses, and its headers let it reach only that', () => {
  assert.ok(read('app.mjs').includes(`'${DESK_RELAY_URL}'`), 'app.mjs names DESK_RELAY_URL');
  const csp = read('_headers').match(/Content-Security-Policy: (.+)/)[1];
  assert.match(csp, new RegExp(`connect-src 'self' ${DESK_RELAY_URL.replace('https://', 'wss://').replace(/\./g, '\\.')}(;|$)`));
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
});

test('the QR code\'s address is where the app is served', () => {
  const host = new URL(PHONE_APP_URL).host;
  assert.match(read('wrangler.toml'), new RegExp(`pattern = "${host.replace(/\./g, '\\.')}", custom_domain = true`));
});

test('the service worker keeps every file the app needs, and they all exist', () => {
  const files = JSON.parse(read('sw.js').match(/const FILES = (\[.*\]);/)[1].replace(/'/g, '"'));
  for (const f of files.filter((x) => x !== './')) assert.ok(fs.existsSync(path.join(DIR, f)), f);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  for (const i of manifest.icons) assert.ok(files.includes(i.src), `${i.src} is kept for offline`);
  assert.ok(read('index.html').includes('src="app.mjs"') && read('index.html').includes('href="manifest.webmanifest"'));
  for (const f of ['wrangler.toml', 'README.md', '.assetsignore']) assert.ok(read('.assetsignore').includes(f), `${f} is not served`);
});

test('the app\'s scripts parse', () => {
  for (const f of ['app.mjs', 'channel.mjs', 'sw.js']) execFileSync(process.execPath, ['--check', path.join(DIR, f)]);
});

test('a message from a phone tells the session the person is on a phone', () => {
  const note = remoteMessage({ text: 'hi' }, 'Pixel 9', 'HOST-PC', true).context;
  assert.match(note, /sent from a phone, "Pixel 9"/);
  assert.match(note, /reads your replies on a phone/);
  assert.match(remoteMessage({ text: 'hi' }, 'LAPTOP', 'HOST-PC').context, /another computer, "LAPTOP"/);
});
