'use strict';
// The launchers' sign-in check, run for real in Windows PowerShell 5.1: the version a shortcut uses. A script that
// only parses once let a .NET call missing from 5.1 through, and every window opened signed out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { startHub, freePort, waitFor } = require('../harness');
const ROOT = path.join(__dirname, '..', '..');

const ps = (script, dir) => {
  const f = path.join(dir, 'probe.ps1'); fs.writeFileSync(f, script);
  return execFileSync(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', windowsHide: true }).trim();
};

test('the launcher proves the server and gets a sign-in code in PowerShell 5.1', { skip: process.platform !== 'win32' && 'Windows only', timeout: 90000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-launch-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const launch = fs.readFileSync(path.join(ROOT, 'launch.ps1'), 'utf8');
  const proof = launch.match(/^function Test-Proof[\s\S]*?^}/m)[0];
  const out = ps(`$url = '${hub.base}/'\n${proof}\n` +
    `"right=$(Test-Proof '${hub.key}')"\n"wrong=$(Test-Proof ('0' * 64))"\n` +
    `"code=$((Invoke-RestMethod "$($url)api/auth/code" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'X-RoundHouse-Key' = '${hub.key}' } -UseBasicParsing).code)"`, dir);
  assert.match(out, /right=True/, out);
  assert.match(out, /wrong=False/, out);
  assert.match(out, /code=[A-Za-z0-9_-]{16,}/, out);
});

// The Mac's launcher is plain bash, curl and sed, so it is run for real on Linux too, with a stand-in for "open".
test("the Mac's launcher: starts the server on its own, opens it signed in, and starts nothing twice", { skip: process.platform === 'win32' && 'macOS and Linux only', timeout: 90000 }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rh command '))); const bin = path.join(dir, 'bin'), data = path.join(dir, 'data'), opened = path.join(dir, 'opened.txt'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n`, { mode: 0o755 });
  fs.symlinkSync(path.join(ROOT, 'RoundHouse.command'), path.join(dir, 'link.command'));
  const port = await freePort(); const base = `http://127.0.0.1:${port}`; const engines = path.join(dir, 'engines'); fs.mkdirSync(engines);
  fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ roots: [], engines: {}, updates: { auto: false }, autostart: { startupDir: path.join(dir, 'startup'), models: [] }, community: { on: false, asked: true } }));
  const env = { ...process.env, PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`, ROUNDHOUSE_PORT: String(port), ROUNDHOUSE_DATA: data, ROUNDHOUSE_ENGINES: engines, ROUNDHOUSE_NO_DIALOG: '1' };
  const run = (...a) => execFileSync('/bin/bash', [path.join(dir, 'link.command'), ...a], { encoding: 'utf8', env, timeout: 60000 });
  const key = () => fs.readFileSync(path.join(data, 'launch.key'), 'utf8').trim(); const post = p => fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'X-RoundHouse-Key': key(), 'Content-Type': 'application/json' }, body: '{}' });
  const down = () => fetch(`${base}/api/ping`).then(() => false, () => true);
  t.after(async () => { try { await post('quit'); } catch { /* down already */ } await waitFor(down, 15000, 'the server to end'); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.match(run('--no-window'), /RoundHouse is running at/); assert.ok(!fs.existsSync(opened), 'no window was asked for'); assert.strictEqual(await down(), false, 'it goes on after the launcher has ended');
  assert.match(run(), /open in your browser/);
  const url = fs.readFileSync(opened, 'utf8').trim(); assert.match(url, new RegExp(`^${base}/#code=[A-Za-z0-9_-]{16,}$`));
  const other = path.join(dir, 'other'); fs.mkdirSync(other); fs.writeFileSync(path.join(other, 'launch.key'), '0'.repeat(64));
  execFileSync('/bin/bash', [path.join(ROOT, 'RoundHouse.command')], { env: { ...env, ROUNDHOUSE_DATA: other }, timeout: 60000 });
  assert.strictEqual(fs.readFileSync(opened, 'utf8').trim().split('\n')[1], `${base}/`, 'a server that does not hold the same key is sent none, and the page asks to sign in');
});

test("the Mac's launcher uses nothing a Mac does not have, or that opens Apple's window for its tools", () => {
  const text = fs.readFileSync(path.join(ROOT, 'RoundHouse.command'), 'utf8'); const code = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  assert.ok(text.startsWith('#!/bin/bash\n')); assert.doesNotMatch(text, /\r/);
  for (const gone of ['setsid', 'readlink -f', 'xdg-open', 'seq ', 'sort -V', 'timeout ', 'python3', 'git ', 'make ', 'sudo', 'xattr', 'mapfile']) assert.ok(!code.includes(gone), gone);
  assert.match(execFileSync('git', ['ls-files', '-s', 'RoundHouse.command'], { cwd: ROOT, encoding: 'utf8' }), /^100755 /, 'it can be double-clicked');
});

test('the tray makes its check value the same way as the launcher', () => {
  const line = f => (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/\$nonce = (.*)/) || [])[1];
  assert.ok(line('launch.ps1'));
  assert.strictEqual(line('lib/features/autostart/tray.ps1'), line('launch.ps1'));
});
