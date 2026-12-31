// Add from Google Drive or Google Photos (#1857): the two sign-in addresses, the picked IDs on the way back, the Drive
// downloads and exports, the Photos picking session from start to download, and what each refusal says. Google is
// stood in for by a fake fetch. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DRIVE_SCOPE, PHOTOS_SCOPES, MAX_ITEMS, driveAuthUrl, photosAuthUrl, pickedIds, pickError, downloadDrive, durationMs, startPhotos, photosState, downloadPhotos, endPhotos } from '../google-pick.mjs';

const ID = '123-abc.apps.googleusercontent.com';
const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null },
  text: async () => typeof body === 'string' ? body : JSON.stringify(body),
  arrayBuffer: async () => { const b = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
// Answers by address: the first route whose pattern matches the URL answers it.
function fakeGoogle(routes) {
  const calls = [];
  const f = async (url, opts = {}) => { calls.push({ url, ...opts }); const r = routes.find(([re]) => re.test(url)); if (!r) throw new Error(`unexpected ${url}`); return r[1](url, opts); };
  return Object.assign(f, { calls });
}
const b64 = (t) => Buffer.from(t).toString('base64');

test('the Drive pick is a sign-in with Google\'s picker in it, drive.file only, several files allowed', () => {
  const q = Object.fromEntries(new URL(driveAuthUrl({ clientId: ID, redirectUri: 'http://127.0.0.1:4400/google/callback', state: 's', challenge: 'c', email: 'pat@example.com' })).searchParams);
  assert.equal(q.scope, DRIVE_SCOPE, 'the picker takes no other scope');
  assert.equal(q.trigger_onepick, 'true');
  assert.equal(q.allow_multiple, 'true');
  assert.equal(q.prompt, 'consent', 'required by the picker');
  assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.login_hint, 'pat@example.com');
});

test('the Photos sign-in asks only for the photos picked, and a lasting sign-in', () => {
  const q = Object.fromEntries(new URL(photosAuthUrl({ clientId: ID, redirectUri: 'http://127.0.0.1:4400/google/callback', state: 's', challenge: 'c' })).searchParams);
  assert.equal(q.scope, PHOTOS_SCOPES.join(' '));
  assert.match(q.scope, /photospicker\.mediaitems\.readonly/);
  assert.equal(q.access_type, 'offline');
  assert.equal(q.trigger_onepick, undefined);
  assert.equal(q.login_hint, undefined);
});

test('picked file IDs: comma separated, odd ones dropped, at most MAX_ITEMS', () => {
  assert.deepEqual(pickedIds(new URLSearchParams('picked_file_ids=1aB_c,2-x, 3y&code=z')), ['1aB_c', '2-x', '3y']);
  assert.deepEqual(pickedIds(new URLSearchParams('picked_file_ids=ok,../etc,a%20b')), ['ok']);
  assert.deepEqual(pickedIds(new URLSearchParams('code=z')), []);
  assert.equal(pickedIds(new URLSearchParams(`picked_file_ids=${Array.from({ length: 30 }, (_, i) => `f${i}`).join(',')}`)).length, MAX_ITEMS);
});

