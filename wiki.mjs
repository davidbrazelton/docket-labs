// .wiki files a session wrote, shown rendered in the file preview and view.html (#1414). Two styles are read:
// Jira / Confluence markup (h1., *bold*, {{code}}, [text|url], ||tables||) and MediaWiki (== h ==, '''bold''',
// [[link]], [url text], {| tables |}). wikiDialect() picks one from the text itself; anything neither
// understands stays as plain text. Every piece of the file's text is escaped: the only HTML that comes out is the
// renderer's own tags, a short list of MediaWiki's inline tags, and links to http(s), mailto and ftp.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SAFE_URL = /^(https?:\/\/|mailto:|ftp:\/\/)/i;
const link = (url, label) => SAFE_URL.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : null;

// Which style the text is written in: 'jira' or 'mediawiki'. A tie (or no marks at all) reads as Jira.
export function wikiDialect(text) {
  const t = String(text || '');
  const score = (tests) => tests.reduce((n, [re, w]) => n + (re.test(t) ? w : 0), 0);
  const media = score([[/^=+[^=\n].*?=+[ \t]*$/m, 3], [/'''[^'\n]+'''/, 2], [/''[^'\n]+''/, 1], [/\[\[[^\]\n]+\]\]/, 2],
    [/^\{\|/m, 3], [/<(pre|nowiki|ref|syntaxhighlight|br)\b/i, 1], [/\[https?:\/\/\S+ [^\]\n]+\]/, 2], [/^;[^\n]/m, 1], [/__[A-Z]+__/, 2]]);
  const jira = score([[/^h[1-6]\.\s/m, 3], [/\{\{[^}|\n]+\}\}/, 2], [/\{(code|noformat|quote|panel|info|note|tip|warning)(:[^}]*)?\}/, 3],
    [/^\|\|/m, 3], [/\[[^\]|\n]+\|[^\]\n]+\]/, 1], [/(^|\s)\*[^*\s\n][^*\n]*\*(?=\s|$|[.,;:!?)])/m, 1], [/\\[[\]{}*_-]/, 1], [/^bq\.\s/m, 2]]);
  return media > jira ? 'mediawiki' : 'jira';
}

export function wikiToHtml(text, dialect = wikiDialect(text)) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  return dialect === 'mediawiki' ? mediaBlocks(src) : jiraBlocks(src);
}

// Nested * and # lists (and Jira's -) from lines like "*# text", each line's marks its path.
function lists(items, inline) {
  let html = '', open = []; // open: the list tags in force, outermost first
  for (const { marks, body } of items) {
    const want = [...marks].map((m) => m === '#' ? 'ol' : 'ul');
    let keep = 0;
    while (keep < open.length && keep < want.length && open[keep] === want[keep]) keep++;
    while (open.length > keep) html += `</li></${open.pop()}>`; // deeper lists end
    if (open.length && open.length === want.length) html += '</li>'; // the next item at the same depth
    // a list inside the open item (a skipped depth gets an empty item)
    while (open.length < want.length) { const tag = want[open.length]; html += `<${tag}>`; open.push(tag); if (open.length < want.length) html += '<li>'; }
    html += `<li>${inline(body)}`;
  }
  while (open.length) html += `</li></${open.pop()}>`;
  return html;
}

// Inline text: pieces that must not be touched again (code, links, escapes) go into a stash first, the rest is
// escaped, the emphasis marks are applied, then the stash is put back.
function stasher() {
  const kept = [];
  return { put: (html) => `\u0000${kept.push(html) - 1}\u0000`, back: (s) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[+i]) };
}
const BARE_URL = /\bhttps?:\/\/[^\s<>"'\]\[|]+[^\s<>"'\]\[|.,;:!?)]/g;

function jiraInline(raw) {
  const st = stasher();
  let s = raw
    .replace(/\{\{(.+?)\}\}/g, (_, c) => st.put(`<code>${esc(c.replace(/\\([^\w\s])/g, '$1'))}</code>`))
    .replace(/\\\\/g, () => st.put('<br>'))
    .replace(/\\([^\w\s])/g, (_, c) => st.put(esc(c)))
    .replace(/\{color(:[^}]*)?\}/g, '')
    .replace(/\[([^\]\n]*?)\|([^\]\n]+)\]/g, (m, label, url) => { const a = link(url.trim(), esc(label)); return a ? st.put(a) : m; })
    .replace(/\[(https?:\/\/[^\]\s]+|mailto:[^\]\s]+)\]/g, (m, url) => st.put(link(url, esc(url))))
    .replace(/\[~([^\]\n]+)\]/g, (_, u) => st.put(`<b>@${esc(u)}</b>`))
    .replace(BARE_URL, (url) => st.put(link(url, esc(url))));
  s = esc(s);
  const mark = (ch, tag) => {
    const c = ch.replace(/[*+^?]/g, '\\$&');
    const re = new RegExp(`(^|[\\s(\\[>{,;:!"'\u0000])${c}(?=[^\\s${c}])(.+?[^\\s])${c}(?=$|[\\s)\\]<},.;:!?"'\u0000])`, 'g');
    s = s.replace(re, `$1<${tag}>$2</${tag}>`);
  };
  mark('*', 'b'); mark('_', 'i'); mark('+', 'u'); mark('^', 'sup'); mark('~', 'sub'); mark('-', 's'); mark('??', 'cite');
  return st.back(s);
}

