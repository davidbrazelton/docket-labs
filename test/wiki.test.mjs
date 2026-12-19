// .wiki files in the file preview (#1414): Jira / Confluence and MediaWiki markup, told apart by the text itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { wikiDialect, wikiToHtml } from '../wiki.mjs';

// Lines from a real session's .wiki file (names changed).
const JIRA = `Reviewed the proposal page (v3). Overall I'm in favor.

*Good precedent*
* {{Api:Security:DualControlEnabled}} with refuse-to-start. It does {{Convert.ToBoolean(AppSettings\\["EnforceDualControl"\\])}}, so a missing setting.
* Opt-in packages, same as Endpoint.

*Concerns*
# *Permission rename needs role grants migrated.* {{Update}} to {{Change}} (TICKET-1713) breaks grants.
# *Rollback.* 2991-2995 under a 2999 cap; a-b-c stays as it is.`;

const MEDIA = `== Overview ==
This is '''bold''', ''italic'' and '''''both'''''. See [[Main Page|the main page]] and [https://example.com Example].

{| class="wikitable"
! Name !! Value
|-
| a || style="color:red" | b
|}`;

test('the style is read from the text: Jira for the real sample, MediaWiki for == headings ==', () => {
  assert.equal(wikiDialect(JIRA), 'jira');
  assert.equal(wikiDialect(MEDIA), 'mediawiki');
  assert.equal(wikiDialect('just some words'), 'jira');
  assert.equal(wikiDialect('h1. Title\n||a||b||'), 'jira');
  assert.equal(wikiDialect("= Title =\n* '''x'''"), 'mediawiki');
});

test('Jira: bold lines, bullets, numbered items, {{monospace}} and \\ escapes', () => {
  const html = wikiToHtml(JIRA);
  assert.match(html, /<p><b>Good precedent<\/b><\/p>/);
  assert.match(html, /<ul><li><code>Api:Security:DualControlEnabled<\/code> with refuse-to-start/);
  assert.match(html, /<code>Convert\.ToBoolean\(AppSettings\[&quot;EnforceDualControl&quot;\]\)<\/code>/);
  assert.match(html, /<ol><li><b>Permission rename needs role grants migrated\.<\/b> <code>Update<\/code> to <code>Change<\/code>/);
  assert.match(html, /2991-2995 under a 2999 cap; a-b-c stays/, 'hyphens inside words are not strikethrough');
  assert.equal((html.match(/<ol>/g) || []).length, 1, 'the two numbered items are one list');
});

test('Jira: headings, nested lists, links, tables, code, quotes and panels', () => {
  const html = wikiToHtml(`h2. Plan
* one
** two _it_ and -gone- and +under+
*# three
[Docs|https://example.com/x?a=1&b=2] and https://example.org/page.
||Name||Value||
|a|[link|https://x.y]|
{code:java}
if (a < b && c) { x(); }
{code}
bq. quoted
{panel:title=Note}
inside *bold*
{panel}
----`, 'jira');
  assert.match(html, /<h2>Plan<\/h2>/);
  assert.match(html, /<ul><li>one<ul><li>two <i>it<\/i> and <s>gone<\/s> and <u>under<\/u><\/li><\/ul><ol><li>three<\/li><\/ol><\/li><\/ul>/);
  assert.match(html, /<a href="https:\/\/example\.com\/x\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Docs<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.org\/page"[^>]*>https:\/\/example\.org\/page<\/a>\./);
  assert.match(html, /<table><tr><th>Name<\/th><th>Value<\/th><\/tr><tr><td>a<\/td><td><a href="https:\/\/x\.y"[^>]*>link<\/a><\/td><\/tr><\/table>/);
  assert.match(html, /<pre><code>if \(a &lt; b &amp;&amp; c\) \{ x\(\); \}<\/code><\/pre>/);
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.match(html, /<div class="wiki-panel"><b>Note<\/b><p>inside <b>bold<\/b><\/p><\/div>/);
  assert.match(html, /<hr>/);
});

