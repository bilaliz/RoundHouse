'use strict';
// A plug-in's "voices" (spec section 31): where a speech engine lists its voices, read from the running model's own
// address in the shapes vLLM-Omni and Kokoro-FastAPI answer with.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), path = require('path');
const { voicesOf } = require('../../lib/features/media.js');
const engines = require('../../lib/engines');

const plugin = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
// a stand-in engine answering GET /v1/audio/voices with the given JSON (and its status)
async function engine(answer, status = 200) {
  const s = http.createServer((req, res) => { res.writeHead(req.url === '/v1/audio/voices' ? status : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer)); });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); return s;
}
const ctxFor = m => ({ HOST: '127.0.0.1', manifestOf: () => m });

test('vLLM-Omni: its sorted speaker names, the first as the default', async t => {
  const s = await engine({ voices: ['aiden', 'ryan', 'serena'], uploaded_voices: [{ id: 'mine', name: 'mine' }] }); t.after(() => s.close());
  const got = await voicesOf(ctxFor({ name: 'vLLM-Omni', ...plugin('vllm-omni') }), { engine: 'vllm-omni', kind: 'process', port: s.address().port });
  assert.deepStrictEqual(got, { voices: ['aiden', 'ryan', 'serena'], default: 'aiden' });
});

test('Kokoro-FastAPI: voice objects and its own default; its older plain list of names too', async t => {
  const k = { name: 'Kokoro', ...plugin('kokoro-fastapi-docker') };
  let s = await engine({ voices: [{ id: 'af_alloy', name: 'af_alloy' }, { id: 'af_heart', name: 'af_heart' }], default_voice: 'af_heart' }); t.after(() => s.close());
  assert.deepStrictEqual(await voicesOf(ctxFor(k), { engine: 'kokoro-fastapi-docker', kind: 'service', upstream: { host: '127.0.0.1', port: s.address().port, prefix: '' } }), { voices: ['af_alloy', 'af_heart'], default: 'af_heart' });
  const old = await engine({ voices: ['af_bella', 'am_adam'] }); t.after(() => old.close());
  assert.deepStrictEqual(await voicesOf(ctxFor(k), { engine: 'kokoro-fastapi-docker', kind: 'service', upstream: { host: '127.0.0.1', port: old.address().port, prefix: '' } }), { voices: ['af_bella', 'am_adam'], default: 'af_bella' });
});

test('an engine whose plug-in says nothing keeps the page\'s own suggestions; a refusal is said plainly', async t => {
  assert.strictEqual(await voicesOf(ctxFor({ name: 'X' }), { engine: 'x', port: 1 }), null);
  const s = await engine({ error: { message: 'speech is not configured' } }, 404); t.after(() => s.close());
  await assert.rejects(voicesOf(ctxFor({ name: 'vLLM-Omni', ...plugin('vllm-omni') }), { engine: 'vllm-omni', port: s.address().port }), /vLLM-Omni did not list its voices \(GET \/v1\/audio\/voices answered 404\)/);
});

test('a malformed "voices" marks the plug-in as broken', () => {
  for (const v of [{ http: 'POST /v1/audio/voices' }, { http: 'GET /x', list: 'a b' }, { http: 'GET /x', colour: 1 }, 'GET /x']) {
    assert.throws(() => engines._normalize({ id: 'x', formats: ['gguf'], command: ['{exe}', '-m', '{model}', '--port', '{port}'], voices: v }, 'x.json'), /Its "voices" must be/);
  }
});