const PANEL = /^\{(quote|panel|info|note|tip|warning)(?::([^}]*))?\}(.*)$/;
function jiraBlocks(src) {
  const lines = src.split('\n'), out = [];
  let para = [], items = [], table = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(jiraInline).join('<br>')}</p>`);
    if (items.length) out.push(lists(items, jiraInline));
    if (table.length) out.push(jiraTable(table));
    para = []; items = []; table = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], t = line.trim();
    let m;
    if (!t) { flush(); continue; }
    if ((m = t.match(/^\{(code|noformat)(?::[^}]*)?\}(.*)$/))) { // to the closing {code} / {noformat}, as it is
      flush();
      const end = new RegExp(`\\{${m[1]}\\}`), body = [];
      let rest = m[2];
      for (;;) {
        const at = rest.search(end);
        if (at >= 0) { body.push(rest.slice(0, at)); break; }
        body.push(rest);
        if (++i >= lines.length) break;
        rest = lines[i];
      }
      out.push(`<pre><code>${esc(body.join('\n').replace(/^\n|\n$/g, ''))}</code></pre>`);
      continue;
    }
    if ((m = t.match(PANEL))) { // {quote} or a panel, to its closing mark: its inside read as blocks
      flush();
      const end = `{${m[1]}}`, body = [];
      let rest = m[3];
      for (;;) {
        const at = rest.indexOf(end);
        if (at >= 0) { body.push(rest.slice(0, at)); break; }
        body.push(rest);
        if (++i >= lines.length) break;
        rest = lines[i];
      }
      const title = m[1] === 'quote' ? '' : (m[2] || '').split('|').map((p) => p.match(/^title=(.*)$/)?.[1]).find(Boolean) || (m[1] === 'panel' ? '' : m[1][0].toUpperCase() + m[1].slice(1));
      const inner = jiraBlocks(body.join('\n'));
      out.push(m[1] === 'quote' ? `<blockquote>${inner}</blockquote>` : `<div class="wiki-panel">${title ? `<b>${esc(title)}</b>` : ''}${inner}</div>`);
      continue;
    }
    if ((m = t.match(/^h([1-6])\.\s+(.*)$/))) { flush(); out.push(`<h${m[1]}>${jiraInline(m[2])}</h${m[1]}>`); continue; }
    if ((m = t.match(/^bq\.\s+(.*)$/))) { flush(); out.push(`<blockquote><p>${jiraInline(m[1])}</p></blockquote>`); continue; }
    if (/^-{4,}$/.test(t)) { flush(); out.push('<hr>'); continue; }
    if ((m = line.match(/^\s*([*#-]*[*#]|-)\s+(.*)$/)) && !(m[1] === '-' && /^-{2,}/.test(t))) {
      if (para.length || table.length) { const it = items; items = []; flush(); items = it; }
      items.push({ marks: m[1].replace(/-/g, '*'), body: m[2] });
      continue;
    }
    if (t.startsWith('|')) { if (para.length || items.length) flush(); table.push(t); continue; }
    if (items.length || table.length) flush();
    para.push(t);
  }
  flush();
  return out.join('\n');
}

// Splits a table row on | (or ||), leaving the | inside [text|url] and {{...}} alone.
function cells(row) {
  const out = []; let cur = '', depth = 0, head = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '[' || (c === '{' && row[i + 1] === '{')) depth++;
    if (c === ']' || (c === '}' && row[i + 1] === '}')) depth = Math.max(0, depth - 1);
    if (c === '|' && !depth) {
      if (i) out.push({ head, text: cur.trim() });
      head = row[i + 1] === '|'; if (head) i++;
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push({ head, text: cur.trim() });
  return out;
}
const jiraTable = (rows) => `<table>${rows.map((r) => `<tr>${cells(r).map((c) => `<${c.head ? 'th' : 'td'}>${jiraInline(c.text)}</${c.head ? 'th' : 'td'}>`).join('')}</tr>`).join('')}</table>`;

// ---------- MediaWiki ----------
const MEDIA_TAGS = 'b|i|u|s|del|ins|code|tt|kbd|sup|sub|small|big|strong|em|br';
function mediaInline(raw) {
  const st = stasher();
  let s = raw
    .replace(/<nowiki>([\s\S]*?)<\/nowiki>/gi, (_, c) => st.put(esc(c)))
    .replace(/<code>([\s\S]*?)<\/code>/gi, (_, c) => st.put(`<code>${esc(c)}</code>`))
    .replace(/__[A-Z]+__/g, '')
    .replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]([a-z]*)/g, (_, target, label, tail) => st.put(`<span class="wiki-link" title="${esc(target.trim())}">${esc((label || target).trim() + tail)}</span>`))
    .replace(/\[((?:https?:\/\/|mailto:|ftp:\/\/)[^\s\]]+)(?:\s+([^\]\n]*))?\]/g, (_, url, label) => st.put(link(url, esc(label || url))))
    .replace(BARE_URL, (url) => st.put(link(url, esc(url))));
  s = esc(s)
    .replace(/'''''(.+?)'''''/g, '<b><i>$1</i></b>')
    .replace(/'''(.+?)'''/g, '<b>$1</b>')
    .replace(/''(.+?)''/g, '<i>$1</i>')
    .replace(new RegExp(`&lt;(/?)(${MEDIA_TAGS})\\s*/?&gt;`, 'gi'), '<$1$2>');
  return st.back(s);
}

function mediaBlocks(src) {
  const lines = src.split('\n'), out = [];
  let para = [], items = [], pre = [];
  const flush = () => {
    if (para.length) out.push(`<p>${mediaInline(para.join(' '))}</p>`);
    if (items.length) out.push(lists(items, mediaInline));
    if (pre.length) out.push(`<pre>${pre.map((l) => mediaInline(l)).join('\n')}</pre>`);
    para = []; items = []; pre = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], t = line.trim();
    let m;
    if (!t) { flush(); continue; }
    if ((m = t.match(/^<(pre|syntaxhighlight|source)\b[^>]*>(.*)$/i))) { // to its closing tag, as it is
      flush();
      const end = new RegExp(`</${m[1]}>`, 'i'), body = [];
      let rest = m[2];
      for (;;) {
        const at = rest.search(end);
        if (at >= 0) { body.push(rest.slice(0, at)); break; }
        body.push(rest);
        if (++i >= lines.length) break;
        rest = lines[i];
      }
      out.push(`<pre><code>${esc(body.join('\n').replace(/^\n|\n$/g, ''))}</code></pre>`);
      continue;
    }
    if (t.startsWith('{|')) { // a table, to its |}
      flush();
      const rows = [];
      while (++i < lines.length && !lines[i].trim().startsWith('|}')) rows.push(lines[i].trim());
      out.push(mediaTable(rows));
      continue;
    }
    if ((m = t.match(/^(={1,6})\s*(.+?)\s*\1$/))) { flush(); out.push(`<h${m[1].length}>${mediaInline(m[2])}</h${m[1].length}>`); continue; }
    if (/^-{4,}$/.test(t)) { flush(); out.push('<hr>'); continue; }
    if ((m = line.match(/^([*#]+)\s*(.*)$/))) {
      if (para.length || pre.length) { const it = items; items = []; flush(); items = it; }
      items.push({ marks: m[1], body: m[2] });
      continue;
    }
    if ((m = line.match(/^([:;]+)\s*(.*)$/))) { // ; term and : indented line
      flush();
      const [term, def] = m[1].endsWith(';') ? m[2].split(/\s:\s/) : [null, m[2]];
      const depth = m[1].length;
      out.push('<dl>'.repeat(depth) + (term != null ? `<dt>${mediaInline(term)}</dt>` + (def != null ? `<dd>${mediaInline(def)}</dd>` : '') : `<dd>${mediaInline(def)}</dd>`) + '</dl>'.repeat(depth));
      continue;
    }
    if (line.startsWith(' ')) { if (para.length || items.length) flush(); pre.push(line.slice(1)); continue; }
    if (items.length || pre.length) flush();
    para.push(t);
  }
  flush();
  return out.join('\n');
}

// A {| table |}: |+ caption, |- new row, ! header cells (!! between), | cells (|| between); "style=… | text" keeps text.
function mediaTable(rows) {
  let caption = '', body = [], row = null;
  const cell = (text, head) => {
    const bar = text.replace(/\[\[[^\]]*\]\]|\[[^\]]*\]/g, (x) => x.replace(/\|/g, '\u0001')).indexOf('|');
    (row || (row = [], body.push(row), row)).push({ head, text: (bar >= 0 && !text.slice(0, bar).includes('[') ? text.slice(bar + 1) : text).trim() });
  };
  for (const r of rows) {
    if (r.startsWith('|+')) caption = r.slice(2).trim();
    else if (r.startsWith('|-')) row = null;
    else if (r.startsWith('!')) r.slice(1).split(/!!|\|\|/).forEach((c) => cell(c, true));
    else if (r.startsWith('|')) r.slice(1).split('||').forEach((c) => cell(c, false));
    else if (row?.length) row[row.length - 1].text += '\n' + r;
  }
  return `<table>${caption ? `<caption>${mediaInline(caption)}</caption>` : ''}${body.filter((r) => r.length).map((r) => `<tr>${r.map((c) => `<${c.head ? 'th' : 'td'}>${mediaInline(c.text)}</${c.head ? 'th' : 'td'}>`).join('')}</tr>`).join('')}</table>`;
}
