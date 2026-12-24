// Docket on a phone (#1793): the computer's side of the phone channel (relay/phone/channel.mjs says how it works). A
// phone knocks on this computer's room on the Docket relay like another Docket does; its first bytes ("DKP1", not a
// TLS hello) send it here instead of to the HTTPS server. The parts with no Docket state are here, so
// test/phone-channel.test.mjs can try them; server.mjs decides who may connect and what they may ask.
import crypto from 'node:crypto';
import { MAGIC, frame, frameReader, newEphemeral, transcriptOf, signWith, verifyWith, channelKeys, sealer, concat, unb64u, b64u,
  HOST_LABEL, DEVICE_LABEL } from './relay/phone/channel.mjs';

// How long a phone stays trusted after its last authenticator code, and which messages need a code whatever the trust.
export const PHONE_TRUST_DAYS = 30;
// How long the QR code for Add a phone works.
export const PHONE_PAIR_MINUTES = 10;
// Where the phone app is (#1794). PORTAL_PHONE_APP points a test copy at another.
export const PHONE_APP_URL = 'https://phone.docket.center';

// Whether a relay stream's first bytes are a phone's (the magic), rather than another Docket's TLS hello (0x16).
export const isPhoneStart = (chunk) => chunk?.length >= MAGIC.length && MAGIC.every((b, i) => chunk[i] === b);

// This computer's signing key for phones: the key of its Remote Desks certificate, so pairing a phone and pairing
// another Docket trust the same key. raw: the public key as the QR code carries it (65 bytes).
export async function hostIdentity(keyPem) {
  const k = crypto.createPrivateKey(keyPem);
  const privateKey = await crypto.webcrypto.subtle.importKey('pkcs8', k.export({ type: 'pkcs8', format: 'der' }), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const { x, y } = crypto.createPublicKey(k).export({ format: 'jwk' });
  return { privateKey, raw: concat(Uint8Array.of(4), unb64u(x), unb64u(y)) };
}
export const newPairSecret = () => b64u(crypto.randomBytes(18));
export const samePairSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Whether a phone's trust has run out (it has to type an authenticator code to connect).
export const trustLapsed = (phone, now = Date.now()) => !(now - Number(phone?.codeAt || 0) < PHONE_TRUST_DAYS * 86400e3);

// Requests from a phone that need an authenticator code each time, whatever the trust: merging (the Merge button
// sends "merge" to the session that asks for it). Files are not passed to a phone yet (#1794).
export function phoneHardStop(method, p, body) {
  if (method === 'POST' && /^\/api\/sessions\/[\w-]+\/send$/.test(p) && /^\s*merge\b/i.test(String(body?.text || ''))) return 'Merging';
  return null;
}
export const PHONE_REFUSED_PATHS = ['/api/files/raw', '/api/files/download'];

// A plain-words name for a phone, from what it sent.
export const phoneName = (s) => String(s || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 60) || 'Phone';

// Serves one phone on a relay stream (a Node Duplex, its first bytes the magic). authorize(auth, ch) decides the
// phone's 'auth' and 'code' messages (auth.device is its key, checked against its signature here) and answers the
// message to send back ({ t: 'ok' } lets requests in). onRequest(m, ch) answers a 'req' with { status, json }. onClose(ch)
// when the stream ends. ch: { send(obj), close(), device, ready }.
export function servePhone(stream, { identity, authorize, onRequest, onClose = () => {}, timeout = 20000 }) {
  let box = null, transcript = null, eph = null, closed = false, chain = Promise.resolve(), out = Promise.resolve();
  const ch = {
    device: null, ready: false,
    send: (obj) => (out = out.then(async () => { if (!closed && box) stream.write(Buffer.from(frame(await box.seal(obj)))); }).catch(() => ch.close())),
    close: () => { if (closed) return; closed = true; clearTimeout(timer); try { stream.end(); } catch {} try { stream.destroy(); } catch {} onClose(ch); },
  };
  const timer = setTimeout(() => { if (!ch.ready) ch.close(); }, timeout);
  timer.unref?.();
  const read = frameReader((f) => { chain = chain.then(() => onFrame(f)).catch(() => ch.close()); }, { skip: MAGIC.length, onError: () => ch.close() });
  async function onFrame(f) {
    if (!box) {
      if (f.length !== 65 || f[0] !== 4) throw new Error('not a phone key');
      eph = await newEphemeral();
      transcript = transcriptOf(f, eph.raw, identity.raw);
      const sig = await signWith(identity.privateKey, HOST_LABEL, transcript);
      box = sealer(await channelKeys(eph.privateKey, f, transcript, 'host'));
      stream.write(Buffer.from(frame(concat(eph.raw, sig))));
      return;
    }
    const m = await box.open(f);
    if (!ch.device) { // the first message proves which phone this is
      if (m?.t !== 'auth') throw new Error('auth first');
      const device = unb64u(m.device || '');
      if (device.length !== 65 || !(await verifyWith(device, unb64u(m.sig || ''), DEVICE_LABEL, transcript))) {
        await ch.send({ t: 'refused', error: 'This phone could not prove its key.' }); await out; return ch.close();
      }
      ch.device = m.device;
    } else if (!ch.ready && m?.t !== 'code') throw new Error('not ready');
    if (m.t === 'auth' || m.t === 'code') {
      const answer = await authorize(m, ch);
      if (answer.t === 'ok') { ch.ready = true; clearTimeout(timer); }
      await ch.send(answer);
      if (answer.t === 'refused') { await out; ch.close(); }
      return;
    }
    if (m.t === 'req' && Number.isInteger(m.id)) {
      // Requests answer as they finish, each with its id; reading the next frame does not wait for them.
      Promise.resolve().then(() => onRequest(m, ch)).catch((e) => ({ status: 500, json: { error: e.message } }))
        .then((r) => ch.send({ t: 'res', id: m.id, status: r.status, json: r.json ?? {} }));
    }
  }
  stream.on('data', (c) => read(new Uint8Array(c)));
  stream.on('end', () => ch.close());
  stream.on('close', () => ch.close());
  stream.on('error', () => ch.close());
  stream.resume(); // paused while its first bytes were looked at
  return ch;
}
