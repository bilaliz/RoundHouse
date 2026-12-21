'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const migrate = require('../../lib/migrate');

function scene() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-migrate-'));
  const old = path.join(dir, 'app', 'data'), neu = path.join(dir, 'local', 'RoundHouse');
  fs.mkdirSync(path.join(old, 'chat'), { recursive: true });
  fs.writeFileSync(path.join(old, 'config.json'), '{"roots":["D:/models"]}');
  fs.writeFileSync(path.join(old, 'launch.key'), 'a'.repeat(64));
  fs.writeFileSync(path.join(old, 'accounts.json'), '{}');
  fs.writeFileSync(path.join(old, 'chat', 'one.json'), '[]');
  const platform = { WIN: process.platform === 'win32', DATA: neu, LEGACY_DATA: old, PORTABLE: false };
  return { dir, old, neu, platform, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const withoutDataEnv = fn => { const keep = process.env.ROUNDHOUSE_DATA; delete process.env.ROUNDHOUSE_DATA; try { return fn(); } finally { process.env.ROUNDHOUSE_DATA = keep; } };

test('an old data folder is copied once, without its launch key, and left in place', t => {
  const s = scene(); t.after(s.done);
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, true);
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{"roots":["D:/models"]}');
  assert.ok(fs.existsSync(path.join(s.neu, 'chat', 'one.json')));
  assert.ok(fs.existsSync(path.join(s.neu, 'accounts.json')));
  assert.ok(!fs.existsSync(path.join(s.neu, 'launch.key')), 'the old key must not be carried over');
  assert.ok(fs.existsSync(path.join(s.old, 'config.json')), 'the old copy is kept');
  assert.match(fs.readFileSync(path.join(s.old, 'MOVED.txt'), 'utf8'), /RoundHouse's data now lives in/);
  assert.strictEqual(withoutDataEnv(() => migrate.run(s.platform)).moved, false, 'a second start copies nothing');
});

test('files the launcher already wrote to the new folder are kept', t => {
  const s = scene(); t.after(s.done);
  fs.mkdirSync(s.neu, { recursive: true }); fs.writeFileSync(path.join(s.neu, 'roundhouse.log'), 'started');
  withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'roundhouse.log'), 'utf8'), 'started');
  assert.ok(fs.existsSync(path.join(s.neu, 'config.json')));
});

test('the copy works while the launcher holds its log file open', { skip: process.platform !== 'win32' && 'Windows only' }, async t => {
  const s = scene();
  fs.mkdirSync(s.neu, { recursive: true });
  const log = path.join(s.neu, 'roundhouse.log'); fs.writeFileSync(log, '');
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
  const r = migrate.run(s.platform);   // ROUNDHOUSE_DATA is set by the test setup
  assert.strictEqual(r.moved, false);
  assert.ok(!fs.existsSync(path.join(s.neu, 'config.json')));
});

test('a portable copy keeps its data beside the app', t => {
  const s = scene(); t.after(s.done);
  const r = withoutDataEnv(() => migrate.run({ ...s.platform, PORTABLE: true }));
  assert.strictEqual(r.moved, false);
});

// The default folder under the product's old name (Switchboard), beside the new one. Fake folders only.
function oldNamed(win) {
  const s = scene(); fs.rmSync(s.old, { recursive: true });
  const old = path.join(path.dirname(s.neu), win ? 'Switchboard' : 'switchboard');
  fs.mkdirSync(path.join(old, 'chat'), { recursive: true });
  for (const [f, v] of [['config.json', '{"roots":["E:/models"]}'], ['launch.key', 'b'.repeat(64)], ['accounts.json', '{"hf":1}'], ['chat/two.json', '[]'], ['switchboard.log', 'old log'], ['.owner-only', 'mark']]) fs.writeFileSync(path.join(old, f), v);
  const files = dir => fs.readdirSync(dir, { recursive: true }).sort().map(f => [f, fs.statSync(path.join(dir, f)).isFile() ? fs.readFileSync(path.join(dir, f), 'utf8') : '']);
  return { ...s, old, platform: { ...s.platform, WIN: win, LEGACY_DATA: win ? path.join(s.dir, 'app', 'data') : null }, files };
}

for (const win of [true, false]) test(`the default folder under the old name is copied once and left as it was (${win ? 'Windows' : 'Linux'})`, t => {
  const s = oldNamed(win); t.after(s.done);
  const before = s.files(s.old);
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, true, r.error); assert.strictEqual(r.from, s.old);
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{"roots":["E:/models"]}');
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'accounts.json'), 'utf8'), '{"hf":1}');
  assert.ok(fs.existsSync(path.join(s.neu, 'chat', 'two.json')));
  for (const f of ['launch.key', 'switchboard.log']) assert.ok(!fs.existsSync(path.join(s.neu, f)), `${f} must not be carried over`);
  if (!win) assert.ok(!fs.existsSync(path.join(s.neu, '.owner-only')), 'the new folder is limited to its owner itself');
  assert.deepStrictEqual(s.files(s.old), before, 'the old folder is not changed, and gets no note');
  assert.strictEqual(withoutDataEnv(() => migrate.run(s.platform)).moved, false, 'a second start copies nothing');
});

test('a chosen data folder never reads the old-named one', t => {
  const s = oldNamed(process.platform === 'win32'); t.after(s.done);
  const r = migrate.run(s.platform);   // ROUNDHOUSE_DATA is set by the test setup
  assert.strictEqual(r.moved, false);
  assert.ok(!fs.existsSync(path.join(s.neu, 'config.json')));
});

test('a new folder that already has settings takes nothing from the old-named one', t => {
  const s = oldNamed(process.platform === 'win32'); t.after(s.done);
  fs.mkdirSync(s.neu, { recursive: true }); fs.writeFileSync(path.join(s.neu, 'config.json'), '{}');
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.moved, false);
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{}');
  assert.ok(!fs.existsSync(path.join(s.neu, 'accounts.json')));
});

test('the old-named folder wins over an older data folder beside the app', t => {
  const s = oldNamed(true); t.after(s.done);
  fs.mkdirSync(s.platform.LEGACY_DATA, { recursive: true }); fs.writeFileSync(path.join(s.platform.LEGACY_DATA, 'config.json'), '{"roots":["D:/models"]}');
  const r = withoutDataEnv(() => migrate.run(s.platform));
  assert.strictEqual(r.from, s.old);
  assert.strictEqual(fs.readFileSync(path.join(s.neu, 'config.json'), 'utf8'), '{"roots":["E:/models"]}');
  assert.ok(!fs.existsSync(path.join(s.platform.LEGACY_DATA, 'MOVED.txt')));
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
