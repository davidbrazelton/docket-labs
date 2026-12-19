// The cloud check (#1472): before Anthropic cloud is picked, what in an agent's role and jobs only this computer has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudCheck, CLOUD_LINE } from '../cloud-agents.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('local paths in its role and jobs are found', () => {
  const found = cloudCheck({ role: 'Write bids. Use the price sheet in /pricing and last year\'s bids in C:\\Bids\\2026.', jobs: [{ title: 'Weekly', task: 'Read ~/notes/open.md and sum it up.' }] });
  assert.deepEqual(found.map((x) => x.what), ['Its role reads C:\\Bids\\2026', 'Its role reads /pricing', 'Its job "Weekly" reads ~/notes/open.md']);
  assert.ok(found.every((x) => x.why === 'a folder or file on this computer'));
});

test('web addresses, fractions and plain words are not paths', () => {
  assert.deepEqual(cloudCheck({ role: 'Check https://example.com/status and api.example.com/v1, split 1/2, and/or tell me. Post to #general.' }), []);
  assert.deepEqual(cloudCheck({}), []);
});

test('file watches, Docket tools and this computer are found', () => {
  const found = cloudCheck({
    role: 'Use start_session for big jobs and the private browser for sign-ins.',
    triggers: [{ kind: 'files', title: 'New price sheet', path: 'C:\\pricing', task: 'Update open bids.' }, { kind: 'checks', repo: 'acme/site', task: 'Say if they passed.' }],
    folder: 'C:\\Work\\bids',
  });
  const what = found.map((x) => x.what);
  assert.ok(what.includes("Its role uses Docket's own tools"));
  assert.ok(what.includes("Its role uses Docket's private browser"));
  assert.ok(what.includes('Its job "New price sheet" watches C:\\pricing'));
  assert.ok(what.includes('It works in C:\\Work\\bids'));
  assert.ok(!what.some((w) => /acme\/site/.test(w)), "a pull request's checks are on GitHub, not here");
});

test('at most eight, each once', () => {
  const role = Array.from({ length: 12 }, (_, i) => `/srv/data${i}`).join(' ');
  assert.equal(cloudCheck({ role }).length, 8);
  assert.equal(cloudCheck({ role: '/pricing and /pricing' }).length, 1);
});

test('cloud is one line, and the page warns before it is picked', () => {
  assert.equal(CLOUD_LINE.split('. ').length <= 2, true);
  assert.doesNotMatch(CLOUD_LINE, /Managed Agents|beta/);
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(page, /if \(ro\.dataset\.agRuns === 'cloud'\) \{[^\n]*agentCloudCheck\(f\); \}/, 'the check runs when cloud is picked');
  assert.match(page, /<b>Won't work in the cloud<\/b>/);
  assert.match(page, /\(cl\?\.hasKey \? '' : agentKeyHtml\(f\)\)/, 'the key goes in inline when the desk has none');
  const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(server, /p === '\/api\/agents\/cloud-check'/);
});
