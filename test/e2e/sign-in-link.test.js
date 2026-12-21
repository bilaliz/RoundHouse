'use strict';
// Signing in after "node server.js": scripts/sign-in-link.js asks a running Switchboard for a link the way the
// launchers do, and a Switchboard whose output goes to a file (as the launchers start it) never writes a code there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { execFile } = require('child_process');
const { startHub, freePort, waitFor } = require('../harness');
const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'sign-in-link.js');

// the script's exit code and what it printed
const run = (port, data) => new Promise(resolve => execFile(process.execPath, [SCRIPT], { env: { ...process.env, SWITCHBOARD_PORT: String(port), SWITCHBOARD_DATA: data }, timeout: 20000, windowsHide: true },
  (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout: String(stdout), stderr: String(stderr) })));
const redeem = (base, code) => fetch(`${base}/api/auth/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
const emptyDir = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-signin-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('a sign-in link from the script works once, and piped output shows no code', { timeout: 90000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());

  await t.test('the script prints a link whose code signs in once', async () => {
    const r = await run(hub.port, hub.data);
    assert.strictEqual(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes(hub.key) && !r.stderr.includes(hub.key), 'the key is never printed');
    const m = r.stdout.match(new RegExp(`${hub.base}/#code=([\\w-]+)`));
    assert.ok(m, r.stdout);
    const first = await redeem(hub.base, m[1]);
    assert.strictEqual(first.status, 200);
    assert.match((await first.json()).session, /^[0-9a-f]{64}$/);
    assert.strictEqual((await redeem(hub.base, m[1])).status, 401);
  });

  await t.test('output that is not a terminal never gets a code', async () => {
    await waitFor(() => /Switchboard is running at/.test(hub.log()), 10000, 'the start-up line');
    assert.ok(!/#code=/.test(hub.log()), hub.log());
  });

  await t.test('without the key file it says so and stops', async () => {
    const r = await run(hub.port, emptyDir(t));
    assert.notStrictEqual(r.code, 0);
    assert.match(r.stderr, /Could not read Switchboard's key/);
    assert.strictEqual(r.stdout, '');
  });
});

test('with nothing on the port the script says so and stops', { timeout: 30000 }, async t => {
  const r = await run(await freePort(), emptyDir(t));
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /Switchboard is not running at http:\/\/127\.0\.0\.1:\d+\//);
});

test('the key is not sent to a program that cannot prove it is Switchboard', { timeout: 30000 }, async t => {
  const data = emptyDir(t); fs.writeFileSync(path.join(data, 'launch.key'), 'ab'.repeat(32));
  const asked = [];
  const other = http.createServer((req, res) => { asked.push({ url: req.url, key: req.headers['x-switchboard-key'] }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, app: 'switchboard', proof: '0'.repeat(64), code: 'stolen' })); });
  await new Promise(r => other.listen(0, '127.0.0.1', r)); t.after(() => other.close());
  const r = await run(other.address().port, data);
  assert.notStrictEqual(r.code, 0);
  assert.match(r.stderr, /did not prove it is this Switchboard/);
  assert.ok(asked.every(a => !a.key) && !asked.some(a => a.url.startsWith('/api/auth/code')), JSON.stringify(asked));
});
