// Tests for the phone channel (#1793): a phone (relay/phone/channel.mjs, WebCrypto only) reaching this computer
// through the relay's stand-in (relay/desks/local.mjs), and this computer's side (phone.mjs). The relay passes only
// ciphertext, a computer without the paired key cannot answer, and a frame replayed or changed ends the channel.
// Run with: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { makeCertificate, newRelayKey, relayRoom, relayHost } from '../remote.mjs';
import { startRelay } from '../relay/desks/local.mjs';
import { connectPhone, newDeviceKey, newEphemeral, sealer, channelKeys, transcriptOf, frame, frameReader, concat, MAGIC,
  pairLink, parsePairLink, b64u } from '../relay/phone/channel.mjs';
import { servePhone, hostIdentity, isPhoneStart, phoneHardStop, trustLapsed, newPairSecret, samePairSecret, PHONE_TRUST_DAYS } from '../phone.mjs';

let relay, url;
before(async () => { relay = await startRelay(0); url = `http://127.0.0.1:${relay.port}`; });
after(async () => { await relay?.close(); });

// A computer on the relay that serves phones; seen: every byte that came in from the relay, to look for plain text.
async function computer({ authorize, onRequest, keyPem }) {
  const key = newRelayKey(), cert = keyPem ? { key: keyPem } : makeCertificate();
  const identity = await hostIdentity(cert.key), seen = [], chans = [];
  const line = relayHost({ relay: url, key, onStream: (s) => {
    s.on('error', () => {});
    s.once('data', (c) => {
      s.pause(); s.unshift(c);
      if (!isPhoneStart(c)) return s.destroy();
      s.on('data', (d) => seen.push(Buffer.from(d)));
      chans.push(servePhone(s, { identity, authorize, onRequest }));
    });
  } });
  await new Promise((r) => setTimeout(r, 300)); // the line opens
  return { room: relayRoom(key), identity, seen, chans, close: () => line.close() };
}

test('a paired phone connects, asks, and gets live updates; the relay sees no plain text', async () => {
  const c = await computer({
    authorize: async (m) => (m.code === '123456' ? { t: 'ok', desks: [{ id: 'd1', name: 'Sales' }] } : { t: 'need-code', error: 'Type a code' }),
    onRequest: async (m) => ({ status: 200, json: { echo: m.body?.text, path: m.path } }),
  });
  const device = await newDeviceKey();
  const p = await connectPhone({ relay: url, room: c.room, hostPub: c.identity.raw, device, auth: { name: 'Pixel', code: '123456' }, WS: WebSocket });
  assert.equal(p.hello.t, 'ok');
  assert.deepEqual(p.hello.desks, [{ id: 'd1', name: 'Sales' }]);
  const secret = 'PLAINTEXT-MARKER-' + Math.random();
  const answers = await Promise.all([1, 2, 3].map((n) => p.request('POST', `/api/sessions/s${n}/send`, { text: secret })));
  for (const [i, r] of answers.entries()) { assert.equal(r.status, 200); assert.equal(r.json.echo, secret); assert.equal(r.json.path, `/api/sessions/s${i + 1}/send`); }
  const got = new Promise((r) => p.onEvent(r));
  c.chans[0].send({ t: 'ev', msg: { t: 'session', id: 's1' } });
  assert.deepEqual(await got, { t: 'session', id: 's1' });
  assert.ok(!Buffer.concat(c.seen).includes(secret), 'the plain text never crossed the relay');
  p.close(); c.close();
});

test('a phone without the code is asked for one, and can send it on the same channel', async () => {
  const c = await computer({
    authorize: async (m) => (m.code === '654321' ? { t: 'ok' } : { t: 'need-code', error: 'Type a code' }),
    onRequest: async () => ({ status: 200, json: { ok: true } }),
  });
  const p = await connectPhone({ relay: url, room: c.room, hostPub: c.identity.raw, device: await newDeviceKey(), auth: { name: 'Pixel' }, WS: WebSocket });
  assert.equal(p.hello.t, 'need-code');
  await assert.rejects(Promise.race([p.request('GET', '/api/sessions'), new Promise((_, rej) => setTimeout(() => rej(new Error('no answer')), 1500))]));
  p.close(); c.close();
  // on a new channel the request before the code ends it; with the code it is let in
  const c2 = await computer({ authorize: async (m) => (m.code === '654321' ? { t: 'ok' } : { t: 'need-code' }), onRequest: async () => ({ status: 200, json: { ok: 1 } }) });
  const p2 = await connectPhone({ relay: url, room: c2.room, hostPub: c2.identity.raw, device: await newDeviceKey(), auth: { name: 'Pixel' }, WS: WebSocket });
  assert.equal(p2.hello.t, 'need-code');
  const ok = new Promise((r) => p2.onEvent(r));
  await p2.send({ t: 'code', code: '654321' });
  assert.equal((await ok).t, 'ok');
  assert.equal((await p2.request('GET', '/api/sessions')).json.ok, 1);
  p2.close(); c2.close();
});