test('MediaWiki: headings, bold and italic, links, lists, tables and <pre>', () => {
  const html = wikiToHtml(MEDIA + `
* one
** two
# first
; Term : meaning
 preformatted
<pre>
raw <b>not bold</b>
</pre>`);
  assert.match(html, /<h2>Overview<\/h2>/);
  assert.match(html, /<b>bold<\/b>, <i>italic<\/i> and <b><i>both<\/i><\/b>/);
  assert.match(html, /<span class="wiki-link" title="Main Page">the main page<\/span>/);
  assert.match(html, /<a href="https:\/\/example\.com"[^>]*>Example<\/a>/);
  assert.match(html, /<table><tr><th>Name<\/th><th>Value<\/th><\/tr><tr><td>a<\/td><td>b<\/td><\/tr><\/table>/);
  assert.match(html, /<ul><li>one<ul><li>two<\/li><\/ul><\/li><\/ul><ol><li>first<\/li><\/ol>/);
  assert.match(html, /<dt>Term<\/dt><dd>meaning<\/dd>/);
  assert.match(html, /<pre>preformatted<\/pre>/);
  assert.match(html, /<pre><code>raw &lt;b&gt;not bold&lt;\/b&gt;<\/code><\/pre>/);
});

test('nothing in the file becomes live HTML: tags are escaped, only http(s), mailto and ftp links are made', () => {
  for (const dialect of ['jira', 'mediawiki']) {
    const html = wikiToHtml(`<script>alert(1)</script> <img src=x onerror=alert(1)> [bad|javascript:alert(1)] [javascript:alert(1) x] "q" & 'a'`, dialect);
    assert.doesNotMatch(html, /<script|<img|href="javascript/i, dialect);
    assert.match(html, /&lt;script&gt;/, dialect);
  }
  // MediaWiki's own inline tags still work, without attributes
  assert.match(wikiToHtml('a <b>b</b> <sup>2</sup> <span onclick="x">s</span>', 'mediawiki'), /<b>b<\/b> <sup>2<\/sup> &lt;span onclick=&quot;x&quot;&gt;/);
});

test('marks it does not know stay as plain text', () => {
  const jira = wikiToHtml('{unknownmacro} !image.png! {{Template}}', 'jira');
  assert.match(jira, /\{unknownmacro\} !image\.png!/);
  assert.match(wikiToHtml('{{Template|x}} text', 'mediawiki'), /\{\{Template\|x\}\} text/);
  assert.equal(wikiToHtml(''), '');
});

test('.wiki files are listed in Files, open in Docket and render in both previews', () => {
  const root = path.join(import.meta.dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const server = read('server.mjs'), index = read('index.html'), view = read('view.html');
  const set = (name) => new Set(server.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]+)\\]\\)`))[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1)));
  assert.ok(set('OUTPUT_EXT').has('wiki'), 'a .wiki file a session wrote counts as output (the Files list)');
  assert.ok(set('PREVIEW_EXT').has('wiki'), 'and previews as text');
  assert.match(server, /wiki: e === 'wiki'/, 'the content answer says it is a .wiki file');
  assert.match(server, /'\/wiki\.mjs': \['wiki\.mjs'/, 'the pages can load the renderer');
  const tabView = new RegExp(index.match(/const TAB_VIEW = \/(.+)\/i;/)[1], 'i'), shows = new RegExp(view.match(/const SHOWS = \/(.+)\/i;/)[1], 'i');
  assert.ok(tabView.test('notes.wiki') && shows.test('notes.wiki'));
  for (const page of [index, view]) {
    assert.match(page, /import\('\/wiki\.mjs'\)/);
    assert.match(page, /f\.wiki/);
    assert.match(page, /aria-pressed="false"[^>]*>Raw text</);
  }
});
