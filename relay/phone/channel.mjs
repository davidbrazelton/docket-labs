// The phone channel (#1793): Docket on a phone reaches the computer with the desks through the Docket relay. A phone's
// browser cannot speak TLS inside the relayed WebSocket as another Docket does, so the two ends make their own
// encrypted channel with WebCrypto, which both a browser and Node have. Used by the phone app (#1794) and by the
// computer (phone.mjs). Only WebCrypto, TextEncoder and plain bytes here: no Node modules.
//
// On the relay's pipe, in order:
//   phone -> computer  "DKP1" then a frame: the phone's one-time ECDH key (P-256, 65 bytes raw)
//   computer -> phone  a frame: its one-time ECDH key, then its signature (ECDSA P-256, 64 bytes) over
//                      "docket-phone host" + the transcript, made with the key of its Remote Desks certificate
//   then sealed frames (AES-256-GCM, one key each way, the message count as the nonce), JSON inside.
// The transcript is "DKP1" + the phone's one-time key + the computer's one-time key + the computer's key. The phone
// knows the computer's key from pairing (the QR code), so a relay or anyone else in between cannot answer for it. A
// frame out of order, replayed or changed fails to open, and the channel ends.
// The first sealed message from the phone is { t: 'auth', device, sig, name, pair?, code? }: its own lasting key
// (kept on the phone, never leaving it) and its signature over "docket-phone device" + the transcript.

const enc = new TextEncoder(), dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
export const MAGIC = enc.encode('DKP1');
export const FRAME_MAX = 8 * 1024 * 1024;

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function unb64u(s) {
  const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '='.repeat((4 - t.length % 4) % 4)), (c) => c.charCodeAt(0));
}

// ---------- frames: a 4-byte length, then the bytes ----------
export function frame(u8) {
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, u8.length);
  return concat(head, u8);
}
// Takes bytes as they come (in any pieces) and calls onFrame with each whole frame. skip: bytes to drop first (the
// magic, on the computer's side). A frame over FRAME_MAX calls onError and stops.
export function frameReader(onFrame, { skip = 0, onError = () => {} } = {}) {
  let buf = new Uint8Array(0), dead = false;
  return (chunk) => {
    if (dead) return;
    buf = concat(buf, chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    if (skip) { const n = Math.min(skip, buf.length); buf = buf.slice(n); skip -= n; }
    while (buf.length >= 4) {
      const len = new DataView(buf.buffer, buf.byteOffset).getUint32(0);
      if (len > FRAME_MAX) { dead = true; onError(new Error('Frame too large')); return; }
      if (buf.length < 4 + len) return;
      const f = buf.slice(4, 4 + len);
      buf = buf.slice(4 + len);
      onFrame(f);
    }
  };
}

// ---------- keys ----------
const EC = { name: 'ECDSA', namedCurve: 'P-256' };
export async function newEphemeral() {
  const k = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return { privateKey: k.privateKey, raw: new Uint8Array(await subtle().exportKey('raw', k.publicKey)) };
}
// The phone's lasting key: not extractable, so a page script cannot copy it off the phone (it is kept in IndexedDB).
export async function newDeviceKey() {
  const k = await subtle().generateKey(EC, false, ['sign', 'verify']);
  return { privateKey: k.privateKey, raw: new Uint8Array(await subtle().exportKey('raw', k.publicKey)) };
}
export const transcriptOf = (phoneEph, hostEph, hostPub) => concat(MAGIC, phoneEph, hostEph, hostPub);
const labelled = (label, transcript) => concat(enc.encode(label), transcript);
export async function signWith(privateKey, label, transcript) {
  return new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, labelled(label, transcript)));
}
export async function verifyWith(pubRaw, sig, label, transcript) {
  try {
    const k = await subtle().importKey('raw', pubRaw, EC, false, ['verify']);
    return await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, k, sig, labelled(label, transcript));
  } catch { return false; }
}
export const HOST_LABEL = 'docket-phone host', DEVICE_LABEL = 'docket-phone device';
// The two keys (phone to computer, computer to phone) from the one-time keys, bound to the transcript.
export async function channelKeys(ephPrivate, peerRaw, transcript, role) {
  const peer = await subtle().importKey('raw', peerRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await subtle().deriveBits({ name: 'ECDH', public: peer }, ephPrivate, 256);
  const base = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const salt = new Uint8Array(await subtle().digest('SHA-256', transcript));
  const key = (info) => subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const p2h = await key('docket-phone p2h'), h2p = await key('docket-phone h2p');
  return role === 'phone' ? { send: p2h, recv: h2p } : { send: h2p, recv: p2h };
}
const ivOf = (n) => { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(n)); return iv; };
// One direction of sealed messages: seal and open count on their own, so a message out of order does not open.
export function sealer(keys) {
  let out = 0, inn = 0;
  return {
    seal: async (obj) => new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: ivOf(out++) }, keys.send, enc.encode(JSON.stringify(obj)))),
    open: async (u8) => JSON.parse(dec.decode(await subtle().decrypt({ name: 'AES-GCM', iv: ivOf(inn++) }, keys.recv, u8))),
  };
}

