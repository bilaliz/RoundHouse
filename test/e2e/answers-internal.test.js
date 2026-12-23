'use strict';
// "How it answers" (spec section 27) where RoundHouse itself calls the gateway: tests and comparisons send none of a
// model's answer settings; a request sent on to another model (plan B) gets that model's own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor, tinyGguf } = require('../harness');

const ready = (hub, id) => waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === id && i.status === 'ready'), 20000, 'ready');
const bodyAt = async port => (await (await fetch(`http://127.0.0.1:${port}/debug/body`)).json()).last;

test('a test run and a comparison are sent none of the model\'s answer settings', { timeout: 120000 }, async t => {
  const hub = await startHub({ env: { FAKE_REPLY: 'Answer: B' } });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  await hub.api(`answers/models/${encodeURIComponent(model.id)}`, { method: 'POST', body: { settings: { system: 'Talk like a pirate.', stop: ['B'], temperature: 1.5, max_tokens: 3 } } });
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await ready(hub, instance.id);

  // a comparison on the running model: its own prompt, length and temperature only
  const { run } = await hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: model.id, engine: 'fake' }], prompt: 'short' } });
  await waitFor(async () => { const r = (await hub.api(`compare/runs/${run.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the comparison');
  let got = await bodyAt(instance.port);
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.stop, got.messages.length], [0, 16384, undefined, 1]);
  assert.strictEqual((await hub.api('status')).instances.find(i => i.id === instance.id).lastDefaults.off, true);

  // a test run: the request exactly as its details say
  const { run: ev } = await hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id }], suites: [{ id: 'knowledge', n: 2 }], seed: 3 } });
  const done = await waitFor(async () => { const r = (await hub.api(`evals/runs/${ev.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the test run');
  assert.strictEqual(done.state, 'done');
  got = await bodyAt(instance.port);
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.stop, got.messages.some(m => /pirate/.test(m.content))], [0, 16384, undefined, false]);
  const d = await hub.api('evals/suites/knowledge?seed=1');
  assert.strictEqual(d.sent.answerSettings, 'A model\'s own answer settings (How it answers) are not applied during tests: only what is shown here is sent.');
});

test('plan B works the settings out again for the model it sends the request to', { timeout: 120000 }, async t => {
  const hub = await startHub({});
  t.after(() => hub.stop());
  tinyGguf(path.join(hub.dir, 'models', 'second-test-Q4_K_M.gguf'), 'Second Test Model');
  const lib = await hub.api('library/rescan', { method: 'POST' });
  const one = lib.models.find(m => /tiny-test/i.test(m.name)), two = lib.models.find(m => /second-test/i.test(m.name));
  assert.ok(one && two, 'two models');
  await hub.api(`answers/models/${encodeURIComponent(one.id)}`, { method: 'POST', body: { settings: { temperature: 0.1 } } });
  await hub.api(`answers/models/${encodeURIComponent(two.id)}`, { method: 'POST', body: { settings: { temperature: 0.9, system: 'You are the second.' } } });
  const a = (await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: one.id } })).instance;
  const b = (await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: two.id } })).instance;
  await ready(hub, a.id); await ready(hub, b.id);
  await hub.api('presets/aliases', { method: 'POST', body: { name: 'either', targets: [{ kind: 'model', id: one.id }, { kind: 'model', id: two.id }] } });

  await fetch(`http://127.0.0.1:${a.port}/debug/fail-next`);
  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'either', messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(r.status, 200, await r.clone().text());
  await r.text();
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), 'temperature=0.9; system=yes', 'the second model\'s settings, named');
  const first = await bodyAt(a.port), second = await bodyAt(b.port);
  assert.strictEqual(first.temperature, 0.1, 'the first was sent its own');
  assert.deepStrictEqual([second.temperature, second.messages[0]], [0.9, { role: 'system', content: 'You are the second.' }]);
  assert.strictEqual(second.messages.length, 2, 'nothing of the first model\'s settings is left in it');
});
