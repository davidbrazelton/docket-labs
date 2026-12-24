// Tests for net-check.mjs, the no-internet and service-down tag (#1745). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { netTargets, netStart, netNext, statusIncident, netErrorText, HEARD_MS } from '../net-check.mjs';

const brandsOf = (c) => c.brands;
const now = Date.parse('2026-12-17T12:00:00Z');

test('targets: each service once; a gateway desk asks its gateway, a Bedrock desk nothing, a remote desk nothing', () => {
  const t = netTargets([
    { name: 'A', brands: ['claude', 'codex'] },
    { name: 'B', brands: ['claude', 'grok'] },
    { name: 'Acme', brands: ['claude'], gateway: { url: 'https://gw.example.com' } },
    { name: 'AWS', brands: ['claude'], awsProfile: 'prod' },
    { name: 'Far', brands: ['grok'], remote: true },
  ], brandsOf);
  assert.deepEqual(t.map((x) => x.key), ['claude', 'codex', 'grok', 'gw:https://gw.example.com']);
  assert.equal(t.find((x) => x.brand === 'claude' && x.key !== 'claude').name, "Acme's gateway");
  assert.deepEqual(netTargets([{ name: 'AWS', brands: ['claude'], awsProfile: 'p' }], brandsOf), []);
});

const T = netTargets([{ name: 'A', brands: ['claude', 'codex'] }], brandsOf);

test('no internet shows only after two rounds in a row, and goes on the first round that answers', () => {
  const none = { targets: T, answered: { claude: false, codex: false }, neutral: false, now };
  let n = netNext(netStart(), none);
  assert.equal(n.state, 'ok');
  n = netNext(n, { ...none, now: now + 10_000 });
  assert.equal(n.state, 'offline'); assert.deepEqual(n.down, []); assert.equal(n.since, now + 10_000);
  n = netNext(n, { targets: T, answered: { claude: true, codex: true }, neutral: null, now: now + 20_000 });
  assert.equal(n.state, 'ok'); assert.equal(n.since, now + 20_000);
});

test('one service not answering while the neutral sites do: that service is down, after two rounds', () => {
  const r = { targets: T, answered: { claude: false, codex: true }, neutral: true, now };
  let n = netNext(netStart(), r);
  assert.equal(n.state, 'ok');
  n = netNext(n, r);
  assert.equal(n.state, 'down'); assert.deepEqual(n.down, ['Claude']);
});

test('a blip, one bad round between good ones, shows nothing', () => {
  let n = netNext(netStart(), { targets: T, answered: { claude: false, codex: false }, neutral: false, now });
  n = netNext(n, { targets: T, answered: { claude: true, codex: true }, neutral: null, now });
  n = netNext(n, { targets: T, answered: { claude: false, codex: false }, neutral: false, now });
  assert.equal(n.state, 'ok');
});

test('a reply a session got lately counts: a network that only lets the sessions through is never offline', () => {
  const r = { targets: T, answered: { claude: false, codex: false }, neutral: false, heard: { claude: now - 30_000 }, now };
  let n = netNext(netStart(), r); n = netNext(n, r);
  assert.equal(n.state, 'down'); assert.deepEqual(n.down, ['Codex']); // Claude answered its session; Codex did not
  const old = { ...r, heard: { claude: now - HEARD_MS - 1 } };
  n = netNext(netNext(netStart(), old), old);
  assert.equal(n.state, 'offline');
});

test('the status page counts only a major or critical outage', () => {
  assert.equal(statusIncident({ status: { indicator: 'major', description: 'Partial System Outage' } }), 'Partial System Outage');
  assert.equal(statusIncident({ status: { indicator: 'critical', description: 'Major System Outage' } }), 'Major System Outage');
  assert.equal(statusIncident({ status: { indicator: 'minor', description: 'Minor Service Outage' } }), null);
  assert.equal(statusIncident({ status: { indicator: 'none', description: 'All Systems Operational' } }), null);
  assert.equal(statusIncident(null), null);
});

test('connection errors are told from other errors', () => {
  for (const t of ['API Error: Connection error.', 'getaddrinfo ENOTFOUND api.anthropic.com', 'TypeError: fetch failed', 'read ECONNRESET', 'socket hang up'])
    assert.ok(netErrorText(t), t);
  for (const t of ['API Error: 529 Overloaded', 'Prompt is too long', 'Invalid API key', '']) assert.ok(!netErrorText(t), t);
});
