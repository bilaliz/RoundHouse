'use strict';
// Change settings on a service engine's model (engine spec sections 28.1 and 29), against test/fake-service.js: a
// setting the service takes per load is changed by unloading the model and loading it again through the normal service
// start path (the service sees the unload, then a load with the new value; a setting sent with every request goes with
// the new load; the run history has two runs linked by "was"); a service-wide setting is never accepted; and a model
// another app loaded shows what the service reports, with every change refused by the server itself.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('a service\'s model: per-load settings by unloading and loading again, service-wide ones never, another app\'s model not at all', { timeout: 180000 }, async t => {
  const svcPort = await freePort(); const svcUrl = `http://127.0.0.1:${svcPort}`;
  const hub = await startHub({ engines: ['fake-svc'], config: { engines: { 'fake-svc': { address: svcUrl } } }, env: { ROUNDHOUSE_READBACK_MS: '3000' } });
  t.after(() => hub.stop());
  const svc = spawn(process.execPath, [path.join(__dirname, '..', 'fake-service.js'), '--port', String(svcPort), '--model-path', path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.gguf'), '--preloaded', 'other:latest'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => svc.kill());
  await new Promise((resolve, reject) => { svc.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); svc.once('exit', c => reject(new Error(`the fake service ended (${c})`))); });
  const fake = async p => (await fetch(`${svcUrl}${p}`)).json();
  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.services && m.services['fake-svc'] && /tiny-test/i.test(m.name)) && l; }, 20000, 'the service to list the test model');
  const model = lib.models.find(m => /tiny-test/i.test(m.name)), other = lib.models.find(m => m.repo === 'other:latest');
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const ready = async id => waitFor(async () => { const i = await inst(id); return i.status === 'ready' && i.reported && i; }, 30000, 'ready and read back');
  const launch = async (m, values) => (await hub.api('launch', { method: 'POST', body: { engine: 'fake-svc', model: m.id, values, extra: '', from: 'sheet', cleared: [] } })).instance.id;

  const s1 = await launch(model, { num_ctx: '8192', keep_alive: '600' }); await ready(s1);
  const v = await hub.api(`instances/${s1}/live`);
  assert.strictEqual(v.kind, 'service'); assert.strictEqual(v.attached, false);
  assert.deepStrictEqual([v.states.context, v.states.gpuLayers, v.states.idleUnload], ['restart', 'restart', 'restart']);
  assert.deepStrictEqual([v.states.parallel, v.states.kvType, v.states.threads], ['service', 'service', 'none']);
  assert.deepStrictEqual(v.live, {});

  // a service-wide setting: nothing to apply now, and never part of a reload
  await assert.rejects(hub.api(`instances/${s1}/live`, { method: 'POST', body: { role: 'parallel', value: 4 } }), /cannot change that while it runs/);
  await assert.rejects(hub.api(`instances/${s1}/live/restart`, { method: 'POST', body: { values: { FAKE_NUM_PARALLEL: '4', '@parallel': 4 } } }), /Nothing that needs a restart was changed/);

  // a per-load setting: unloaded, then loaded again with the new value; keep_alive (sent with every request) goes too
  const before = (await fake('/debug/loads')).events.length;
  const rs = await hub.api(`instances/${s1}/live/restart`, { method: 'POST', body: { values: { num_ctx: '16384' } } });
  assert.deepStrictEqual(rs.roles, ['context']);
  const s2 = rs.instance.id; const i2 = await ready(s2);
  const ev = (await fake('/debug/loads')).events.slice(before);
  assert.deepStrictEqual(ev.map(e => e.op), ['unload', 'load']);
  assert.deepStrictEqual(ev[0].body, { model: 'tiny:latest' });
  assert.deepStrictEqual(ev[1].body, { model: 'tiny:latest', keep_alive: 600, options: { num_ctx: 16384 } });
  assert.strictEqual(i2.reported.context, 16384); assert.strictEqual(i2.asked.context, 16384);
  assert.deepStrictEqual(i2.request, { keep_alive: 600 });
  await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: i2.alias, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual((await fake('/debug/loads')).lastChat.keep_alive, 600, 'a request does not undo the new load');
  assert.match((await hub.api(`instances/${s1}/logs`)).text, /Unloading it from Fake service \(tests\) and loading it again with changed settings: Context length 8,192 to 16,384\./);
  // two runs in the history, the second linked to the first
  const runs = await waitFor(async () => { const x = await hub.api(`history/model/${model.id}`); return x.runs.length === 2 && x.runs.find(r => r.id === s1).how !== 'running' && x; }, 10000, 'two runs');
  assert.deepStrictEqual([runs.runs.find(r => r.id === s1).how, runs.runs.find(r => r.id === s1).why], ['stopped-by-roundhouse', 'live-restart']);
  const second = await waitFor(async () => { const x = await hub.api(`history/run/${s2}`); return x.run.changes && x; }, 10000, 'the change in the new run');
  assert.deepStrictEqual(second.run.changes.map(c => [c.role, c.from, c.to, c.restart, c.was]), [['context', 8192, 16384, true, s1]]);

  // a model another app loaded: what the service reports, and every change refused by the server, nothing sent
  const s3 = await launch(other, {}); const i3 = await ready(s3);
  assert.strictEqual(i3.attached, true);
  const va = await hub.api(`instances/${s3}/live`);
  assert.strictEqual(va.attached, true); assert.strictEqual(va.serviceModel, 'other:latest');
  assert.deepStrictEqual(va.reported, { context: 16384, memory: { gpu: 2e9, total: 4e9 } });
  const n = (await fake('/debug/loads')).events.length;
  const r1 = await hub.api(`instances/${s3}/live/restart`, { method: 'POST', body: { values: { num_ctx: '4096' } } }).catch(e => e);
  assert.strictEqual(r1.status, 409);
  assert.strictEqual(r1.body.error, 'Fake service (tests) had this model loaded for another app, so RoundHouse did not set these and cannot change them here.');
  const r2 = await hub.api(`instances/${s3}/live`, { method: 'POST', body: { role: 'context', value: 4096 } }).catch(e => e);
  assert.strictEqual(r2.status, 409);
  assert.strictEqual((await fake('/debug/loads')).events.length, n, 'nothing was unloaded or loaded');
  assert.strictEqual((await inst(s3)).status, 'ready');
  assert.ok((await fake('/api/ps')).models.some(m => m.name === 'other:latest'));
});
