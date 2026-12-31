// Install for me in the setup wizard (#1815): the line the app runs is the one the wizard shows to paste.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { INSTALL_LINES, installCommand } from '../platform.mjs';

const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const platform = page.slice(page.indexOf('// ---------- platform'), page.indexOf('// end of platform'));
const { osWords } = new Function(platform + '\nreturn { osWords };')();

test('the wizard shows the same install lines the app runs', () => {
  assert.deepEqual(osWords(false).install, INSTALL_LINES.win32);
  assert.deepEqual(osWords(true).install, INSTALL_LINES.darwin);
});

test('Install for me runs each line with nothing to answer, and not where it needs a password', () => {
  const claude = installCommand({ platform: 'win32', tool: 'claude' });
  assert.equal(claude.cmd, 'powershell.exe');
  assert.equal(claude.args.at(-1), INSTALL_LINES.win32.claude);
  const aws = installCommand({ platform: 'win32', tool: 'aws' }).args.at(-1);
  assert.match(aws, /^winget install -e --id Amazon\.AWSCLI .*--accept-package-agreements/);
  assert.match(aws, /--disable-interactivity/);
  assert.deepEqual(installCommand({ platform: 'darwin', tool: 'grok' }), { cmd: '/bin/bash', args: ['-lc', INSTALL_LINES.darwin.grok] });
  assert.equal(installCommand({ platform: 'darwin', tool: 'aws' }), null); // sudo
  assert.equal(installCommand({ platform: 'win32', tool: 'rm -rf' }), null); // only the programs the wizard needs
});
