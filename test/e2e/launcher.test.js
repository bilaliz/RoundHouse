'use strict';
// The launchers' sign-in check, run for real in Windows PowerShell 5.1: the version a shortcut uses. A script that
// only parses once let a .NET call missing from 5.1 through, and every window opened signed out.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { startHub } = require('../harness');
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
    `"code=$((Invoke-RestMethod "$($url)api/auth/code" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'X-Switchboard-Key' = '${hub.key}' } -UseBasicParsing).code)"`, dir);
  assert.match(out, /right=True/, out);
  assert.match(out, /wrong=False/, out);
  assert.match(out, /code=[A-Za-z0-9_-]{16,}/, out);
});

test('the tray makes its check value the same way as the launcher', () => {
  const line = f => (fs.readFileSync(path.join(ROOT, f), 'utf8').match(/\$nonce = (.*)/) || [])[1];
  assert.ok(line('launch.ps1'));
  assert.strictEqual(line('lib/features/autostart/tray.ps1'), line('launch.ps1'));
});
