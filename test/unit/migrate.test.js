'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const migrate = require('../../lib/migrate');

function scene() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-migrate-'));
  const old = path.join(dir, 'app', 'data'), neu = path.join(dir, 'local', 'Switchboard');
  fs.mkdirSync(path.join(old, 'chat'), { recursive: true });
  fs.writeFileSync(path.join(old, 'config.json'), '{"roots":["D:/models"]}');
  fs.writeFileSync(path.join(old, 'launch.key'), 'a'.repeat(64));
  fs.writeFileSync(path.join(old, 'accounts.json'), '{}');
  fs.writeFileSync(path.join(old, 'chat', 'one.json'), '[]');
  const platform = { WIN: process.platform === 'win32', DATA: neu, LEGACY_DATA: old, PORTABLE: false };
  return { dir, old, neu, platform, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const withoutDataEnv = fn => { const keep = process.env.SWITCHBOARD_DATA; delete process.env.SWITCHBOARD_DATA; try { return fn(); } finally { process.env.SWITCHBOARD_DATA = keep; } };

test('an old data folder is copied once, without its launch key, and left in place', t => {
  const s = scene(); t.after(s.done);
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, true);
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{"roots":["D:/models"]}');
  assert.ok(fs.existsSync(path.join(s.neu, 'chat', 'one.json')));
  assert.ok(fs.existsSync(path.join(s.neu, 'accounts.json')));
  assert.ok(!fs.existsSync(path.join(s.neu, 'launch.key')), 'the old key must not be carried over');
  assert.ok(fs.existsSync(path.join(s.old, 'config.json')), 'the old copy is kept');
  assert.match(fs.readFileSync(path.join(s.old, 'MOVED.txt'), 'utf8'), /Switchboard's data now lives in/);
  assert.strictEqual(withoutDataEnv(() => migrate.run(s.platform)).moved, false, 'a second start copies nothing');
});

test('files the launcher already wrote to the new folder are kept', t => {
  const s = scene(); t.after(s.done);
  fs.mkdirSync(s.neu, { recursive: true }); fs.writeFileSync(path.join(s.neu, 'switchboard.log'), 'started');
  withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'switchboard.log'), 'utf8'), 'started');
  assert.ok(fs.existsSync(path.join(s.neu, 'config.json')));
});

test('the copy works while the launcher holds its log file open', { skip: process.platform !== 'win32' && 'Windows only' }, async t => {
  const s = scene();
  fs.mkdirSync(s.neu, { recursive: true });
  const log = path.join(s.neu, 'switchboard.log'); fs.writeFileSync(log, '');
  // the way Start-Process -RedirectStandardOutput holds it: open, with no sharing for delete
  const { spawn } = require('child_process');
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command',
    `$f = [IO.File]::Open('${log}', 'Open', 'ReadWrite', 'ReadWrite'); 'held'; Start-Sleep 20; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'] });
  // the holder must have exited before the folder can be removed
  t.after(async () => { const gone = new Promise(res => holder.once('exit', res)); holder.kill(); await gone; s.done(); });
  await new Promise(res => holder.stdout.once('data', res));
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, true, r.error);
  assert.ok(fs.existsSync(path.join(s.neu, 'accounts.json')));
  assert.ok(fs.existsSync(path.join(s.neu, 'config.json')));
});

test('a copy that was cut short is finished on the next start', t => {
  const s = scene(); t.after(s.done);
  fs.mkdirSync(path.join(s.neu, 'chat'), { recursive: true });
  fs.writeFileSync(path.join(s.neu, 'chat', 'one.json'), '[]');   // copied before the cut; config.json never was
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, true, r.error);
  assert.ok(fs.existsSync(path.join(s.neu, 'accounts.json')));
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{"roots":["D:/models"]}');
});

test('a chosen data folder never takes over the old one', t => {
  const s = scene(); t.after(s.done);
  const r = migrate.run(s.platform);   // SWITCHBOARD_DATA is set by the test setup
  assert.strictEqual(r.moved, false);
  assert.ok(!fs.existsSync(path.join(s.neu, 'config.json')));
});

test('a portable copy keeps its data beside the app', t => {
  const s = scene(); t.after(s.done);
  const r = withoutDataEnv(() => migrate.run({ ...s.platform, PORTABLE: true }));
  assert.strictEqual(r.moved, false);
});

test('the data folder is readable by its owner only', { skip: process.platform !== 'win32' && 'Windows only' }, t => {
  const s = scene(); t.after(s.done);
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.ownerOnly, true, 'the folder must be limited to its owner, and its existing files must still open');
  const acl = execFileSync('icacls', [s.neu], { encoding: 'utf8' });
  assert.doesNotMatch(acl, /Everyone|Authenticated Users|BUILTIN\\Users/i, acl);
  assert.doesNotMatch(acl, /\(I\)/, 'nothing inherited from the parent folder');
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'chat', 'one.json'), 'utf8'), '[]', 'a copied file in a subfolder still opens');
});
