'use strict';
// The Try page's picture settings end to end (spec section 31): the request the window builds from the engine's
// "pictures" block (public/features/media-pictures.js) goes through the shared address, and the fake engine says what
// it carried.
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');
const P = require('../../public/features/media-pictures.js');

test('picture settings reach the engine under its own names, within its limits, without the ones it ignores', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-pictures'] });
  t.after(() => hub.stop());
  const engine = (await hub.api('engines')).engines.find(e => e.id === 'fake-pictures');
  assert.deepStrictEqual(engine.pictures.names, { steps: 'num_inference_steps', guidance: 'guidance_scale' }, 'the window gets the block');
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake-pictures', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  const engineGot = async () => (await (await fetch(`http://127.0.0.1:${instance.port}/debug/body`)).json()).last;

  const { body, skipped } = P.request({ model: instance.alias, prompt: 'a lighthouse', values: { steps: '8', guidance: '3.5', negative: 'blurry', seed: '42', size: '512x512', count: 2 } }, engine);
  assert.deepStrictEqual(skipped, ['negative']);
  const r = await fetch(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).data.length, 2, 'both pictures come back');
  assert.deepStrictEqual(await engineGot(), { model: instance.alias, prompt: 'a lighthouse', response_format: 'b64_json', output_format: 'png', num_inference_steps: 8, guidance_scale: 3.5, seed: 42, size: '512x512', n: 2 });

  // what the engine uses by itself, for the page's boxes; nothing of it is sent
  assert.deepStrictEqual(await hub.api(`pictures/usual?instance=${instance.id}`), { usual: { size: '640x640', steps: 12 }, words: { guidance: 'Set by the fake model' }, offers: {} });
  await assert.rejects(hub.api('pictures/usual?instance=nope'), /no longer running/);
  const plain = P.request({ model: instance.alias, prompt: 'x', values: { steps: '', guidance: '', size: '', count: 1 } }, engine).body; assert.ok(!('size' in plain) && !('num_inference_steps' in plain));
  assert.strictEqual(P.request({ model: 'a', prompt: 'x', values: { size: '640 × 480' } }, engine).body.size, '640x480'); assert.throws(() => P.request({ model: 'a', prompt: 'x', values: { size: 'big' } }, engine), /1024x1024/);
  // a value outside the engine's limits is not sent at all
  assert.throws(() => P.request({ model: instance.alias, prompt: 'x', values: { steps: 80 } }, engine), /Steps must be from 1 to 50 for Fake picture engine \(tests\); it was 80\./);
  assert.throws(() => P.request({ model: instance.alias, prompt: 'x', values: { count: 4 } }, engine), /Pictures must be from 1 to 3/);
});

test('a speech engine\'s own voices reach Text to speech, the first as the default', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake-speech'], env: { FAKE_VOICES: 'serena,aiden' } });
  t.after(() => hub.stop());
  assert.strictEqual((await hub.api('engines')).engines.find(e => e.id === 'fake-speech').voices, true);
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake-speech', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  assert.deepStrictEqual(await hub.api(`media/voices?instance=${instance.id}`), { voices: ['serena', 'aiden'], default: 'serena' });
  assert.deepStrictEqual((await hub.api('media/kinds')).kinds[instance.id], ['speak'], 'a text-to-speech engine lands in Text to speech');
  const r = await fetch(`${hub.base}/v1/audio/speech`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: instance.alias, input: 'hello', voice: 'serena' }) });
  assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /audio\/wav/);
});

test('a chat request that names no model goes to a running model that can chat, not to a picture engine', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake', 'fake-pictures'] });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const start = async engine => { const { instance } = await hub.api('launch', { method: 'POST', body: { engine, model: model.id } });
    await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready'); return instance; };
  const chat = await start('fake'); const pics = await start('fake-pictures');
  const got = async i => (await (await fetch(`http://127.0.0.1:${i.port}/debug/body`)).json()).last;
  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(r.status, 200); await r.text();
  assert.ok((await got(chat)), 'the chat engine got it');
  assert.strictEqual(await got(pics), null, 'the picture engine got nothing');
  // a picture request that names no model still goes to the newest running model, as before
  const p = await fetch(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'x' }) });
  assert.strictEqual(p.status, 200); await p.text();
});
