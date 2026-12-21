'use strict';
// "How it answers" end to end (spec section 27): the fake engine says what body it was sent.
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor, freePort } = require('../harness');

test('answer settings reach the engine where the app sent none, through every address', { timeout: 120000 }, async t => {
  const netPort = await freePort();
  const hub = await startHub({ config: { network: { port: netPort, bind: '127.0.0.1' } } });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));

  // the settings: checked, empty means not set
  await assert.rejects(hub.api('answers/all', { method: 'POST', body: { settings: { temperature: 9 } } }), e => e.status === 400 && /Temperature must be from 0 to 5/.test(e.message));
  await assert.rejects(hub.api(`answers/models/${encodeURIComponent(model.id)}`, { method: 'POST', body: { settings: { colour: 'red' } } }), e => e.status === 400);
  await hub.api('answers/all', { method: 'POST', body: { settings: { system: 'Answer briefly.', max_tokens: 12 } } });   // the fake engine writes that many words
  const saved = await hub.api(`answers/models/${encodeURIComponent(model.id)}`, { method: 'POST', body: { settings: { temperature: '0.6', top_k: '', stop: ['###'] } } });
  assert.deepStrictEqual(saved.models[model.id], { temperature: 0.6, stop: ['###'] });
  assert.ok(saved.typical.temperature.length > 2);
  const fresh = await fetch(`${hub.base}/api/answers`);
  assert.strictEqual(fresh.status, 401, 'behind the sign-in');

  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  const engineGot = async () => (await (await fetch(`http://127.0.0.1:${instance.port}/debug/body`)).json()).last;
  const chat = (body, headers = {}, base = hub.base) => fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ model: instance.alias, messages: [{ role: 'user', content: 'hi there' }], ...body }) });

  // filled in where the app said nothing; the header says what, never the prompt
  let r = await chat({}); await r.text();
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), 'temperature=0.6; max_tokens=12; stop=yes; system=yes');
  let got = await engineGot();
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.stop, got.messages[0]], [0.6, 12, ['###'], { role: 'system', content: 'Answer briefly.' }]);
  const inst = (await hub.api('status')).instances.find(i => i.id === instance.id);
  assert.deepStrictEqual(inst.lastDefaults.applied, ['temperature', 'max_tokens', 'stop', 'system']);

  // the app's own values are untouched
  r = await chat({ temperature: 0, max_completion_tokens: 5, stop: [], messages: [{ role: 'system', content: 'Mine.' }, { role: 'user', content: 'x' }] }); await r.text();
  got = await engineGot();
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.max_completion_tokens, got.stop, got.messages.length], [0, undefined, 5, [], 2]);
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), null);

  // the app turns them off; streaming still streams
  r = await chat({ stream: true }, { 'X-RoundHouse-Defaults': 'off' });
  assert.match(r.headers.get('content-type'), /event-stream/); await r.text();
  got = await engineGot();
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.messages.length], [undefined, undefined, 1]);
  assert.strictEqual((await hub.api('status')).instances.find(i => i.id === instance.id).lastDefaults.off, true);

  // embeddings are left alone
  await (await fetch(`${hub.base}/v1/embeddings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: instance.alias, input: 'x' }) })).text();
  assert.deepStrictEqual(await engineGot(), { model: instance.alias, input: 'x' });

  // Anthropic-style: compat's chat body gets the same rules; its own max_tokens stays
  r = await fetch(`${hub.base}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: instance.alias, max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) });
  await r.text();
  got = await engineGot();
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.messages[0].role], [0.6, 100, 'system']);
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), 'temperature=0.6; stop=yes; system=yes');

  // Ollama-style: no num_predict, so the longest reply is filled in too
  r = await fetch(`${hub.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: instance.alias, stream: false, messages: [{ role: 'user', content: 'hi' }], options: { temperature: 0.1 } }) });
  await r.text();
  got = await engineGot();
  assert.deepStrictEqual([got.temperature, got.max_tokens, got.messages[0].content], [0.1, 12, 'Answer briefly.']);
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), 'max_tokens=12; stop=yes; system=yes');
  r = await fetch(`${hub.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RoundHouse-Defaults': 'off' }, body: JSON.stringify({ model: instance.alias, stream: false, messages: [{ role: 'user', content: 'hi' }] }) });
  await r.text();
  assert.strictEqual((await engineGot()).max_tokens, undefined, 'the off header passes through compat');

  // other devices: the network address gets the same settings, and may see the header
  const net = await hub.api('network/enable', { method: 'POST', body: {} });
  const key = net.newKey.key;
  const netBase = `http://127.0.0.1:${netPort}`;
  await waitFor(async () => { try { return (await fetch(`${netBase}/v1/models`, { headers: { Authorization: `Bearer ${key}` } })).ok; } catch { return false; } }, 10000, 'network address');
  r = await chat({}, { Authorization: `Bearer ${key}` }, netBase); await r.text();
  assert.strictEqual(r.headers.get('x-roundhouse-defaults'), 'temperature=0.6; max_tokens=12; stop=yes; system=yes');
  assert.strictEqual(r.headers.get('access-control-expose-headers'), 'X-RoundHouse-Defaults');
  assert.strictEqual((await engineGot()).temperature, 0.6);
});
