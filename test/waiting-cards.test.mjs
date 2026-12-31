// The Sign in card and the watch card wait on the person like a question form (#1525): Waiting on you, the row and the
// Summary card show them, and they go when answered.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the Sign in card is a line in Waiting on you, pressing its own button', () => {
  const page = read('index.html');
  assert.match(page, /const STRIP_CARDS = '[^']*\.signin-ask'/, 'the tray takes the Sign in card');
  assert.match(page, /class="signin-ask bx k-sign focus" data-sign="/, 'the card carries the key its line finds it by');
  assert.match(page, /g: 'sign' \}\[key\[0\]\]/, 'a line finds its Sign in card again');
  assert.match(page, /el\.matches\('\.signin-ask'\)\) return \[el\.querySelector\('\.wbtn button\.primary'\)/, 'its main button is the card\'s Sign in or Done');
  assert.match(page, /el\.matches\('\.signin-ask'\)\) return \['Sign in', /, 'the line says Sign in');
});

test('the Summary card says a sign-in waits, and goes once signed in', () => {
  const page = read('index.html'), server = read('server.mjs');
  assert.match(page, /if \(signingIn\(s\)\) return \{ cls: 'q', lines: \[`Sign in to /, 'sumNeed puts the sign-in first');
  assert.match(server, /noteAskSum\(parent, null, \{ needs: `Sign in to \$\{siteNames\(all\)\}`/, 'needs_signin leaves its Summary card at once');
  assert.match(server, /if \(!left\) sumDealt\(id, client\.id\)/, 'Done in the sign-in window takes it off');
});

test('a watch card turns the row to waiting on you, leaves a Summary card, and goes when answered', () => {
  const server = read('server.mjs');
  assert.match(server, /status: watchWaiting\(s\) \? 'requires_action' : shownStatus\(s\.status, !!s\.pingTurn\)/, 'the row asks while the card is open');
  const raise = server.match(/function raiseWatchCard\(s, ev\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(raise, /setUnread\(s, 'permission'\)/, 'it turns the row orange as a form does');
  assert.match(raise, /noteAskSum\(s, ev, \{ needs: `Continue or Stop: /, 'and leaves its Summary card');
  assert.equal(server.match(/raiseWatchCard\(s, ev\);/g)?.length, 2, 'both the exact hit and the possible conflict raise it');
  assert.match(server, /if \(how === 'continue' \|\| how === 'stop'\) sumDealt\(s\.id, s\.client\)/, 'answered, its Summary card goes');
});
