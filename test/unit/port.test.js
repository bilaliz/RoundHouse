'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const { freePort } = require('../harness');
const P = require('../../lib/port');

const folder = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-port-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const envOf = (data, more = {}) => { const e = { ...process.env, ROUNDHOUSE_DATA: data, ...more }; if (!more.ROUNDHOUSE_PORT) delete e.ROUNDHOUSE_PORT; return e; };

test('the chosen port is read from port.txt, and anything else there means the usual one', t => {
  const d = folder(t); assert.strictEqual(P.saved(d), 7777);
  for (const [text, want] of [['7800\n', 7800], ['\uFEFF 7801 \r\n', 7801], ['80', 7777], ['99999', 7777], ['6000', 7777], ['7800; rm', 7777], ['', 7777]]) { fs.writeFileSync(P.file(d), text); assert.strictEqual(P.saved(d), want, JSON.stringify(text)); }
  P.save(7900, d); assert.strictEqual(fs.readFileSync(P.file(d), 'utf8'), '7900\n'); P.save(7777, d); assert.ok(!fs.existsSync(P.file(d)), 'the usual one needs no file');
});

test('ROUNDHOUSE_PORT wins, and is passed on only when it differs from what would be found', t => {
  const d = folder(t); P.save(7900, d);
  const ask = more => JSON.parse(execFileSync(process.execPath, ['-p', 'const P = require("./lib/port"); JSON.stringify([P.now(), P.toSay()])'], { cwd: ROOT, env: envOf(d, more), encoding: 'utf8' }));
  assert.deepStrictEqual(ask(), [7900, null]); assert.deepStrictEqual(ask({ ROUNDHOUSE_PORT: '7950' }), [7950, 7950]); assert.deepStrictEqual(ask({ ROUNDHOUSE_PORT: '7900' }), [7900, null]);
});

test('a port that cannot be used is refused with the reason', async t => {
  const busy = net.createServer(); const n = await freePort(); await new Promise(r => busy.listen(n, '0.0.0.0', r)); t.after(() => busy.close());
  assert.match(await P.whyNot(n, null), /already used by another program/, 'one that listens on every network too');
  assert.match(await P.whyNot(80, null), /from 1024 to 65535/); assert.match(await P.whyNot(NaN, null), /from 1024/); assert.match(await P.whyNot(70000, null), /from 1024/);
  assert.match(await P.whyNot(6000, null), /browsers do not open port 6000/); const other = await freePort(); assert.match(await P.whyNot(other, other), /for other devices/); assert.strictEqual(await P.whyNot(other, null), null);
});

test('npm run port shows it, changes it for the next start, and says what is wrong', async t => {
  const d = folder(t), run = (args, more) => { const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'port.js'), ...args], { env: envOf(d, more), encoding: 'utf8' }); return [r.status, (r.stdout + r.stderr).trim()]; };
  assert.match(run([])[1], /127\.0\.0\.1:7777$/); const n = await freePort();
  assert.deepStrictEqual(run([String(n)])[0], 0); assert.strictEqual(P.saved(d), n); assert.match(run([])[1], new RegExp(`:${n}$`));
  assert.deepStrictEqual([run(['abc'])[0], run(['80'])[0], run(['7900'], { ROUNDHOUSE_PORT: '7950' })[0]], [1, 1, 1]); assert.strictEqual(P.saved(d), n);
  const free = run(['--free']); assert.strictEqual(free[0], 0); assert.match(free[1], /^\d{4,5}$/); assert.ok(+free[1] !== 7778 && +free[1] < 7801 || +free[1] >= 17770); assert.strictEqual(P.saved(d), n, 'only asked');
});
