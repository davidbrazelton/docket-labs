// Tests for Read aloud's turn among connected computers (#1681): one speaks at a time, a turn ends on its own when
// not renewed, a waiting computer goes next, a line said elsewhere is not said again, and the computer used last says
// a line both have. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTurns, claim, release, undo, heard, TURN_MS, WANT_MS, SAID_MS, GRACE_MS } from '../voice-turn.mjs';

const A = { by: 'a', name: 'Work' }, B = { by: 'b', name: 'Home' };

test('one computer at a time; the other waits until it gives the turn back', () => {
  const t = newTurns();
  assert.deepEqual(claim(t, { ...A, about: 's1:q' }, 0), { go: true });
  const w = claim(t, { ...B, about: 's2:q' }, 10);
  assert.equal(w.who, 'Work'); assert.ok(w.wait > 0);
  assert.ok(claim(t, { ...A, renew: true }, 3000).go, 'renewing while it speaks');
  assert.ok(claim(t, { ...B, about: 's2:q' }, 3100).wait);
  release(t, 'a');
  assert.deepEqual(claim(t, { ...B, about: 's2:q' }, 3200), { go: true });
});

test('a turn not renewed ends by itself: a computer that crashed holds the others up for TURN_MS at most', () => {
  const t = newTurns();
  claim(t, { ...A, about: 's1:q' }, 0);
  assert.ok(claim(t, { ...B, about: 's2:q' }, TURN_MS - 1).wait);
  assert.ok(claim(t, { ...B, about: 's2:q' }, TURN_MS + 1).go);
});

test('take turns: the computer that waited goes before the next line of the one that spoke', () => {
  const t = newTurns();
  claim(t, { ...A, about: 's1:q' }, 0);
  claim(t, { ...B, about: 's2:q' }, 100); // waits
  const again = claim(t, { ...A, about: 's3:q' }, 2000); // A's next line, still holding: B goes first
  assert.equal(again.who, 'Home'); assert.ok(again.wait);
  assert.ok(claim(t, { ...B, about: 's2:q' }, 2100).go);
  release(t, 'b');
  assert.ok(claim(t, { ...A, about: 's3:q' }, 4000).go, 'then A again');
});

test('a waiting computer that gave up no longer holds the speaker back', () => {
  const t = newTurns();
  claim(t, { ...A, about: 's1:q' }, 0);
  claim(t, { ...B, about: 's2:q' }, 100);
  assert.ok(claim(t, { ...A, about: 's3:q' }, 100 + WANT_MS + 1).go);
});

test('a line said on one computer is dropped on the other', () => {
  const t = newTurns();
  claim(t, { ...A, about: 's1:merge' }, 0);
  release(t, 'a');
  assert.deepEqual(claim(t, { ...B, about: 's1:merge' }, 5000), { drop: true, who: 'Work' });
  assert.ok(claim(t, { ...B, about: 's1:done' }, 5000).go, 'another line about it still goes');
  release(t, 'b');
  assert.ok(claim(t, { ...B, about: 's1:merge' }, SAID_MS + 1).go, 'said long ago: a new line');
});

test('the computer used last says a line both have; the other waits a moment, then says its own lines', () => {
  const t = newTurns();
  heard(t, 'b', { name: 'Home', activeAt: 50000 }, 50000);
  const w = claim(t, { ...A, about: 's1:q', activeAt: 1000 }, 60000);
  assert.ok(w.wait && w.grace, 'Work waits for Home');
  assert.ok(claim(t, { ...B, about: 's1:q', activeAt: 50000 }, 60500).go);
  assert.deepEqual(claim(t, { ...A, about: 's1:q', activeAt: 1000 }, 61000), { drop: true, who: 'Home' });
  release(t, 'b');
  assert.ok(claim(t, { ...A, about: 's2:q', activeAt: 1000 }, 61000).wait, 'a line only Work has waits the grace');
  assert.ok(claim(t, { ...A, about: 's2:q', activeAt: 1000 }, 61000 + GRACE_MS).go, '...and then goes');
});

test('a line wanted by the computer used last is left to it', () => {
  const t = newTurns();
  claim(t, { by: 'c', name: 'Laptop', about: 'x:q' }, 0); // someone else speaks
  claim(t, { ...B, about: 's1:q', activeAt: 900 }, 100); // Home waits for it
  assert.deepEqual(claim(t, { ...A, about: 's1:q', activeAt: 10 }, 200), { drop: true, who: 'Home' });
});

test('undo: a turn another computer refused counts as not given', () => {
  const t = newTurns();
  claim(t, { ...A, about: 's1:q' }, 0);
  undo(t, 'a', 's1:q');
  assert.ok(claim(t, { ...B, about: 's1:q' }, 10).go, 'not held, not said');
});
