'use strict';
// Change settings when the new settings do not come up (engine spec section 29): a restart with a context the engine
// cannot fit stops the old run and the new one fails before it is ready. The failed card says so, the model's load
// settings and last values stay as they were (they are written only once a restart is ready), and "Start again with
// the settings it had" brings back a ready model with the old values. The same for a service: an unload, then a load
// the service refuses, and "Load again with the settings it had".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('a restart whose new settings do not come up leaves the old settings in place and a way back to them', { timeout: 180000 }, async t => {
  const svcPort = await freePort(); const svcUrl = `http://127.0.0.1:${svcPort}`;
  const hub = await startHub({ engines: ['fake-a', 'fake-svc'], config: { engines: { 'fake-svc': { address: svcUrl } } }, env: { ROUNDHOUSE_READBACK_MS: '3000', FAKE_FAIL_CTX_ABOVE: '65536' } });
  t.after(() => hub.stop());
  const svc = spawn(process.execPath, [path.join(__dirname, '..', 'fake-service.js'), '--port', String(svcPort), '--model-path', path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.gguf'), '--fail-ctx-above', '65536'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => svc.kill());
  await new Promise((resolve, reject) => { svc.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); svc.once('exit', c => reject(new Error(`the fake service ended (${c})`))); });
  const fake = async p => (await fetch(`${svcUrl}${p}`)).json();
  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.services && m.services['fake-svc'] && /tiny-test/i.test(m.name)) && l; }, 20000, 'the service to list the test model');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const config = () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8'));
  const until = async (id, status) => waitFor(async () => { const i = await inst(id); return i && i.status === status && (status !== 'ready' || i.reported) && i; }, 30000, `${id} ${status}`);
  const launch = async (engine, values) => (await hub.api('launch', { method: 'POST', body: { engine, model: model.id, values, extra: '', from: 'sheet', cleared: [] } })).instance.id;

  // a process engine: the context it cannot fit is a start setting there, so it needs a restart
  const a = await launch('fake-a', { '--ctx-size': '8192' }); await until(a, 'ready');
  const loads0 = config().loads[model.id], last0 = config().launches[`fake-a::${model.id}`].values;
  assert.deepStrictEqual(loads0, { context: 8192 });
  const rs = await hub.api(`instances/${a}/live/restart`, { method: 'POST', body: { values: { '--ctx-size': '131072' } } });
  const b = rs.instance.id;
  const fb = await until(b, 'failed');
  assert.strictEqual((await inst(a)).status, 'stopped');
  assert.match(fb.liveNote, /^tiny-test-Q4_K_M did not start with the changed settings \(Context length 131,072\)\. .*memory/);
  assert.deepStrictEqual(fb.previous, { id: a }, 'the page learns there is a way back, not the values');
  assert.deepStrictEqual(config().loads[model.id], loads0, 'a restart that never got ready leaves the load settings as they were');
  assert.deepStrictEqual(config().launches[`fake-a::${model.id}`].values, last0);
  // the failed run in the history: started again with changed settings, never ready
  const run = await waitFor(async () => { const x = await hub.api(`history/run/${b}`); return x.run.endedAt && x; }, 10000, 'the failed run');
  assert.strictEqual(run.run.end.how, 'never-ready');
  assert.deepStrictEqual(run.run.changes.map(c => [c.role, c.from, c.to, c.restart, c.was]), [['context', 8192, 131072, true, a]]);
  // the way back: the old values through the normal start path; the failed card goes, nothing is written
  await assert.rejects(hub.api(`instances/${a}/live/back`, { method: 'POST', body: {} }), /nothing to go back to/);
  const back = await hub.api(`instances/${b}/live/back`, { method: 'POST', body: {} });
  const c = back.instance.id; const ic = await until(c, 'ready');
  assert.strictEqual(ic.values['--ctx-size'], '8192'); assert.strictEqual(ic.reported.context, 8192);
  assert.strictEqual(await inst(b), undefined, 'the failed card was dismissed');
  assert.deepStrictEqual(config().loads[model.id], loads0);
  assert.deepStrictEqual(config().launches[`fake-a::${model.id}`].values, last0);
  const runC = await waitFor(async () => { const x = await hub.api(`history/run/${c}`); return x.run.startedBy && x; }, 10000, 'the new run');
  assert.strictEqual(runC.run.startedBy.by, 'live-back');
  // a restart that does come up writes them, once it is ready
  const rs2 = await hub.api(`instances/${c}/live/restart`, { method: 'POST', body: { values: { '--ctx-size': '16384' } } });
  await until(rs2.instance.id, 'ready');
  await waitFor(async () => config().loads[model.id].context === 16384 && config().launches[`fake-a::${model.id}`].values['--ctx-size'] === '16384', 10000, 'the load settings after the ready restart');
  await hub.api(`instances/${rs2.instance.id}/stop`, { method: 'POST' });

  // a service: unloaded, then a load it refuses; "load again with the settings it had"
  const s = await launch('fake-svc', { num_ctx: '8192', keep_alive: '600' }); await until(s, 'ready');
  const sLoads = config().loads[model.id];
  const n = (await fake('/debug/loads')).events.length;
  const rs3 = await hub.api(`instances/${s}/live/restart`, { method: 'POST', body: { values: { num_ctx: '131072' } } });
  const f = await until(rs3.instance.id, 'failed');
  assert.match(f.liveNote, /did not start with the changed settings \(Context length 131,072\)\. .*more system memory/);
  assert.deepStrictEqual((await fake('/debug/loads')).events.slice(n).map(e => [e.op, e.body.options && e.body.options.num_ctx]), [['unload', undefined], ['load', 131072]]);
  assert.deepStrictEqual(config().loads[model.id], sLoads);
  const sb = await hub.api(`instances/${rs3.instance.id}/live/back`, { method: 'POST', body: {} });
  const is = await until(sb.instance.id, 'ready');
  const ev = (await fake('/debug/loads')).events;
  assert.deepStrictEqual(ev[ev.length - 1].body, { model: 'tiny:latest', keep_alive: 600, options: { num_ctx: 8192 } });
  assert.deepStrictEqual(is.request, { keep_alive: 600 });
  assert.deepStrictEqual(config().loads[model.id], sLoads);
});
