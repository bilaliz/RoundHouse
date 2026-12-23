'use strict';
// An engine's port is held from the moment it is chosen until the engine is ready: two starts at once in one
// RoundHouse, or in two RoundHouses on the same computer, never get the same port (each engine would fail with
// "Another program is already using this port", or one would take the other's answer for its own readiness).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { once } = require('events');
const { fork } = require('child_process');
const path = require('path');
const { startHub, tinyGguf, waitFor } = require('../harness');

const CLAIMS = path.join(os.tmpdir(), 'roundhouse-ports');
const status = async (hub, id) => ((await hub.api('status')).instances || []).find(i => i.id === id);

test('two starts at the same moment get two ports, and both engines become ready', { timeout: 60000 }, async t => {
  const hub = await startHub({ env: { ROUNDHOUSE_ENGINE_PORTS: '27801' } });
  t.after(() => hub.stop());
  tinyGguf(path.join(hub.dir, 'models', 'second-Q4_K_M.gguf'), 'Second');
  const lib = await hub.api('library/rescan', { method: 'POST', body: {} });
  const [a, b] = lib.models.filter(m => m.format === 'gguf');
  const started = await Promise.all([a, b].map(m => hub.api('launch', { method: 'POST', body: { engine: 'fake', model: m.id } })));
  const ids = started.map(s => s.instance.id);
  // waits on the state the hub shows; a failed start ends the wait at once with its reason
  const ready = await Promise.all(ids.map(id => waitFor(async () => { const i = await status(hub, id); if (i && i.status === 'failed') throw new Error(i.reason); return i && i.status === 'ready' && i; }, 30000, 'both engines ready')));
  assert.notStrictEqual(ready[0].port, ready[1].port);
  // a claim lasts only until the engine is ready
  for (const i of ready) assert.ok(!fs.existsSync(path.join(CLAIMS, String(i.port))), `port ${i.port} let go once ready`);
});

test('a port another running RoundHouse has claimed is skipped; a claim left by one that has ended is taken over', { timeout: 60000 }, async t => {
  // a claims folder of this test's own, and ports of its own (several copies of the suite may run at once)
  const claims = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-claims-'));
  const base = 30000 + 2 * Math.floor(Math.random() * 7000);
  fs.writeFileSync(path.join(claims, String(base)), String(process.pid));   // this test's own process: running, so the claim holds
  fs.writeFileSync(path.join(claims, String(base + 1)), '2147483646');      // no such process: the claim is left over
  t.after(() => fs.rmSync(claims, { recursive: true, force: true }));
  const hub = await startHub({ env: { ROUNDHOUSE_ENGINE_PORTS: String(base), ROUNDHOUSE_PORT_CLAIMS: claims } });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  assert.strictEqual(instance.port, base + 1, 'the claimed port was skipped and the left-over claim taken over');
  await waitFor(async () => { const i = await status(hub, instance.id); return i && i.status === 'ready'; }, 30000, 'the engine to be ready');
  assert.strictEqual(fs.readFileSync(path.join(claims, String(base)), 'utf8'), String(process.pid), 'another RoundHouse\'s claim is left alone');
});

test('a port taken by another program while it is being chosen is not given out, and a claim just being written holds', { timeout: 60000 }, async t => {
  const claims = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-claims-')); t.after(() => fs.rmSync(claims, { recursive: true, force: true }));
  // chosen in a process of its own: the port is claimed by this test, which starts to listen and lets the claim go meanwhile
  const pick = `const { freePort } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'lib', 'runner.js'))}); process.on('message', () => freePort().then(p => process.send(p))); process.send('up');`;
  const script = path.join(claims, 'pick.js'); fs.writeFileSync(script, pick);
  const choose = async (base, during) => {
    const p = fork(script, { env: { ...process.env, ROUNDHOUSE_DATA: claims, ROUNDHOUSE_ENGINE_PORTS: String(base), ROUNDHOUSE_PORT_CLAIMS: claims } });
    await once(p, 'message'); p.send('go'); await during(); const [port] = await once(p, 'message'); p.kill(); return port;
  };
  // 32000 to 32759: ports no other test uses, below those a system hands out by itself
  const base = 32000 + 4 * Math.floor(Math.random() * 90);
  fs.writeFileSync(path.join(claims, String(base)), '');                    // no owner in it yet
  assert.strictEqual(await choose(base, async () => {}), base + 1);
  for (let k = 0; k < 6; k++) {
    const at = 32400 + 4 * (k * 15 + Math.floor(Math.random() * 15)), claim = path.join(claims, String(at)); fs.writeFileSync(claim, String(process.pid));
    const s = net.createServer(c => c.end());
    const port = await choose(at, async () => { await new Promise(r => setTimeout(r, k * 2)); await new Promise((ok, no) => s.once('error', no).listen(at, '127.0.0.1', ok)); fs.rmSync(claim, { force: true }); });
    s.close(); assert.notStrictEqual(port, at, `${k * 2} ms in`);
  }
});
