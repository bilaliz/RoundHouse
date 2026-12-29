'use strict';
// The files the installers are made from: what goes in, the icon files, and the parts that would only fail on a build machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const { included, fill, text } = require('../../scripts/build-installer');
const { newer } = require('../../lib/features/appupdate');

test('an installer holds what RoundHouse runs from, and nothing else', () => {
  for (const f of ['server.js', 'lib/installed.js', 'public/icon.icns', 'engines/llama-cpp.json', 'scripts/sign-in-link.js', 'scripts/mcp.js', 'lib/mcp-panel.html', 'docs/GUIDE.md', 'LICENSE']) assert.ok(included(f), f);
  for (const f of ['test/setup.js', '.github/workflows/release.yml', 'scripts/build-installer.js', 'installer/node.json', '.gitattributes', 'docs/FEATURES.md', 'community/build.mjs']) assert.ok(!included(f), f);
});

test('every script the launchers and the app run is in the installer', () => {
  const { execFileSync } = require('child_process'); const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(f => f && included(f) && /\.(js|ps1|sh|command|cmd)$/.test(f) && !/^(public|integrations)\//.test(f));
  const used = new Set(files.flatMap(f => text(f).split('\n').filter(l => !/^\s*(#|\/\/|\*)/.test(l)).flatMap(l => [...l.matchAll(/scripts(?:[\\/]|', ')([\w-]+\.js)/g)].map(m => m[1]))));
  assert.ok(used.has('port.js') && used.has('sign-in-link.js'), [...used].join(' ')); for (const s of used) assert.ok(included(`scripts/${s}`), s);
});

test('icon.ico and icon.icns hold every size', () => {
  const ico = fs.readFileSync(path.join(ROOT, 'public', 'icon.ico')); const n = ico.readUInt16LE(4);
  assert.deepEqual(Array.from({ length: n }, (_, i) => ico[6 + 16 * i] || 256), [16, 20, 24, 32, 48, 64, 256]);
  for (let i = 0; i < n; i++) assert.ok(ico.readUInt32LE(6 + 16 * i + 12) + ico.readUInt32LE(6 + 16 * i + 8) <= ico.length);
  const icns = fs.readFileSync(path.join(ROOT, 'public', 'icon.icns')); assert.equal(icns.toString('latin1', 0, 4), 'icns'); assert.equal(icns.readUInt32BE(4), icns.length);
  const types = []; for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) { types.push(icns.toString('latin1', at, at + 4)); assert.equal(icns.toString('latin1', at + 9, at + 12), 'PNG'); }
  assert.ok(['ic07', 'ic08', 'ic09', 'ic10', 'ic12'].every(x => types.includes(x)));
});

test('Node.js is pinned for every system, with file names of that version', () => {
  const N = JSON.parse(text('installer/node.json')); assert.ok(+N.version.split('.')[0] >= 24);
  for (const [target, { file, sha256 }] of Object.entries(N.files)) { assert.ok(file.startsWith(`node-v${N.version}-`), target); assert.match(sha256, /^[0-9a-f]{64}$/); }
  const wanted = [...fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8').matchAll(/target: ([\w-]+) \}/g)].map(m => m[1]); assert.deepEqual(wanted.sort(), Object.keys(N.files).sort());
});

test('the release workflow only drafts, pins its actions and lets one job write', () => {
  const y = text('.github/workflows/release.yml'); assert.match(y, /gh release create .*--draft/);
  for (const [, ref] of y.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/); assert.equal(y.match(/contents: write/g).length, 1);
});

test('the shell parts are valid, and the Linux file refuses what is not whole', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  const head = fill(text('installer/linux/run-header.sh'), { VERSION: '1', ARCH: 'x64', FILE: 'f', SKIP: '9', BYTES: '9', SUM: 'x' });
  const all = [head, ...['installer/uninstall.sh', 'installer/linux/prerm', 'installer/mac/launch.sh', 'installer/mac/app-scripts/preinstall', 'installer/mac/app-scripts/postinstall', 'installer/mac/icon-scripts/postinstall'].map(text)];
  for (const s of all) { const r = spawnSync('sh', ['-n'], { input: s, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(s, /@[A-Z]+@/); }
  assert.match(head, /exit 0\n$/, 'the shell never reads into the packed part');
});

test('a newer version is told from the same and an older one', () => {
  assert.ok(newer('v0.2.0', '0.1.0')); assert.ok(newer('0.1.10', '0.1.9')); assert.ok(newer('1.0', '0.9.9')); assert.ok(!newer('v0.1.0', '0.1.0')); assert.ok(!newer('0.1', '0.1.0')); assert.ok(!newer('0.0.9', '0.1.0'));
});
