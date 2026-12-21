'use strict';
// The secret scan must catch one person's drive paths in a plug-in, pass the documented defaults, and still run in a
// copy of the app that is not a git repository (a ZIP download or a git archive export).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const SCAN = path.join(__dirname, '..', '..', 'scripts', 'secret-scan.js');

// a folder laid out like the app, with the scanner in it and one plug-in holding the given line
function copy(line) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-scan-'));
  fs.mkdirSync(path.join(dir, 'scripts')); fs.mkdirSync(path.join(dir, 'engines'));
  fs.copyFileSync(SCAN, path.join(dir, 'scripts', 'secret-scan.js'));
  fs.writeFileSync(path.join(dir, 'engines', 'x.json'), `{\n  "exe": ${JSON.stringify(line)}\n}\n`);
  return dir;
}
// GIT_CEILING_DIRECTORIES keeps git from finding a repository above the temp folder
const run = (dir, args = []) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'secret-scan.js'), ...args],
  { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) } });

test('a personal drive path in a plug-in is caught, in both slash forms', () => {
  for (const p of ['E:' + '/AI-Cluster/runtime/x/y.exe', 'D:' + '\\tools\\llama\\llama-server.exe', 'C:' + '/Users/someone/x.exe']) {
    const r = run(copy(p));
    assert.strictEqual(r.status, 1, `${p} was not caught:\n${r.stdout}`);
    assert.match(r.stdout, /engines\/x\.json:2 {2}Windows (drive|user) path/);
  }
});

test('system folders and documented defaults pass', () => {
  for (const p of ['C:/ovms/ovms.exe', 'C:\\Windows\\System32\\wsl.exe', 'C:\\Program Files\\x\\y.exe', '%LOCALAPPDATA%\\x', '~/x', 'E:\\models\\x.gguf']) {
    const r = run(copy(p));
    assert.strictEqual(r.status, 0, `${p} was flagged:\n${r.stdout}`);
  }
});

test('outside a git repository it scans the folder itself, without a stack trace', () => {
  const dir = copy('C:/ovms/ovms.exe');
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'settings.json'), JSON.stringify({ root: 'E:' + '/private/models' }));
  const r = run(dir);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /secret scan: clean/);
  assert.strictEqual(r.stderr, '');
});

test('--dir scans the given folder', () => {
  const dir = copy('E:' + '/AI-Cluster/runtime/x/y.exe');
  const r = run(dir, ['--dir', path.join(dir, 'engines')]);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /^x\.json:2 {2}Windows drive path/m);
});
