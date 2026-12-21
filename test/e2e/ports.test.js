'use strict';
// An engine's port is held from the moment it is chosen until the engine is ready: two starts at once in one
// RoundHouse, or in two RoundHouses on the same computer, never get the same port (each engine would fail with
// "Another program is already using this port", or one would take the other's answer for its own readiness).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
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
