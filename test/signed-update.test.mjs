// Tests for signed updates (#1438): the signature check, the refusals of anything that would go backwards, and what
// ☰ says about the routes. The bundle itself, made by the publish and fetched by git, is tested in
// test/update-publish.test.mjs. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { signManifest, readSigned, olderWhy, compareVersions, copyOf, routePath, routesText, trustedKeys, UPDATE_KEYS } from '../signed-update.mjs';

const pair = () => crypto.generateKeyPairSync('ed25519');
const pubOf = (k) => k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const m = { kind: 'docket-bundle', copy: 'local', ref: 'refs/docket/local', commit: 'a'.repeat(40), version: '1.309.0', at: Date.UTC(2026, 11, 8), file: 'docket-aaaaaaaaaaaa.bundle', size: 10, sha256: 'b'.repeat(64) };

test('Docket ships a public key, and only the public half', () => {
  assert.ok(UPDATE_KEYS.length >= 1);
  for (const k of UPDATE_KEYS) {
    const key = crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' });
    assert.equal(key.asymmetricKeyType, 'ed25519');
  }
});

test('a signed manifest reads back; a changed, unsigned or wrongly signed one is refused', () => {
  const k = pair(), keys = [pubOf(k)];
  const doc = signManifest(m, k.privateKey);
  assert.deepEqual(readSigned(JSON.stringify(doc), { keys, kind: 'docket-bundle', copy: 'local' }).manifest, m);
  assert.deepEqual(readSigned(Buffer.from(JSON.stringify(doc)), { keys }).manifest, m);
  const changed = { ...doc, manifest: doc.manifest.replace('1.309.0', '9.999.0') };
  assert.match(readSigned(changed, { keys }).why, /signature does not match/);
  assert.match(readSigned({ manifest: doc.manifest }, { keys }).why, /not signed/);
  assert.match(readSigned(signManifest(m, pair().privateKey), { keys }).why, /signature does not match/);
  assert.match(readSigned('not json', { keys }).why, /not readable/);
  assert.match(readSigned(doc, { keys, copy: 'labs' }).why, /for the local copy of Docket, not this one \(labs\)/);
  assert.match(readSigned(doc, { keys, kind: 'docket-git' }).why, /not a docket-git/);
  // Any of several keys (a change of keys keeps the old one for a while).
  assert.ok(readSigned(doc, { keys: [pubOf(pair()), ...keys] }).manifest);
});

test('a test copy can trust one more key, from the file in PORTAL_UPDATE_KEY', () => {
  assert.deepEqual(trustedKeys({}, () => 'x'), UPDATE_KEYS);
  assert.deepEqual(trustedKeys({ PORTAL_UPDATE_KEY: 'k.pem' }, (f) => `pem of ${f}`), [...UPDATE_KEYS, 'pem of k.pem']);
  const k = pair(), pem = k.publicKey.export({ type: 'spki', format: 'pem' });
  assert.ok(readSigned(signManifest(m, k.privateKey), { keys: trustedKeys({ PORTAL_UPDATE_KEY: 'k' }, () => pem) }).manifest);
});

test('nothing older is taken: signed before the last one taken, or an older version', () => {
  assert.equal(olderWhy(m, { version: '1.308.0', last: { at: m.at - 1 } }), '');
  assert.equal(olderWhy(m, { version: '1.309.0' }), '');
  assert.match(olderWhy(m, { version: '1.308.0', last: { at: m.at + 1 } }), /before the last signed update taken here/);
  assert.match(olderWhy(m, { version: '1.310.0' }), /v1\.309\.0, older than this install's v1\.310\.0/);
  assert.match(olderWhy({ ...m, at: undefined }, {}), /no signed time/);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.308.0', '1.308.0'), 0);
  assert.equal(compareVersions('1.308', '1.308.1'), -1);
});

test('each copy has its own files, at the same paths on updates.docket.center and in a shared folder', () => {
  assert.equal(copyOf(null), 'private');
  assert.equal(copyOf({ edition: 'local' }), 'local');
  assert.equal(copyOf({ edition: 'labs' }), 'labs');
  assert.equal(routePath('labs', 'latest.json'), 'v1/labs/latest.json');
});

test('☰ says which route an update came by and why the ones before it failed', () => {
  assert.equal(routesText({ route: 'GitHub', tried: [] }), '');
  assert.equal(routesText({ route: 'updates.docket.center', tried: [{ route: 'GitHub', why: 'could not resolve host' }] }),
    'From updates.docket.center, since the routes before it failed:\nGitHub: could not resolve host');
  assert.equal(routesText({ tried: [{ route: 'GitHub', why: 'a' }, { route: 'updates.docket.center', why: 'refused: it is not signed' }] }),
    'GitHub: a\nupdates.docket.center: refused: it is not signed');
});
