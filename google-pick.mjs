// Add from Google Drive or Google Photos (#1857): the + in the typing box picks files there and they are added to the
// message like files from this computer. Both pickers are Google's own, in a browser tab, with the computer's Desktop
// app sign-in (google-client.json, as Open in Google Sheets uses):
// - Drive: the sign-in page with Google's file picker in it (trigger_onepick). The picked file IDs come back with the
//   sign-in, under drive.file, which reaches only the files picked. Every pick is its own sign-in; nothing is kept.
// - Photos: the Photos Picker API. The desk signs in once (google/<desk id>.photos.json); each pick makes a picking
//   session whose page opens in the browser, Docket asks Google every few seconds until it is done, then downloads them.
// Everything that talks to Google takes `fetch`, so the tests can stand in for Google.
import { googleError } from './google-sheets.mjs';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const PICKER = 'https://photospicker.googleapis.com/v1';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'; // the Drive picker takes no other scope
export const PHOTOS_SCOPES = ['https://www.googleapis.com/auth/photospicker.mediaitems.readonly', 'openid', 'email'];
// One pick brings at most this many files, each at most MAX_FILE bytes (the page's own limit for a file it is given).
export const MAX_ITEMS = 20;
export const MAX_FILE = 30e6;
// Google's own files have no bytes of their own: they come as the file each is most like.
export const EXPORTS = {
  'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  'application/vnd.google-apps.drawing': ['image/png', '.png'],
};

// The sign-in page with Google's Drive picker in it. prompt=consent is required there, and it also makes Google give
// the code again for each pick.
export function driveAuthUrl({ clientId, redirectUri, state, challenge, email }) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: DRIVE_SCOPE,
    state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
    trigger_onepick: 'true', allow_multiple: 'true', ...(email ? { login_hint: email } : {}) });
  return `${AUTH}?${q}`;
}
// The desk's one-time sign-in for Google Photos.
export function photosAuthUrl({ clientId, redirectUri, state, challenge, email }) {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: PHOTOS_SCOPES.join(' '),
    state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', ...(email ? { login_hint: email } : {}) });
  return `${AUTH}?${q}`;
}
// The file IDs on the Drive picker's way back (picked_file_ids), at most MAX_ITEMS.
export const pickedIds = (params) => String(params.get('picked_file_ids') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w-]+$/.test(s)).slice(0, MAX_ITEMS);

// A failed answer from the Drive or Photos picker APIs as one plain sentence, with signin / setup as googleError has them.
export function pickError(status, body, where) {
  let j = body; if (typeof body === 'string') { try { j = JSON.parse(body); } catch { j = null; } }
  const reason = j?.error?.errors?.[0]?.reason || j?.error?.status || '';
  const said = j?.error?.message || '';
  const api = where === 'photos' ? 'Google Photos Picker API' : 'Google Drive API';
  if (status === 401) return { signin: true, message: 'Google no longer accepts this desk\'s sign-in. Sign in to Google again.' };
  if (reason === 'accessNotConfigured' || reason === 'SERVICE_DISABLED' || /has not been used in project|is disabled/i.test(said))
    return { setup: true, message: `The ${api} is not turned on in the Google Cloud project of Docket's sign-in app. Turn it on there and try again.` };
  if (where === 'photos' && reason === 'FAILED_PRECONDITION') return { message: 'This Google account has no Google Photos library.' };
  if (where === 'photos' && reason === 'RESOURCE_EXHAUSTED') return { message: 'Google has too many Photos picks open for this account. Wait a few minutes and try again.' };
  if (reason === 'exportSizeLimitExceeded') return { message: 'Google turns files of up to 10 MB into a PDF or Office file; this one is bigger. Download it from Drive yourself.' };
  if (status === 404) return { message: 'Google could not find that file, or this account may not open it.' };
  return googleError(status, body);
}
const fail = (g) => Object.assign(new Error(g.message), g.signin ? { signin: true } : {}, g.setup ? { setup: true } : {});
async function readJson(r) { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }
async function getJson(url, accessToken, fetch, where, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { authorization: `Bearer ${accessToken}`, ...(opts.body ? { 'content-type': 'application/json' } : {}) } });
  const j = await readJson(r);
  if (!r.ok) throw fail(pickError(r.status, j, where));
  return j;
}
async function getBytes(url, accessToken, fetch, where) {
  const r = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw fail(pickError(r.status, await readJson(r), where));
  return Buffer.from(await r.arrayBuffer());
}
// A Drive file name with the extension of what it came as, so the session knows what it holds.
const withExt = (name, ext) => (name.toLowerCase().endsWith(ext) ? name : `${name.replace(/[\\/:*?"<>|]/g, '_')}${ext}`);

