'use strict';
// "How it loads" (spec section 28) end to end: a model's context length set once reaches two engines that name it
// differently, old starts give the starting values without the config being rewritten, and what the engine reports is
// read back after it is ready: a match, a mismatch, no such address, and an answer too slow, none of which holds up
// or fails the start.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');

test('a model\'s load settings follow it from one engine to another, and the engine\'s own report is read back', { timeout: 180000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'], env: { ROUNDHOUSE_READBACK_MS: '1500' } });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const startOn = async (engine, values, extra = '', from = 'sheet') => {
    const r = await hub.api('launch', { method: 'POST', body: { engine, model: model.id, values, extra, from, ...(from === 'sheet' ? { cleared: [] } : {}) } });
    await waitFor(async () => (await inst(r.instance.id)).status === 'ready', 30000, `${engine} ready`).catch(async e => { console.log(JSON.stringify(await inst(r.instance.id)), hub.log().slice(-2000)); throw e; });
    return r.instance.id;
  };
  const stop = id => hub.api(`instances/${id}/stop`, { method: 'POST' });
  const config = () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8'));

  // an old start on A, from before load settings existed: B is offered its context length, and nothing is rewritten
  await hub.kill();
  const c0 = config(); c0.launches[`fake-a::${model.id}`] = { values: { '--ctx-size': '12288', '--n-gpu-layers': '20' }, extra: '', at: 5 };
  fs.writeFileSync(path.join(hub.data, 'config.json'), JSON.stringify(c0, null, 2));
  await hub.restart();
  let b = await hub.api(`engines/fake-b/options?model=${model.id}`);
  assert.strictEqual(b.loads.loadsFrom, 'earlier');
  assert.deepStrictEqual(b.loads.loads, { context: 12288 });
  assert.deepStrictEqual(b.start.values, { '--max-model-len': '12288' });         // the graphics-card layers stay A's own
  assert.deepStrictEqual(b.loads.fromLoads, ['context']);
  assert.strictEqual(b.loads.roles.context.flags[0], '--max-model-len');
  assert.deepStrictEqual(b.loads.roles.threads, { state: 'none', why: 'It runs on the graphics card only.', source: 'plugin' });
  assert.strictEqual(config().loads, undefined, 'the config is not rewritten by looking');

  // set on A from the start sheet: the engine reports what it was given
  const a1 = await startOn('fake-a', { '--ctx-size': '32768', '--parallel': '2' });
  const r1 = await waitFor(async () => (await inst(a1)).reported, 10000, 'read back from A');
  assert.deepStrictEqual(r1, { context: 32768, parallel: 2 });
  assert.deepStrictEqual((await inst(a1)).asked, { context: 32768, parallel: 2 });
  assert.deepStrictEqual(config().loads[model.id], { context: 32768 });     // requests at once stay with the engine
  // the run record is written after the instance has it: wait for it rather than read it at once
  const run = await waitFor(async () => { const x = await hub.api(`history/run/${a1}`); return x.run.reported && x; }, 10000, 'the run record to have the report');
  assert.deepStrictEqual(run.run.reported, { context: 32768, parallel: 2 });
  assert.strictEqual(run.run.ctxSet, 32768);
  await stop(a1);

  // B gets the same context under its own name; A's two request slots are not B's batch of two sequences
  b = await hub.api(`engines/fake-b/options?model=${model.id}`);
  assert.deepStrictEqual(b.start.values, { '--max-model-len': '32768' });
  const dry = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake-b', model: model.id, values: b.start.values } });
  assert.deepStrictEqual(dry.command.slice(-2), ['--max-model-len', '32768']);
  const b1 = await startOn('fake-b', b.start.values);
  // the start on B keeps the model's context as it was
  assert.deepStrictEqual(config().loads[model.id], { context: 32768 });
  assert.deepStrictEqual(await waitFor(async () => (await inst(b1)).reported, 10000, 'read back from B'), { context: 32768 });
  await stop(b1);

  // a mismatch: asked for 32,768, the engine says 8,192
  const a2 = await startOn('fake-a', { '--ctx-size': '32768' }, '--report-ctx 8192');
  const r2 = await waitFor(async () => (await inst(a2)).reported, 10000, 'read back the mismatch');
  assert.strictEqual(r2.context, 8192);
  assert.strictEqual((await inst(a2)).asked.context, 32768);
  await stop(a2);

  // no such address: ready all the same, nothing reported, one line in the log
  const a3 = await startOn('fake-a', { '--ctx-size': '4096' }, '--no-props');
  const log3 = await waitFor(async () => { const l = (await hub.api(`instances/${a3}/logs`)).text; return /Could not read back what Fake engine A \(tests\) uses/.test(l) && l; }, 10000, 'the read-back line');
  assert.match(log3, /\/props answered 404/);
  assert.strictEqual((await inst(a3)).reported, undefined);
  assert.strictEqual((await inst(a3)).status, 'ready');
  await stop(a3);

  // an answer too slow: ready before the read-back gives up, and nothing reported after it
  const a4 = await startOn('fake-a', { '--ctx-size': '4096' }, '--props-delay 6000');
  assert.strictEqual((await inst(a4)).reported, undefined);
  await waitFor(async () => /Could not read back/.test((await hub.api(`instances/${a4}/logs`)).text), 10000, 'the time-out line');
  assert.strictEqual((await inst(a4)).status, 'ready');
  assert.strictEqual((await inst(a4)).reported, undefined);
  await stop(a4);

  // run history's "Start again" repeats an old run as it was: the model's load settings stay as they are
  assert.deepStrictEqual(config().loads[model.id], { context: 4096 });
  const a5 = await startOn('fake-a', { '--ctx-size': '2048' }, '', 'again');
  assert.deepStrictEqual(config().loads[model.id], { context: 4096 });
  await stop(a5);

  // the model's Settings view saves load settings with an engine chosen there: B's own names, kept per model
  const saved = await hub.api(`loads/${model.id}`, { method: 'POST', body: { engine: 'fake-b', values: { '--max-model-len': '65536', '--max-num-seqs': '3' } } });
  assert.deepStrictEqual(saved, { loads: { context: 65536 }, from: 'model' });
  const a = await hub.api(`engines/fake-a/options?model=${model.id}`);
  assert.strictEqual(a.start.values['--ctx-size'], '65536');
  assert.strictEqual(a.start.values['--parallel'], undefined);
  // a value emptied on purpose takes it out; an empty value nobody touched does not
  assert.deepStrictEqual(await hub.api(`loads/${model.id}`, { method: 'POST', body: { engine: 'fake-b', values: {} } }), { loads: { context: 65536 }, from: 'model' });
  assert.deepStrictEqual(await hub.api(`loads/${model.id}`, { method: 'POST', body: { engine: 'fake-b', values: {}, cleared: ['context'] } }), { loads: {}, from: 'model' });   // not the old starts' again

  // the extra arguments give the context flag beside the row: the engine gets that value once, and it is the one kept
  const a6 = await startOn('fake-a', { '--ctx-size': '32768' }, '-c 4096');
  assert.strictEqual((await inst(a6)).asked.context, 4096);
  assert.deepStrictEqual(config().loads[model.id], { context: 4096 });
  await stop(a6);
});