// ---------- pairing: what the QR code on the computer carries ----------
// <app>/#pair=<room>.<computer's key>.<one-time secret>: opening it on the phone (the camera app does) starts pairing.
export const pairLink = (app, room, hostPub, secret) => `${String(app).replace(/\/+$/, '')}/#pair=${room}.${b64u(hostPub)}.${secret}`;
export function parsePairLink(s) {
  const m = String(s || '').match(/pair=([A-Z2-7]{16})\.([\w-]{87})\.([\w-]{16,64})/);
  if (!m) return null;
  const hostPub = unb64u(m[2]);
  return hostPub.length === 65 && hostPub[0] === 4 ? { room: m[1], hostPub, secret: m[3] } : null;
}

// ---------- the phone's side ----------
// Opens a channel to the computer in room through the relay. device: newDeviceKey()'s (or the same, from IndexedDB).
// auth: { name, pair?, code? } sent with the device's proof. WS: the WebSocket class (the browser's, or ws in tests).
// Resolves { hello, request, send, close, onEvent, onClose } once the computer answers the auth: hello is its answer
// ({ t: 'ok' }, { t: 'need-code' } or { t: 'refused' }). Rejects when the computer is not the one paired with.
export function connectPhone({ relay, room, hostPub, device, auth, WS = globalThis.WebSocket, timeout = 20000 }) {
  return new Promise((resolve, reject) => {
    const url = `${String(relay).replace(/^http/, 'ws').replace(/\/+$/, '')}/v1/rooms/${room}/guest`;
    const ws = new WS(url);
    ws.binaryType = 'arraybuffer';
    let eph, box, transcript, settled = false, nextId = 1;
    const pending = new Map(), handlers = { event: () => {}, close: () => {} };
    const fail = (e) => { if (!settled) { settled = true; reject(e); } try { ws.close(); } catch {} };
    const timer = setTimeout(() => fail(new Error('No answer from the computer')), timeout);
    let out = Promise.resolve(); // sealed in order, so the computer opens them in order
    const send = (obj) => (out = out.catch(() => {}).then(async () => ws.send(frame(await box.seal(obj)))));
    let chain = Promise.resolve(); // sealed frames open in the order they came
    const read = frameReader((f) => { chain = chain.then(() => onFrame(f)).catch(fail); }, { onError: fail });
    const api = {
      request: (method, path, body, extra = {}) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        send({ t: 'req', id, method, path, body, ...extra }).catch(rej);
      }),
      send: (obj) => send(obj),
      close: () => { try { ws.close(); } catch {} },
      onEvent: (fn) => { handlers.event = fn; },
      onClose: (fn) => { handlers.close = fn; },
    };
    async function onFrame(f) {
      if (!box) { // the computer's one-time key and its signature
        const hostEph = f.slice(0, 65), sig = f.slice(65);
        transcript = transcriptOf(eph.raw, hostEph, hostPub);
        if (!(await verifyWith(hostPub, sig, HOST_LABEL, transcript))) throw Object.assign(new Error('The computer that answered is not the one this phone was paired with'), { code: 'NOT_PAIRED_HOST' });
        box = sealer(await channelKeys(eph.privateKey, hostEph, transcript, 'phone'));
        await send({ t: 'auth', device: b64u(device.raw), sig: b64u(await signWith(device.privateKey, DEVICE_LABEL, transcript)), ...auth });
        return;
      }
      const m = await box.open(f);
      if (m.t === 'res') { const p = pending.get(m.id); if (p) { pending.delete(m.id); p.res(m); } return; }
      if (m.t === 'ev') return handlers.event(m.msg);
      if (!settled) { settled = true; clearTimeout(timer); resolve({ hello: m, ...api }); return; }
      handlers.event(m); // a later 'ok' or 'need-code' (after a code), or 'bye'
    }
    ws.onopen = async () => {
      try { eph = await newEphemeral(); ws.send(concat(MAGIC, frame(eph.raw))); } catch (e) { fail(e); }
    };
    ws.onmessage = (e) => read(new Uint8Array(e.data));
    ws.onerror = () => fail(new Error('Could not reach the computer through the Docket relay'));
    ws.onclose = () => {
      clearTimeout(timer);
      for (const p of pending.values()) p.rej(new Error('The connection closed'));
      pending.clear();
      if (!settled) fail(new Error('The connection closed'));
      else handlers.close();
    };
  });
}
