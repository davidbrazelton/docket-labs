// The brand table and a desk's root (#1785): every home a desk list shaped like today's resolves to exactly what its
// fields say, as before; a desk with only a root gets <root>\<brand> and <root>\gh; a mixed one keeps the homes it
// names. Tried with Windows' and the Mac's paths on any computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BRAND_HOMES, homeOf, homeField, brandDefaultHome, ghHomesOf, ghHomeOf, withHomes, compactHomes, homesOfDesk, deskRootFor } from '../brands.mjs';

const PLATFORMS = [
  ['Windows', path.win32, 'C:\\Users\\pat', 'C:\\Work'],
  ['Mac', path.posix, '/Users/pat', '/Users/pat/Work'],
];

test('the table: each brand its variable, old field and own default home', () => {
  assert.deepEqual(BRAND_HOMES.map((b) => [b.engine, b.env, b.field]), [
    ['claude', 'CLAUDE_CONFIG_DIR', 'home'], ['grok', 'GROK_HOME', 'grokHome'], ['codex', 'CODEX_HOME', 'codexHome']]);
  assert.equal(homeField('grok'), 'grokHome');
  assert.equal(homeField('nope'), undefined);
  for (const [, p, user] of PLATFORMS) {
    assert.equal(brandDefaultHome('claude', user, p), p.join(user, '.claude'));
    assert.equal(brandDefaultHome('grok', user, p), p.join(user, '.grok'));
    assert.equal(brandDefaultHome('codex', user, p), p.join(user, '.codex'));
  }
});

for (const [os, p, user, work] of PLATFORMS) {
  // Desks as this kind of computer has them today: named homes of three naming styles, some brands missing, the
  // standard ~/.claude, a remote desk with none.
  const today = [
    { id: 'acme', name: 'Acme', home: p.join(work, 'Claude', 'Acme', 'claude-home'), grokHome: p.join(work, 'grok_home', 'Acme'), codexHome: p.join(work, 'codex_home', 'Acme'), folder: p.join(work, 'acme') },
    { id: 'bolt', name: 'Bolt', home: p.join(work, 'Claude', 'Bolt', 'claude-home'), codexHome: p.join(work, 'codex_home', 'Bolt'), brandsOff: ['codex'] },
    { id: 'plain', name: 'Plain', home: p.join(user, '.claude') },
    { id: 'inwork', name: 'In work', home: p.join(work, 'inwork', 'claude_home'), grokHome: p.join(work, 'inwork', 'grok_home'), codexHome: p.join(work, 'inwork', 'codex_home') },
    { id: 'vanilla', name: 'Vanilla', vanilla: true, home: p.join(work, 'Vanilla-desk', 'claude-home'), grokHome: p.join(work, 'Vanilla-desk', 'grok-home'), codexHome: p.join(work, 'Vanilla-desk', 'codex-home') },
    { id: 'far', name: 'Far', remote: { name: 'Other computer' } },
  ];

  test(`${os}: a desk list shaped like today's resolves every path exactly as before`, () => {
    for (const d of today) {
      // Each brand's home is its field, or none.
      for (const b of BRAND_HOMES) assert.equal(homeOf(d, b.engine, p), d[b.field] || '', `${d.id} ${b.engine}`);
      // gh: <Claude home>\gh-config, the one place it was looked for.
      assert.deepEqual(ghHomesOf(d, p), d.home ? [p.join(d.home, 'gh-config')] : [], d.id);
      assert.equal(ghHomeOf(d, () => true, p), d.home ? p.join(d.home, 'gh-config') : '');
      assert.equal(ghHomeOf(d, () => false, p), '', 'used only when it is there, as before');
      // Loading and saving leave the entry as it is.
      assert.equal(withHomes(d, p), d, `${d.id}: loaded as it is`);
      assert.equal(compactHomes(d, p), d, `${d.id}: saved as it is`);
      assert.deepEqual(homesOfDesk(d, p), [d.home, d.grokHome, d.codexHome].filter(Boolean));
    }
  });

  test(`${os}: a desk with only a root has every brand's home in it, and gh beside them`, () => {
    const root = deskRootFor(p.join(user, 'Docket desks'), 'nova', p);
    assert.equal(root, p.join(user, 'Docket desks', 'nova'));
    const d = { id: 'nova', name: 'Nova', root, folder: p.join(work, 'nova') };
    assert.equal(homeOf(d, 'claude', p), p.join(root, 'claude'));
    assert.equal(homeOf(d, 'grok', p), p.join(root, 'grok'));
    assert.equal(homeOf(d, 'codex', p), p.join(root, 'codex'));
    assert.deepEqual(ghHomesOf(d, p), [p.join(root, 'gh'), p.join(root, 'claude', 'gh-config')]);
    assert.equal(ghHomeOf(d, (f) => f === p.join(root, 'gh'), p), p.join(root, 'gh'));
    // Held in memory with the homes filled in; saved with them left out again.
    const full = withHomes(d, p);
    assert.deepEqual(full, { ...d, home: p.join(root, 'claude'), grokHome: p.join(root, 'grok'), codexHome: p.join(root, 'codex') });
    assert.deepEqual(compactHomes(full, p), d);
    assert.deepEqual(withHomes(compactHomes(full, p), p), full, 'a round trip changes nothing');
  });

  test(`${os}: a mixed desk keeps the homes it names and takes the rest from its root`, () => {
    const root = p.join(user, 'Docket desks', 'mix');
    const own = p.join(user, '.codex'); // a setup reused in the wizard
    const d = { id: 'mix', name: 'Mix', root, codexHome: own, home: p.join(work, 'Claude', 'Mix', 'claude-home') };
    assert.equal(homeOf(d, 'claude', p), d.home, 'a named home wins over the root');
    assert.equal(homeOf(d, 'codex', p), own);
    assert.equal(homeOf(d, 'grok', p), p.join(root, 'grok'));
    // gh: <root>\gh once it is there, else the gh-config the Claude home already has.
    assert.deepEqual(ghHomesOf(d, p), [p.join(root, 'gh'), p.join(d.home, 'gh-config')]);
    assert.equal(ghHomeOf(d, (f) => f === p.join(d.home, 'gh-config'), p), p.join(d.home, 'gh-config'));
    const full = withHomes(d, p);
    assert.equal(full.grokHome, p.join(root, 'grok'));
    assert.deepEqual(compactHomes(full, p), d, 'only the home the root gives is left out of the file');
    // A home typed as exactly <root>\<brand> is the same folder, so the file leaves it out too.
    assert.deepEqual(compactHomes({ ...d, grokHome: p.join(root, 'grok') }, p), d);
  });
}

test('a remote desk is never given homes from a root', () => {
  const d = { id: 'far', remote: { name: 'x' }, root: 'C:\\x' };
  assert.equal(withHomes(d, path.win32), d);
});
