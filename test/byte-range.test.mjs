import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { byteRange } from '../byte-range.mjs';

test('byteRange reads the part of a file a Range header asks for', () => {
  assert.deepEqual(byteRange('bytes=0-', 1000), { start: 0, end: 999 });
  assert.deepEqual(byteRange('bytes=100-199', 1000), { start: 100, end: 199 });
  assert.deepEqual(byteRange('bytes=900-5000', 1000), { start: 900, end: 999 }, 'an end past the file stops at its last byte');
  assert.deepEqual(byteRange('bytes=-100', 1000), { start: 900, end: 999 }, 'the last 100 bytes');
  assert.deepEqual(byteRange('bytes=-5000', 1000), { start: 0, end: 999 });
  assert.equal(byteRange(undefined, 1000), null, 'no header: the whole file');
  assert.equal(byteRange('bytes=0-1,5-9', 1000), null, 'several ranges: the whole file');
  assert.equal(byteRange('items=0-1', 1000), null);
  assert.equal(byteRange('bytes=9-1', 1000), null);
  assert.equal(byteRange('bytes=1000-', 1000), 'bad', 'past the end: 416');
  assert.equal(byteRange('bytes=-0', 1000), 'bad');
  assert.equal(byteRange('bytes=0-', 0), 'bad');
});

test('sound files are listed in Files and play in both previews (#1465)', () => {
  const root = path.join(import.meta.dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const server = read('server.mjs'), index = read('index.html'), view = read('view.html');
  const out = new Set(server.match(/const OUTPUT_EXT = new Set\(\[([^\]]+)\]\)/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1)));
  const tabView = new RegExp(index.match(/const TAB_VIEW = \/(.+)\/i;/)[1], 'i'), shows = new RegExp(view.match(/const SHOWS = \/(.+)\/i;/)[1], 'i');
  for (const ext of ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'aac', 'opus']) {
    assert.ok(out.has(ext), `a .${ext} counts as output`);
    assert.match(server, new RegExp(`\\b${ext}: 'audio/`), `.${ext} is sent as audio`);
    assert.ok(tabView.test(`a.${ext}`) && shows.test(`a.${ext}`), `.${ext} opens in Docket`);
  }
  for (const page of [index, view]) assert.match(page, /<audio class="snd" controls preload="metadata"/);
  assert.match(server, /byteRange\(req\.headers\.range/, 'the raw file answers Range requests');
});
