'use strict';
// "How it loads" for a service engine (spec section 28.1) end to end, against test/fake-service.js: the rows for the
// service, a context length set in the start sheet reaching the load request, the read-back equal and cut short (the
// amber case) with the share in graphics memory, a setting the service wants in every request, the model's load
// settings carried from a process engine to the service and back, a model another app loaded (nothing is sent), and a
// service-wide row that stays read-only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('a service engine\'s load settings: rows, the load request, read-back, carrying, and a model another app loaded', { timeout: 180000 }, async t => {
  const svcPort = await freePort(); const svcUrl = `http://127.0.0.1:${svcPort}`;
  const hub = await startHub({ engines: ['fake-a', 'fake-svc'], config: { engines: { 'fake-svc': { address: svcUrl } } }, env: { ROUNDHOUSE_READBACK_MS: '3000' } });
  t.after(() => hub.stop());
  // the fake service lists the hub's own test model by its path, so one library item runs on both engines
  const svc = spawn(process.execPath, [path.join(__dirname, '..', 'fake-service.js'), '--port', String(svcPort), '--model-path', path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.gguf'), '--preloaded', 'other:latest'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => svc.kill());
  await new Promise((resolve, reject) => { svc.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); svc.once('exit', c => reject(new Error(`the fake service ended (${c})`))); });
  const fake = async (p, body) => (await fetch(`${svcUrl}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();

  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.services && m.services['fake-svc'] && /tiny-test/i.test(m.name)) && l; }, 20000, 'the service to list the test model');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const other = lib.models.find(m => m.repo === 'other:latest');
  assert.ok(other, 'the model only the service has is its own library item');
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const config = () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8'));
  const startOn = async (engine, m, values) => {
    const r = await hub.api('launch', { method: 'POST', body: { engine, model: m.id, values, extra: '', from: 'sheet', cleared: [] } });
    await waitFor(async () => (await inst(r.instance.id)).status === 'ready', 30000, `${engine} ready`).catch(async e => { console.log(JSON.stringify(await inst(r.instance.id)), hub.log().slice(-2000)); throw e; });
    return r.instance.id;
  };
  const stop = id => hub.api(`instances/${id}/stop`, { method: 'POST' });

  // the rows: load settings set per load, settings the service keeps for all its models (read-only, with the value it
  // shows where it shows one), a reason for what it does not offer, and the line on how to change them yourself
  const o = await hub.api(`engines/fake-svc/options?model=${model.id}`);
  const R = o.loads.roles;
  assert.strictEqual(o.loads.known, true);
  assert.deepStrictEqual([R.context.state, R.context.flags], ['option', ['num_ctx']]);
  assert.deepStrictEqual([R.gpuLayers.state, R.gpuLayers.flags], ['option', ['num_gpu']]);
  assert.deepStrictEqual([R.idleUnload.state, R.idleUnload.flags], ['option', ['keep_alive']]);
  assert.deepStrictEqual(R.parallel, { state: 'service', where: 'FAKE_NUM_PARALLEL', source: 'plugin' });
  assert.strictEqual(R.kvType.state, 'service');
  assert.deepStrictEqual(R.threads, { state: 'none', why: 'The fake service picks its own.', source: 'plugin' });
  const S = o.loads.service;
  assert.strictEqual(S.up, true);
  assert.deepStrictEqual(S.current, { kvType: 'q8_0' }, 'read from the service; FAKE_NUM_PARALLEL has no such place, so it is not shown');
  assert.match(S.how, /\{name\}/);
  assert.deepStrictEqual(S.settings.map(s => s.name), ['FAKE_FLASH_ATTENTION']);
  assert.strictEqual(S.attached, null);

  // a context length set in the start sheet reaches the load request, inside "options"; keep_alive at the top
  const s1 = await startOn('fake-svc', model, { num_ctx: '16384', num_gpu: '10', keep_alive: '600' });
  const sent = (await fake('/debug/loads')).loads;
  assert.deepStrictEqual(sent[sent.length - 1], { model: 'tiny:latest', keep_alive: 600, options: { num_ctx: 16384, num_gpu: 10 } });
  // read back: what was asked, and 10 of 32 layers on the card
  const r1 = await waitFor(async () => (await inst(s1)).reported, 10000, 'the read-back');
  assert.deepStrictEqual(r1, { context: 16384, memory: { gpu: 1250000000, total: 4e9 } });
  assert.deepStrictEqual((await inst(s1)).asked, { context: 16384 });
  // a setting the service wants in every request goes with each one, so a chat does not undo the load
  const chat = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-RoundHouse-Key': hub.key }, body: JSON.stringify({ model: (await inst(s1)).alias, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(chat.status, 200);
  const last = (await fake('/debug/loads')).lastChat;
  assert.strictEqual(last.keep_alive, 600);
  assert.strictEqual(last.model, 'tiny:latest');
  // the context and the unload time are kept for the model; the graphics-card layers stay with this engine
  assert.deepStrictEqual(config().loads[model.id], { context: 16384, idleUnload: 600 });
  await stop(s1);

  // carried to a process engine under its own name, and back from it to the service
  const a = await hub.api(`engines/fake-a/options?model=${model.id}`);
  assert.strictEqual(a.start.values['--ctx-size'], '16384');
  const a1 = await startOn('fake-a', model, { '--ctx-size': '24576' });
  await stop(a1);
  const back = await hub.api(`engines/fake-svc/options?model=${model.id}`);
  assert.strictEqual(back.start.values.num_ctx, '24576');
  assert.strictEqual(back.start.values.keep_alive, '600');
  assert.deepStrictEqual(back.loads.fromLoads.sort(), ['context', 'idleUnload']);

  // the service gives less than was asked: the read-back says so (the Running card shows it in amber)
  await fake('/debug/max-ctx', { n: 8192 });
  const s2 = await startOn('fake-svc', model, { num_ctx: '32768' });
  const r2 = await waitFor(async () => (await inst(s2)).reported, 10000, 'the cut-short read-back');
  assert.strictEqual(r2.context, 8192);
  assert.strictEqual((await inst(s2)).asked.context, 32768);
  assert.deepStrictEqual(r2.memory, { gpu: 4e9, total: 4e9 });
  // without the setting in every request, the plug-in's own value goes with each one
  await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-RoundHouse-Key': hub.key }, body: JSON.stringify({ model: (await inst(s2)).alias, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual((await fake('/debug/loads')).lastChat.keep_alive, -1);
  await stop(s2);
  await fake('/debug/max-ctx', { n: 0 });

  // a model another app loaded: the sheet says so with what the service reports, and the start sends nothing
  const before = (await fake('/debug/loads')).loads.length;
  const oo = await hub.api(`engines/fake-svc/options?model=${other.id}`);
  assert.deepStrictEqual(oo.loads.service.attached, { id: 'other:latest', reported: { context: 16384, memory: { gpu: 2e9, total: 4e9 } } });
  const s3 = await startOn('fake-svc', other, { num_ctx: '65536', keep_alive: '30' });
  const i3 = await inst(s3);
  assert.strictEqual(i3.attached, true);
  assert.strictEqual(i3.asked, undefined, 'nothing was asked, so nothing can differ');
  assert.strictEqual(i3.request, undefined);
  assert.strictEqual((await fake('/debug/loads')).loads.length, before, 'no load request');
  assert.deepStrictEqual(await waitFor(async () => (await inst(s3)).reported, 10000, 'the attached read-back'), { context: 16384, memory: { gpu: 2e9, total: 4e9 } });
  await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-RoundHouse-Key': hub.key }, body: JSON.stringify({ model: i3.alias, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual((await fake('/debug/loads')).lastChat.keep_alive, undefined, 'its requests carry none of the plug-in\'s fields');
  await stop(s3);
  assert.ok((await fake('/api/ps')).models.some(m => m.name === 'other:latest'), 'Stop leaves it loaded for that app');

  // a service-wide row is read-only: a value for it is never sent, and Show command has none
  const dry = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake-svc', model: model.id, values: { '@parallel': 4, '@kvType': 'q4', num_ctx: '4096' } } });
  const shown = JSON.parse(dry.command[dry.command.length - 1]);
  assert.deepStrictEqual(shown, { model: 'tiny:latest', keep_alive: -1, options: { num_ctx: 4096 } });
});
