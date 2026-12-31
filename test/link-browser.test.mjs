// Tests for link-browser.mjs and the link parts of platform.mjs: each desk opens its links in its own browser and
// profile (#1862). Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromiumProfiles, firefoxProfiles, findLinkBrowsers, cleanLinkBrowser, suggestLinkBrowser, resolveLinkBrowser, browserChoiceWorthAsking, isWebAddress } from '../link-browser.mjs';
import { linkBrowserPlaces, linkOpenCommand } from '../platform.mjs';

const LOCAL_STATE = { profile: { profiles_order: ['Profile 2', 'Default'], info_cache: {
  Default: { name: 'Pat', user_name: 'pat@example.com', profile_highlight_color: -14737376 },
  'Profile 2': { name: 'Acme', user_name: 'Pat@Acme.example', default_avatar_fill_color: -1 },
  'Profile 7': { name: 'Testing' },
} } };

test('reads a Chromium browser\'s profiles: folder, shown name, account and color, in the browser\'s own order', () => {
  assert.deepEqual(chromiumProfiles(LOCAL_STATE), [
    { dir: 'Profile 2', name: 'Acme', email: 'Pat@Acme.example', color: '#ffffff' },
    { dir: 'Default', name: 'Pat', email: 'pat@example.com', color: '#1f2020' },
    { dir: 'Profile 7', name: 'Testing', email: '', color: '' },
  ]);
  assert.deepEqual(chromiumProfiles({}), []);
  assert.deepEqual(chromiumProfiles(null), []);
});

test('without the browser\'s own order, Default comes first, then the rest by number', () => {
  const s = { profile: { info_cache: { 'Profile 10': { name: 'b' }, 'Profile 2': { name: 'a' }, Default: { name: 'd' } } } };
  assert.deepEqual(chromiumProfiles(s).map((p) => p.dir), ['Default', 'Profile 2', 'Profile 10']);
});

test('reads Firefox\'s profiles from profiles.ini, started by name', () => {
  const ini = '[General]\r\nStartWithLastProfile=1\r\n\r\n[Profile1]\r\nName=work\r\nPath=abc.work\r\n\r\n[Profile0]\r\nName=default-release\r\nIsRelative=1\r\n\r\n[Install308046B0AF4A39CB]\r\nDefault=abc\r\n';
  assert.deepEqual(firefoxProfiles(ini), [{ dir: 'work', name: 'work', email: '', color: '' }, { dir: 'default-release', name: 'default-release', email: '', color: '' }]);
  assert.deepEqual(firefoxProfiles(''), []);
});

