'use strict';
// Startup settings end to end (spec section 26, "Which value wins"): an engine's startup settings reach every model and
// every way of starting, a model's own settings are saved without a start, a value the engine would refuse is caught, and
// an older config.json gives the same command as before until something is changed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');

test('startup settings: saved for the engine, for a model, and used by a start by name', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'] }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const file = path.join(hub.data, 'config.json'); const config = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const options = (e = 'fake-a') => hub.api(`engines/${e}/options?model=${model.id}`);
  const refused = (p, body) => hub.api(p, { method: 'POST', body }).then(() => assert.fail('taken'), e => { assert.strictEqual(e.status, 400); return e.body.error; });

  // an old config: a whole record, no "base"
  await hub.kill(); const c = config(); c.launches[`fake-a::${model.id}`] = { values: { '--n-gpu-layers': '20', '--ctx-size': '8192' }, extra: '', at: 5 }; c.defaults['fake-a'] = { values: { '--parallel': '3' }, extra: '' };
  fs.writeFileSync(file, JSON.stringify(c)); await hub.restart();
  assert.deepStrictEqual((await options()).start.values, { '--n-gpu-layers': '20', '--ctx-size': '8192' });

  // the engine's startup settings: refused when the engine would refuse them, shown as a command, then saved
  assert.match(await refused('engines/fake-a/defaults', { values: { '--parallel': 'many' } }), /--parallel takes a number/);
  assert.match(await refused('engines/fake-a/defaults', { values: { '--cache-type-k': 'q9' } }), /takes one of f16/);
  assert.deepStrictEqual(config().defaults['fake-a'].values, { '--parallel': '3' });
  const dry = await hub.api('engines/fake-a/defaults', { method: 'POST', body: { dry: true, values: { '--parallel': '2' }, extra: '' } });
  assert.deepStrictEqual(dry.command.slice(-2), ['--parallel', '2']); assert.ok(dry.command.includes('<your model>'));
  await hub.api('engines/fake-a/defaults', { method: 'POST', body: { values: { '--parallel': '2', '--n-gpu-layers': '99' }, extra: '' } });
  let o = await options();
  assert.deepStrictEqual(o.start.values, { '--n-gpu-layers': '20', '--ctx-size': '8192' }, 'left out for this model before: stays left out');
  assert.deepStrictEqual(o.layers.engine.values, { '--parallel': '2', '--n-gpu-layers': '99' });
  await hub.api('engines/fake-a/defaults', { method: 'POST', body: { values: { '--parallel': '2', '--flash-attn': true }, extra: '' } });
  assert.strictEqual((await options()).start.values['--flash-attn'], true, 'new for the engine: reaches the model');

  // this model on this engine, saved without a start; the context goes to the model for every engine
  assert.match(await refused(`loads/${model.id}`, { engine: 'fake-a', own: true, values: { '--n-gpu-layers': 'x' } }), /takes a number/);
  await hub.api(`loads/${model.id}`, { method: 'POST', body: { engine: 'fake-a', own: true, values: { '--ctx-size': '16384', '--parallel': '4', '--flash-attn': true }, extra: '' } });
  assert.deepStrictEqual((await options()).start.values, { '--ctx-size': '16384', '--parallel': '4', '--flash-attn': true });
  assert.deepStrictEqual((await options('fake-b')).start.values, { '--max-model-len': '16384' });
  assert.strictEqual((await hub.api('status')).instances.length, 0);

  // the engine changes again: only what is not the model's own follows, and a start by name gets the same settings
  await hub.api('engines/fake-a/defaults', { method: 'POST', body: { values: { '--parallel': '1', '--cache-type-k': 'q8_0' }, extra: '' } });
  const want = { '--ctx-size': '16384', '--parallel': '4', '--cache-type-k': 'q8_0' };
  assert.deepStrictEqual((await options()).start.values, want);
  o = await hub.api('launch', { method: 'POST', body: { engine: 'fake-a', model: model.id, values: want, extra: '' } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === o.instance.id && i.status === 'ready'), 30000, 'ready');
  const rec = config().launches[`fake-a::${model.id}`];
  assert.deepStrictEqual(rec.values, want); assert.deepStrictEqual(rec.base.values, { '--parallel': '1', '--cache-type-k': 'q8_0' });
  await hub.api(`instances/${o.instance.id}/stop`, { method: 'POST' });
  // an app asking for the model by name: the engine's settings of now, and the model's own
  await hub.api('engines/fake-a/defaults', { method: 'POST', body: { values: { '--cache-type-k': 'q4_0' }, extra: '' } });
  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model.name, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(r.status, 200, await r.text());
  const live = (await hub.api('status')).instances.find(i => i.status === 'ready');
  assert.deepStrictEqual(live.values, { '--ctx-size': '16384', '--parallel': '4', '--cache-type-k': 'q4_0' });
  // reset: the engine's own defaults again, the model's own stay
  await hub.api('engines/fake-a/defaults', { method: 'POST', body: {} });
  assert.deepStrictEqual((await options()).start.values, { '--ctx-size': '16384', '--parallel': '4' });
});