test('Drive: plain files download as they are, Google files come as PDF / xlsx / pptx, folders and big files are left out', async () => {
  const meta = {
    a: { name: 'notes.pdf', mimeType: 'application/pdf', size: '5' },
    b: { name: 'Plan', mimeType: 'application/vnd.google-apps.document' },
    c: { name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet' },
    d: { name: 'Deck.pptx', mimeType: 'application/vnd.google-apps.presentation' },
    e: { name: 'Stuff', mimeType: 'application/vnd.google-apps.folder' },
    f: { name: 'huge.mov', mimeType: 'video/quicktime', size: String(40e6) },
    g: { name: 'Survey', mimeType: 'application/vnd.google-apps.form' },
  };
  const f = fakeGoogle([
    [/\/files\/(\w)\?fields=/, (u) => reply(200, meta[/files\/(\w)\?/.exec(u)[1]])],
    [/\/files\/a\?alt=media&supportsAllDrives=true$/, () => reply(200, 'PDFBYTES')],
    [/\/files\/(\w)\/export\?mimeType=/, (u) => reply(200, `export of ${/files\/(\w)\//.exec(u)[1]} as ${decodeURIComponent(/mimeType=(.*)$/.exec(u)[1])}`)],
  ]);
  const r = await downloadDrive({ accessToken: 'tok', ids: Object.keys(meta), fetch: f });
  assert.deepEqual(r.files.map((x) => [x.name, x.type]), [
    ['notes.pdf', 'application/pdf'],
    ['Plan.pdf', 'application/pdf'],
    ['Budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['Deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ]);
  assert.equal(r.files[0].data, b64('PDFBYTES'));
  assert.equal(r.files[2].data, b64('export of c as application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  assert.deepEqual(r.skipped, ['Stuff: a folder', 'huge.mov: over 30 MB', 'Survey: a Google file with nothing to download']);
  assert.ok(f.calls.every((c) => c.headers.authorization === 'Bearer tok'));
  assert.ok(!f.calls.some((c) => /files\/f\?alt=media/.test(c.url)), 'a file over the limit is not downloaded');
});

test('Drive: a file Google refuses is left out with the reason; a lost sign-in or an API that is off stops the pick', async () => {
  const f = fakeGoogle([
    [/\/files\/x\?fields=/, () => reply(200, { name: 'Big doc', mimeType: 'application/vnd.google-apps.document' })],
    [/\/files\/x\/export/, () => reply(403, { error: { errors: [{ reason: 'exportSizeLimitExceeded' }], message: 'too big' } })],
  ]);
  const r = await downloadDrive({ accessToken: 't', ids: ['x'], fetch: f });
  assert.equal(r.files.length, 0);
  assert.match(r.skipped[0], /^Big doc: Google turns files of up to 10 MB/);
  const off = fakeGoogle([[/./, () => reply(403, { error: { errors: [{ reason: 'accessNotConfigured' }], message: 'Drive API has not been used in project 1' } })]]);
  await assert.rejects(downloadDrive({ accessToken: 't', ids: ['x'], fetch: off }), (e) => e.setup && /Google Drive API is not turned on/.test(e.message));
  const gone = fakeGoogle([[/./, () => reply(401, { error: { message: 'Invalid Credentials' } })]]);
  await assert.rejects(downloadDrive({ accessToken: 't', ids: ['x'], fetch: gone }), (e) => e.signin);
});

test('Photos: a picking session starts with Google\'s polling times and an /autoclose picker address', async () => {
  const f = fakeGoogle([[/photospicker\.googleapis\.com\/v1\/sessions\?requestId=r1$/, (u, o) => {
    assert.equal(o.method, 'POST');
    assert.deepEqual(JSON.parse(o.body), { pickingConfig: { maxItemCount: String(MAX_ITEMS) } });
    return reply(200, { id: 'S1', pickerUri: 'https://photos.google.com/picker/S1', pollingConfig: { pollInterval: '3.5s', timeoutIn: '1800s' }, mediaItemsSet: false });
  }]]);
  assert.deepEqual(await startPhotos({ accessToken: 't', requestId: 'r1', fetch: f }), { id: 'S1', pickerUri: 'https://photos.google.com/picker/S1/autoclose', pollMs: 3500, timeoutMs: 1800000 });
  assert.equal(durationMs('', 42), 42);
  assert.equal(durationMs('5s', 0), 5000);
  const noPhotos = fakeGoogle([[/./, () => reply(400, { error: { status: 'FAILED_PRECONDITION', message: 'no account' } })]]);
  await assert.rejects(startPhotos({ accessToken: 't', fetch: noPhotos }), /has no Google Photos library/);
  const off = fakeGoogle([[/./, () => reply(403, { error: { status: 'PERMISSION_DENIED', message: 'Photos Picker API has not been used in project 9 before or it is disabled.' } })]]);
  await assert.rejects(startPhotos({ accessToken: 't', fetch: off }), (e) => e.setup && /Google Photos Picker API is not turned on/.test(e.message));
});

test('Photos: asked after until the picks are set, then each is downloaded at full size with the sign-in', async () => {
  let asked = 0;
  const f = fakeGoogle([
    [/\/v1\/sessions\/S1$/, (u, o) => o.method === 'DELETE' ? reply(200, {}) : reply(200, ++asked < 2 ? { mediaItemsSet: false, pollingConfig: { pollInterval: '2s' } } : { mediaItemsSet: true })],
    [/\/v1\/mediaItems\?sessionId=S1&pageSize=100$/, () => reply(200, { mediaItems: [
      { id: 'p1', type: 'PHOTO', mediaFile: { baseUrl: 'https://lh3.example/p1', mimeType: 'image/jpeg', filename: 'IMG_1.jpg' } },
      { id: 'v1', type: 'VIDEO', mediaFile: { baseUrl: 'https://lh3.example/v1', mimeType: 'video/mp4', filename: 'clip.mp4', mediaFileMetadata: { videoMetadata: { processingStatus: 'READY' } } } },
    ], nextPageToken: 'more' })],
    [/\/v1\/mediaItems\?sessionId=S1&pageSize=100&pageToken=more$/, () => reply(200, { mediaItems: [
      { id: 'v2', type: 'VIDEO', mediaFile: { baseUrl: 'https://lh3.example/v2', mimeType: 'video/mp4', filename: 'new.mp4', mediaFileMetadata: { videoMetadata: { processingStatus: 'PROCESSING' } } } },
    ] })],
    [/lh3\.example\/p1=d$/, () => reply(200, 'JPEG')],
    [/lh3\.example\/v1=dv$/, () => reply(200, 'MP4')],
  ]);
  assert.deepEqual(await photosState({ accessToken: 't', id: 'S1', fetch: f }), { done: false, pollMs: 2000 });
  assert.deepEqual(await photosState({ accessToken: 't', id: 'S1', fetch: f }), { done: true });
  const r = await downloadPhotos({ accessToken: 't', id: 'S1', fetch: f });
  assert.deepEqual(r.files, [{ name: 'IMG_1.jpg', type: 'image/jpeg', data: b64('JPEG') }, { name: 'clip.mp4', type: 'video/mp4', data: b64('MP4') }]);
  assert.deepEqual(r.skipped, ['new.mp4: Google is still processing this video']);
  assert.ok(f.calls.filter((c) => /lh3/.test(c.url)).every((c) => c.headers.authorization === 'Bearer t'), 'Google requires the sign-in on the download too');
  await endPhotos({ accessToken: 't', id: 'S1', fetch: f });
  assert.equal(f.calls.at(-1).method, 'DELETE');
});

test('pickError: plain sentences, with signin and setup marked for the server', () => {
  assert.ok(pickError(401, {}, 'photos').signin);
  assert.match(pickError(404, { error: { message: 'File not found' } }, 'drive').message, /could not find that file/);
  assert.match(pickError(429, { error: { status: 'RESOURCE_EXHAUSTED' } }, 'photos').message, /too many Photos picks/);
  assert.match(pickError(500, { error: { message: 'Backend Error' } }, 'drive').message, /Backend Error/);
});

test('the page: + opens the Add menu, picks show as a chip and land in the box they started from', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(page, /id="attachBtn"[^>]*aria-haspopup="menu"/);
  assert.match(page, /id="addMenu" class="tl-menu ctx add-pop" role="menu"/);
  assert.match(page, /data-add="file"[\s\S]*\$\('fileInput'\)\.click\(\)/, 'Files on this computer still opens the file chooser');
  assert.match(page, /api\('\/api\/google\/pick', \{ client: S\.client, source \}\)/);
  assert.match(page, /if \(k\.box === boxKey\) S\.attachments\.push\(\.\.\.add\); else if \(k\.box\) \(boxFiles\[k\.box\] \|\|= \[\]\)\.push\(\.\.\.add\)/);
  assert.match(page, /photospicker\.googleapis\.com/, 'the setup steps turn on the Photos Picker API');
  assert.match(page, /picker\.googleapis\.com/, 'and the Google Picker API');
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(server, /p\.startsWith\('\/api\/google\/pick'\)\) return json\(res, 400/, 'a desk on another computer does not pick here');
  assert.match(server, /if \(login\.pick\) return pickCallback\(login, url, res, page\);/);
});