test('finds only the browsers installed, in Program Files or the per-user folder, each with its profiles', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\pat\\AppData\\Local', APPDATA: 'C:\\Users\\pat\\AppData\\Roaming', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' };
  const have = new Set(['C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'C:\\Users\\pat\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe']);
  const files = { 'C:\\Users\\pat\\AppData\\Local\\Google\\Chrome\\User Data\\Local State': JSON.stringify(LOCAL_STATE) };
  const read = (f) => { if (f in files) return files[f]; throw new Error('missing'); };
  const found = findLinkBrowsers({ platform: 'win32', env, home: 'C:\\Users\\pat', exists: (f) => have.has(f), read });
  assert.deepEqual(found.map((b) => [b.id, b.exe, b.profiles.length]), [
    ['chrome', 'C:\\Users\\pat\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', 3],
    ['brave', 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', 0], // its Local State could not be read
  ]);
});

test('macOS looks in /Applications and Application Support; other systems offer none', () => {
  const mac = linkBrowserPlaces('darwin', {}, '/Users/pat');
  assert.deepEqual(mac.find((b) => b.id === 'brave'), { id: 'brave', name: 'Brave', kind: 'chromium', exes: ['/Applications/Brave Browser.app'], data: '/Users/pat/Library/Application Support/BraveSoftware/Brave-Browser' });
  assert.equal(mac.find((b) => b.id === 'firefox').data, '/Users/pat/Library/Application Support/Firefox/profiles.ini');
  assert.deepEqual(linkBrowserPlaces('linux', {}, '/home/pat'), []);
  const files = { '/Users/pat/Library/Application Support/BraveSoftware/Brave-Browser/Local State': JSON.stringify(LOCAL_STATE) };
  const found = findLinkBrowsers({ platform: 'darwin', env: {}, home: '/Users/pat', exists: (f) => f === '/Applications/Brave Browser.app', read: (f) => files[f] });
  assert.deepEqual(found.map((b) => [b.id, b.profiles.length]), [['brave', 3]]);
});

test('the launch: the profile folder for Chromium, the profile name for Firefox, the address last; open -na on macOS', () => {
  const url = 'https://github.com/acme/site/pull/412?a=1&b=2';
  assert.deepEqual(linkOpenCommand(url, { exe: 'C:\\b\\brave.exe', kind: 'chromium', profile: 'Profile 2' }, 'win32'),
    { cmd: 'C:\\b\\brave.exe', args: ['--profile-directory=Profile 2', url], opts: {} });
  assert.deepEqual(linkOpenCommand(url, { exe: 'C:\\f\\firefox.exe', kind: 'firefox', profile: 'work' }, 'win32'),
    { cmd: 'C:\\f\\firefox.exe', args: ['-P', 'work', '-new-tab', url], opts: {} });
  assert.deepEqual(linkOpenCommand(url, { exe: '/Applications/Google Chrome.app', kind: 'chromium', profile: 'Default' }, 'darwin'),
    { cmd: 'open', args: ['-na', '/Applications/Google Chrome.app', '--args', '--profile-directory=Default', url], opts: {} });
});

test('a saved choice is a browser and a profile, or nothing (the default browser)', () => {
  assert.deepEqual(cleanLinkBrowser({ browser: 'brave', profile: ' Profile 2 ', extra: 1 }), { browser: 'brave', profile: 'Profile 2' });
  for (const bad of [null, undefined, '', 'brave', { browser: 'brave' }, { profile: 'Default' }, { browser: '../x', profile: 'Default' }]) assert.equal(cleanLinkBrowser(bad), null);
});

const BROWSERS = [
  { id: 'chrome', name: 'Chrome', kind: 'chromium', exe: 'chrome.exe', profiles: chromiumProfiles(LOCAL_STATE) },
  { id: 'firefox', name: 'Firefox', kind: 'firefox', exe: 'firefox.exe', profiles: [{ dir: 'work', name: 'work', email: '', color: '' }] },
];

test('suggests the profile signed in to the desk\'s email, whatever its letter case', () => {
  assert.deepEqual(suggestLinkBrowser('pat@acme.example', BROWSERS), { browser: 'chrome', profile: 'Profile 2' });
  assert.equal(suggestLinkBrowser('nobody@example.com', BROWSERS), null);
  assert.equal(suggestLinkBrowser('', BROWSERS), null); // a profile with no account never matches a desk with no email
});

test('a choice checked against what is here: found, its profile gone, or its browser gone', () => {
  assert.deepEqual(resolveLinkBrowser({ browser: 'chrome', profile: 'Default' }, BROWSERS), { exe: 'chrome.exe', kind: 'chromium', profile: 'Default', browserName: 'Chrome', profileName: 'Pat' });
  assert.deepEqual(resolveLinkBrowser({ browser: 'chrome', profile: 'Profile 9' }, BROWSERS), { exe: 'chrome.exe', kind: 'chromium', profile: 'Profile 9', browserName: 'Chrome', profileName: '', missing: 'profile' });
  assert.deepEqual(resolveLinkBrowser({ browser: 'brave', profile: 'Default' }, BROWSERS), { missing: 'browser' });
  assert.equal(resolveLinkBrowser(null, BROWSERS), null);
});

test('the wizard asks only when a link could go to more than one place', () => {
  assert.equal(browserChoiceWorthAsking([]), false);
  assert.equal(browserChoiceWorthAsking([{ profiles: [{}] }]), false);
  assert.equal(browserChoiceWorthAsking([{ profiles: [] }]), false);
  assert.equal(browserChoiceWorthAsking([{ profiles: [{}, {}] }]), true);
  assert.equal(browserChoiceWorthAsking([{ profiles: [{}] }, { profiles: [] }]), true);
});

test('only web addresses are opened, so nothing can be read as a browser switch', () => {
  assert.ok(isWebAddress('https://claude.ai/login?x=1&y=2'));
  assert.ok(isWebAddress('http://localhost:4400/link-test?desk=Acme'));
  for (const bad of ['--user-data-dir=C:\\x', 'file:///C:/x', 'javascript:alert(1)', 'https://a b', '', null]) assert.equal(isWebAddress(bad), false);
});

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');

test('the page sends a desk\'s web links, its sign-in pages and its menu opens to the desk\'s browser', () => {
  assert.match(page, /document\.addEventListener\('click', dlbLinkClick, true\);/);
  assert.match(page, /document\.addEventListener\('auxclick', dlbLinkClick, true\);/);
  assert.match(page, /const own = engine !== 'grok' && !!deskLinkChoice\(clientId\);/); // the left column's sign-in
  assert.match(page, /if \(tab\) tab\.location = url; else if \(own\) openLink\(url, clientId\);/);
  assert.match(page, /const own = !!\(w\.linkBrowser && w\.id\);/); // the wizard's Claude sign-in
  assert.match(page, /act === 'tab' \? openLink\(url\) \|\| window\.open\(url, '_blank', 'noopener'\)/);
  // a desk on another computer opens links here as before
  assert.match(page, /return c && !c\.remote \? c\.linkBrowser \|\| null : null;/);
});

test('the server keeps the choice with the desk and opens Sheets and its sign-in the desk\'s way', () => {
  assert.match(server, /const linkBrowser = cleanLinkBrowser\(c\.linkBrowser !== undefined \? c\.linkBrowser : before\.linkBrowser\);/);
  assert.equal((server.match(/\.\.\.\(linkBrowser \? \{ linkBrowser \} : \{\}\)/g) || []).length, 2); // a Vanilla desk too
  assert.equal((server.match(/openLinkFor\(client, url\);/g) || []).length, 2);
  assert.match(server, /if \(!isWebAddress\(link\)\) return json\(res, 400/);
});

test('the wizard asks for the browser just before Sign in, and the What\'s new card offers it once', () => {
  assert.match(page, /const WIZ_STEPS = \['Name', 'AI brand', 'Sessions', 'Plans', 'Folders', 'Browser', 'Sign in', 'Talk & voice', 'Display', 'Done'\];/);
  assert.match(page, /w\.busy = false; return enterBrowser\(\);/);
  assert.match(page, /if \(w\.step === BROWSER && w\.noBrowser\) w\.step--;/); // Back from Sign in passes a step not shown
  assert.match(page, /browser: \{ items: \(\) => \{ const n = sgHere\(\) && !store\.get\('dlbOffer', false\) && dlb\?\.ask/);
});