test('a computer without the paired key cannot answer: the phone sends nothing more', async () => {
  let authed = false;
  const c = await computer({ authorize: async () => { authed = true; return { t: 'ok' }; }, onRequest: async () => ({ status: 200 }) });
  const other = await hostIdentity(makeCertificate().key);
  await assert.rejects(connectPhone({ relay: url, room: c.room, hostPub: other.raw, device: await newDeviceKey(), auth: { name: 'x' }, WS: WebSocket }),
    /not the one this phone was paired with/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(authed, false);
  c.close();
});

test('the authorize step gets the proven device key, and a refused phone is cut off', async () => {
  const device = await newDeviceKey();
  let seenDevice = null;
  const c = await computer({ authorize: async (m, ch) => { seenDevice = ch.device; return { t: 'refused', error: 'This phone was removed' }; }, onRequest: async () => ({ status: 200 }) });
  const p = await connectPhone({ relay: url, room: c.room, hostPub: c.identity.raw, device, auth: { name: 'x' }, WS: WebSocket });
  assert.equal(p.hello.t, 'refused');
  assert.equal(seenDevice, b64u(device.raw));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(c.chans[0].ready, false);
  c.close();
});

test('sealed frames open once, in order: a replayed or changed frame does not', async () => {
  const a = await newEphemeral(), b = await newEphemeral(), host = await hostIdentity(makeCertificate().key);
  const t = transcriptOf(a.raw, b.raw, host.raw);
  const phone = sealer(await channelKeys(a.privateKey, b.raw, t, 'phone')), comp = sealer(await channelKeys(b.privateKey, a.raw, t, 'host'));
  const one = await phone.seal({ n: 1 }), two = await phone.seal({ n: 2 });
  assert.deepEqual(await comp.open(one), { n: 1 });
  await assert.rejects(comp.open(one)); // replayed
  const comp2 = sealer(await channelKeys(b.privateKey, a.raw, t, 'host'));
  await assert.rejects(comp2.open(two)); // out of order
  const bent = one.slice(); bent[3] ^= 1;
  await assert.rejects(sealer(await channelKeys(b.privateKey, a.raw, t, 'host')).open(bent)); // changed
});

test('frames come whole from any pieces; the magic tells a phone from a TLS hello', () => {
  const got = [], read = frameReader((f) => got.push(Buffer.from(f).toString()), { skip: 4 });
  const bytes = concat(MAGIC, frame(new TextEncoder().encode('hello')), frame(new TextEncoder().encode('world')));
  for (const b of bytes) read(Uint8Array.of(b));
  assert.deepEqual(got, ['hello', 'world']);
  assert.ok(isPhoneStart(Buffer.from(bytes)));
  assert.ok(!isPhoneStart(Buffer.from([0x16, 3, 1, 0, 0xa5])));
});

test('the pairing link carries the room, the computer key and the secret', async () => {
  const host = await hostIdentity(makeCertificate().key), secret = newPairSecret();
  const link = pairLink('https://phone.docket.center/', 'ABCDEFGHIJKLMNOP', host.raw, secret);
  assert.match(link, /^https:\/\/phone\.docket\.center\/#pair=/);
  const back = parsePairLink(link);
  assert.equal(back.room, 'ABCDEFGHIJKLMNOP');
  assert.deepEqual([...back.hostPub], [...host.raw]);
  assert.ok(samePairSecret(back.secret, secret));
  assert.ok(!samePairSecret(newPairSecret(), secret));
  assert.equal(parsePairLink('https://x/#pair=nope'), null);
});

test('merging from a phone needs a code; trust lasts 30 days from the last code', () => {
  assert.equal(phoneHardStop('POST', '/api/sessions/abc/send', { text: 'merge' }), 'Merging');
  assert.equal(phoneHardStop('POST', '/api/sessions/abc/send', { text: '  Merge #146 please' }), 'Merging');
  assert.equal(phoneHardStop('POST', '/api/sessions/abc/send', { text: 'what would a merge do?' }), null);
  assert.equal(phoneHardStop('GET', '/api/sessions', undefined), null);
  const now = Date.now();
  assert.equal(trustLapsed({ codeAt: now - 86400e3 }, now), false);
  assert.equal(trustLapsed({ codeAt: now - (PHONE_TRUST_DAYS + 1) * 86400e3 }, now), true);
  assert.equal(trustLapsed({}, now), true);
});
