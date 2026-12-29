'use strict';
// The port, changed in Settings while RoundHouse runs, and by a launcher when another program has it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');
const { openWindow } = require('../window');
const ROOT = path.join(__dirname, '..', '..'), WIN = process.platform === 'win32';
const down = base => fetch(`${base}/api/ping`).then(() => false, () => true);

test('a new port answers at once: models keep running, an answer on its way is finished, and it is kept', { timeout: 120000 }, async t => {
  const hub = await startHub({ ownPort: true, env: { FAKE_SPEED: '1', FAKE_TG_TPS: '40' } }); t.after(() => hub.stop());
  assert.deepStrictEqual(await hub.api('port'), { port: hub.port, usual: 7777, fixed: false });
  const model = (await hub.api('library')).models[0]; const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id, values: {} } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 30000, 'the model');
  const change = port => hub.api('port', { method: 'POST', body: { port } });

  // refused, and nothing changes
  const busy = net.createServer(); const taken = await freePort(); await new Promise(r => busy.listen(taken, '127.0.0.1', r)); t.after(() => busy.close());
  for (const [n, why] of [[80, /from 1024/], ['x', /from 1024/], [6000, /browsers do not open/], [taken, /already used/], [hub.port, /already uses/]]) await assert.rejects(change(n), e => e.status === 400 && why.test(e.body.error), String(n));
  assert.strictEqual(+fs.readFileSync(path.join(hub.data, 'port.txt'), 'utf8'), hub.port);

  // an answer of about three seconds begins at the old address
  const old = hub.base, r = await fetch(`${old}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: instance.alias, stream: true, max_tokens: 120, messages: [{ role: 'user', content: 'Hello' }] }) }); assert.strictEqual(r.status, 200);
  const want = await freePort(), said = await change(String(want)); assert.strictEqual(said.port, want); assert.match(said.url, new RegExp(`^http://127\\.0\\.0\\.1:${want}/#code=[\\w-]{16,}$`));
  hub.follow(); assert.strictEqual(hub.port, want, 'it is kept for the next start');
  assert.match(await r.text(), /\[DONE\]\s*$/, 'the answer was finished'); assert.ok(await down(old), 'the old address is free again');
  const s = await hub.api('status'); assert.strictEqual(s.endpoint, `${hub.base}/v1`); assert.strictEqual(s.instances.find(i => i.id === instance.id).status, 'ready');
  assert.ok((await (await fetch(`${hub.base}/v1/models`)).json()).data.length); assert.strictEqual(JSON.parse(fs.readFileSync(path.join(hub.data, 'where.json'), 'utf8')).port, want, 'the plug-ins find it');
  // the window signs in at the new address the way a browser does, and may change things there; a page at the old address may not
  const page = (p, origin, body, session) => fetch(`${hub.base}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(session ? { 'X-RoundHouse-Session': session } : {}) }, body: JSON.stringify(body) });
  const code = said.url.split('#code=')[1]; assert.strictEqual((await page('auth/redeem', old, { code })).status, 403); const into = await page('auth/redeem', hub.base, { code }); assert.strictEqual(into.status, 200);
  const { session } = await into.json(); assert.strictEqual((await page('auth/code', hub.base, {}, session)).status, 200); assert.strictEqual((await page('auth/redeem', hub.base, { code })).status, 401, 'a code works once');
  const from = origin => fetch(`${hub.base}/api/ping`, { headers: { Origin: origin } }).then(x => x.status); assert.deepStrictEqual([await from(hub.base), await from(old)], [200, 403]);

  await hub.api('quit', { method: 'POST' }); await hub.exited(); await hub.restart(); assert.strictEqual((await hub.api('port')).port, want);
});

test('Settings changes it, and the window goes along with what it remembered', { timeout: 60000 }, async t => {
  const hub = await startHub({ ownPort: true, config: { network: { port: 17999, keys: [] } } }); t.after(() => hub.stop());
  const W = await openWindow(hub, { view: 'settings' }); t.after(() => W.close()); const main = W.doc.getElementById('main');
  const field = await W.until(() => main.querySelector('.port-number'), 'the port'); assert.strictEqual(field.value, String(hub.port)); assert.match(main.querySelector('.port').textContent, new RegExp(`:${hub.port}/v1`));
  const button = W.button('Change port', main); assert.ok(button.disabled);
  const send = async n => { field.value = String(n); field.fire('input'); assert.ok(!button.disabled); main.querySelector('.port-form').fire('submit'); (await W.until(() => W.doc.querySelector('.dialog .btn.primary'), 'the question')).click(); };
  await send(6000); W.get('renderMain()'); await W.until(() => /browsers do not open/.test(main.querySelector('.port-wrong').textContent), 'the reason, also after the page was drawn again'); assert.strictEqual(main.querySelector('.port-number').value, '6000');
  W.get("localStorage.setItem('sb.testsTab', 'speed')"); const want = await freePort(); await send(want);
  const to = await W.until(() => { const u = W.get('location.href'); return u.includes(`:${want}/`) && u; }, 'the new address');
  assert.match(to, /#code=[\w-]+&kept=/); assert.strictEqual(JSON.parse(decodeURIComponent(to.split('&kept=')[1]))['sb.testsTab'], 'speed'); hub.follow(); assert.strictEqual(hub.port, want);
});

test('a port given by ROUNDHOUSE_PORT is not changed in Settings', { timeout: 60000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop()); assert.strictEqual((await hub.api('port')).fixed, true);
  await assert.rejects(hub.api('port', { method: 'POST', body: { port: 7999 } }), e => /ROUNDHOUSE_PORT/.test(e.body.error)); assert.ok(!fs.existsSync(path.join(hub.data, 'port.txt')));
});

// The launchers, run for real: the port in port.txt is held by a website, then by a program that is no website.
const launchers = WIN ? [['launch.ps1', path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'launch.ps1')]]]
  : [...(process.platform === 'linux' ? [['roundhouse.sh', '/bin/bash', [path.join(ROOT, 'roundhouse.sh'), '--no-window']]] : []), ['RoundHouse.command', '/bin/bash', [path.join(ROOT, 'RoundHouse.command'), '--no-window']]];
for (const [name, exe, args] of launchers) for (const kind of ['a website', 'another kind of program']) test(`${name}: ${kind} has the port, so it offers a free one and stays there`, { timeout: 120000 }, async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rh move '))), data = path.join(dir, 'data'), engines = path.join(dir, 'engines'); fs.mkdirSync(data); fs.mkdirSync(engines);
  const port = await freePort(), file = path.join(data, 'port.txt'); fs.writeFileSync(file, `${port}\n`);
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ roots: [], engines: {}, updates: { auto: false }, autostart: { startupDir: path.join(dir, 'startup'), models: [] }, community: { on: false, asked: true } })); fs.writeFileSync(path.join(data, 'engine-scan.json'), JSON.stringify({ at: Date.now(), copies: [] }));
  const open = new Set(); const other = kind === 'a website' ? http.createServer((q, r) => r.end('<title>Something else</title>')) : net.createServer(s => { open.add(s); s.on('error', () => {}); s.on('data', () => s.destroy()); });
  await new Promise(r => other.listen(port, '127.0.0.1', r)); t.after(() => { for (const s of open) s.destroy(); if (other.closeAllConnections) other.closeAllConnections(); other.close(); });
  // not execFileSync: the other program answers from this process
  const run = answer => new Promise(resolve => { const env = { ...process.env, ROUNDHOUSE_DATA: data, ROUNDHOUSE_ENGINES: engines, ROUNDHOUSE_NO_DIALOG: answer, ROUNDHOUSE_NO_WINDOW: '1', PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}` }; delete env.ROUNDHOUSE_PORT;
    const c = spawn(exe, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; c.stderr.on('data', d => { err += d; }); c.on('exit', code => { c.stderr.destroy(); resolve([code, err]); }); });
  const now = () => +fs.readFileSync(file, 'utf8'); let base = null;
  t.after(async () => { if (base) { const key = fs.readFileSync(path.join(data, 'launch.key'), 'utf8').trim(); await fetch(`${base}/api/quit`, { method: 'POST', headers: { 'X-RoundHouse-Key': key, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {}); await waitFor(() => down(base), 15000, 'the server to end'); } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const no = await run('1'); assert.notStrictEqual(no[0], 0); assert.match(no[1].replace(/\s+/g, ' '), new RegExp(`Another program is using port ${port}`)); assert.strictEqual(now(), port, 'nothing is changed without a yes');
  const yes = await run('yes'); assert.notStrictEqual(now(), port, yes[1]); base = `http://127.0.0.1:${now()}`; assert.strictEqual(yes[0], 0, yes[1]);
  assert.strictEqual((await (await fetch(`${base}/api/ping`)).json()).app, 'roundhouse'); const at = now();
  assert.strictEqual((await run('1'))[0], 0, 'opened again it is found there'); assert.strictEqual(now(), at);
});

// A computer so busy that RoundHouse needs seconds for an answer: it is open, so nothing is started and nothing is moved.
for (const [name, exe, args] of launchers) test(`${name}: a RoundHouse that answers late is found, and not started again`, { timeout: 120000 }, async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rh late ')), port = await freePort(), key = 'a'.repeat(64); fs.writeFileSync(path.join(data, 'port.txt'), `${port}\n`); fs.writeFileSync(path.join(data, 'launch.key'), key); const asked = [];
  const slow = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); asked.push(u.pathname); const n = u.searchParams.get('nonce');
    setTimeout(() => r.end(JSON.stringify(u.pathname === '/api/auth/code' ? { code: 'abc' } : { ok: true, app: 'roundhouse', proof: require('crypto').createHmac('sha256', key).update(`roundhouse-ping:${n}`).digest('hex') })), 5500); });
  await new Promise(r => slow.listen(port, '127.0.0.1', r)); t.after(() => { slow.closeAllConnections(); slow.close(); fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const env = { ...process.env, ROUNDHOUSE_DATA: data, ROUNDHOUSE_NO_DIALOG: '1', ROUNDHOUSE_NO_WINDOW: '1', PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}` }; delete env.ROUNDHOUSE_PORT;
  const run = (e, a) => new Promise(resolve => { const c = spawn(e, a, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let said = ''; for (const s of [c.stdout, c.stderr]) s.on('data', d => { said += d; }); c.on('exit', code => resolve([code, said])); });
  const [code, said] = await run(exe, args); assert.strictEqual(code, 0, said); assert.ok(!fs.existsSync(path.join(data, 'roundhouse.log')), 'no second one was started');
  assert.deepStrictEqual(await run(process.execPath, [path.join(ROOT, 'scripts', 'sign-in-link.js'), '--url']).then(x => [x[0], x[1].trim()]), [0, `http://127.0.0.1:${port}/#code=abc`]);
});