// The picked Drive files, downloaded: { files: [{ name, type, data }], skipped: ['name: why'] }. Folders, Forms and
// the like have nothing to download, and a file over MAX_FILE is left out; both are said in skipped.
export async function downloadDrive({ accessToken, ids, fetch = globalThis.fetch }) {
  const files = [], skipped = [];
  for (const id of ids.slice(0, MAX_ITEMS)) {
    const meta = await getJson(`${DRIVE}/${id}?fields=id,name,mimeType,size&supportsAllDrives=true`, accessToken, fetch, 'drive');
    const name = meta.name || id;
    try {
      const ex = EXPORTS[meta.mimeType];
      if (ex) {
        const data = await getBytes(`${DRIVE}/${id}/export?mimeType=${encodeURIComponent(ex[0])}`, accessToken, fetch, 'drive');
        if (data.length > MAX_FILE) { skipped.push(`${name}: over 30 MB`); continue; }
        files.push({ name: withExt(name, ex[1]), type: ex[0], data: data.toString('base64') });
        continue;
      }
      if (String(meta.mimeType).startsWith('application/vnd.google-apps.')) { skipped.push(`${name}: ${meta.mimeType === 'application/vnd.google-apps.folder' ? 'a folder' : 'a Google file with nothing to download'}`); continue; }
      if (Number(meta.size) > MAX_FILE) { skipped.push(`${name}: over 30 MB`); continue; }
      const data = await getBytes(`${DRIVE}/${id}?alt=media&supportsAllDrives=true`, accessToken, fetch, 'drive');
      files.push({ name, type: meta.mimeType || 'application/octet-stream', data: data.toString('base64') });
    } catch (e) { if (e.signin || e.setup) throw e; skipped.push(`${name}: ${e.message}`); }
  }
  return { files, skipped };
}

// Google's durations ("3.5s") in milliseconds.
export const durationMs = (s, dflt) => { const m = /^([\d.]+)s$/.exec(String(s || '')); return m ? Math.round(Number(m[1]) * 1000) : dflt; };

// A new Photos picking session: { id, pickerUri, pollMs, timeoutMs }. pickerUri ends in /autoclose, so Google's tab
// closes itself once the person presses Done.
export async function startPhotos({ accessToken, requestId, fetch = globalThis.fetch }) {
  const j = await getJson(`${PICKER}/sessions${requestId ? `?requestId=${encodeURIComponent(requestId)}` : ''}`, accessToken, fetch, 'photos',
    { method: 'POST', body: JSON.stringify({ pickingConfig: { maxItemCount: String(MAX_ITEMS) } }) });
  if (!j?.id || !j.pickerUri) throw new Error('Google did not start the Photos pick. Try again.');
  return { id: j.id, pickerUri: `${j.pickerUri.replace(/\/$/, '')}/autoclose`, pollMs: durationMs(j.pollingConfig?.pollInterval, 3000), timeoutMs: durationMs(j.pollingConfig?.timeoutIn, 20 * 60000) };
}
// Where the pick is: { done } once the person pressed Done, else { pollMs } to ask again after.
export async function photosState({ accessToken, id, fetch = globalThis.fetch }) {
  const j = await getJson(`${PICKER}/sessions/${encodeURIComponent(id)}`, accessToken, fetch, 'photos');
  return j.mediaItemsSet ? { done: true } : { done: false, pollMs: durationMs(j.pollingConfig?.pollInterval, 3000) };
}
// The picked photos and videos, downloaded, in the same shape as downloadDrive. A video Google has not finished
// processing cannot be downloaded yet and is said in skipped.
export async function downloadPhotos({ accessToken, id, fetch = globalThis.fetch }) {
  const items = [];
  let page = '';
  do {
    const j = await getJson(`${PICKER}/mediaItems?sessionId=${encodeURIComponent(id)}&pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, accessToken, fetch, 'photos');
    items.push(...(j.mediaItems || []));
    page = j.nextPageToken || '';
  } while (page && items.length < MAX_ITEMS);
  const files = [], skipped = [];
  for (const it of items.slice(0, MAX_ITEMS)) {
    const f = it.mediaFile || {}, video = it.type === 'VIDEO', name = f.filename || `${it.id}${video ? '.mp4' : '.jpg'}`;
    const status = f.mediaFileMetadata?.videoMetadata?.processingStatus;
    if (video && status && status !== 'READY') { skipped.push(`${name}: Google is still processing this video`); continue; }
    if (!f.baseUrl) { skipped.push(`${name}: Google gave no address to download it from`); continue; }
    try {
      const data = await getBytes(`${f.baseUrl}=${video ? 'dv' : 'd'}`, accessToken, fetch, 'photos');
      if (data.length > MAX_FILE) { skipped.push(`${name}: over 30 MB`); continue; }
      files.push({ name, type: f.mimeType || (video ? 'video/mp4' : 'image/jpeg'), data: data.toString('base64') });
    } catch (e) { if (e.signin || e.setup) throw e; skipped.push(`${name}: ${e.message}`); }
  }
  return { files, skipped };
}
// Done with a picking session: Google's copy of the picks goes. Best effort.
export const endPhotos = ({ accessToken, id, fetch = globalThis.fetch }) =>
  fetch(`${PICKER}/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { authorization: `Bearer ${accessToken}` } }).catch(() => {});
