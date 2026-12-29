'use strict';
// The kinds an engine and a model are listed under (public/features/kinds.js, spec section 44): every one it can do, and no other.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const K = require('../../public/features/kinds.js');
const { scan } = require('../../lib/models');

const DIR = path.join(__dirname, '..', '..', 'engines');
const shipped = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const kinds = id => K.engineKinds(shipped.find(m => m.id === id));

test('an engine: its "does", else its "tasks", else chat', () => {
  assert.deepStrictEqual(K.engineKinds({}), ['chat']);
  assert.deepStrictEqual(K.engineKinds({ tasks: ['feature-extraction', 'text-generation'] }), ['chat', 'embeddings'], 'in the order of the buttons');
  assert.deepStrictEqual(K.engineKinds({ tasks: ['text-to-image'], does: { video: 'https://example.com/a' } }), ['video'], '"does" is the whole answer');
  assert.deepStrictEqual(K.engineKinds({ tasks: ['something-new'] }), ['chat']);
  assert.deepStrictEqual(K.engineNotes({ does: { chat: 'https://example.com/a', live: { source: 'https://example.com/b', note: 'Not tried.' } } }), { live: 'Not tried.' });
});

test('"does" is checked: known kinds, each with the page that shows it', () => {
  assert.strictEqual(K.check({ chat: 'https://example.com/a', sees: { source: 'https://example.com/b' } }), null);
  for (const bad of [null, [], {}, 'chat', { chat: true }, { chat: 'yes' }, { chat: 'http://example.com' }, { sees: { note: 'x' } }, { sees: { source: 'https://example.com', note: '' } }, { sees: { source: 'https://example.com', more: 1 } }]) assert.ok(K.check(bad), JSON.stringify(bad));
  assert.match(K.check({ dances: 'https://example.com' }), /"dances", which is not a kind.*live/);
});

test('the shipped engines: each "does" is right, and one for several kinds of model says where each is shown', () => {
  for (const m of shipped) {
    if (m.does != null) assert.strictEqual(K.check(m.does), null, m.id);
    const one = Array.isArray(m.tasks) && !m.tasks.some(t => /^(text-generation|image-text-to-text|any-to-any)$/.test(t));
    assert.ok(m.does || one, `${m.id} needs "does": the kinds it can do, each with its source`);
  }
  assert.deepStrictEqual(kinds('sophon-wsl'), ['live'], 'only a conversation: it is not for typing to');
  for (const id of ['vllm-omni', 'vllm-omni-wsl', 'vllm-omni-docker']) assert.ok(['live', 'pictures', 'video', 'tts'].every(k => kinds(id).includes(k)), id);
  for (const k of ['chat', 'sees', 'hears']) assert.ok(kinds('llama-cpp').includes(k), k);
  assert.ok(kinds('llama-cpp').includes('live'), 'in turns, with a model that speaks');
  assert.deepStrictEqual(kinds('whisper-cpp'), ['stt']); assert.deepStrictEqual(kinds('kokoro-fastapi-docker'), ['tts']); assert.deepStrictEqual(kinds('ace-step'), ['music']);
  assert.deepStrictEqual(kinds('sd-cpp'), ['pictures'], 'the plug-in cannot start its video models');
  assert.deepStrictEqual(kinds('mineru'), ['documents']); assert.deepStrictEqual(kinds('tei'), ['embeddings']);
  for (const k of K.IDS) assert.ok(shipped.some(m => K.engineKinds(m).includes(k)), `no engine does ${k}`);
});

const m = (name, more = {}) => ({ name, format: 'safetensors', category: 'chat', meta: {}, ...more });
test('a model: from its card, its files, its architecture and its name', () => {
  const is = (model, want, why, reader) => assert.deepStrictEqual(K.modelKinds(model, reader), want, why || model.name);
  is(m('Qwen3-8B'), ['chat']);
  is(m('Qwen2.5-VL-7B', { meta: { sees: true } }), ['chat', 'sees']);
  is(m('gemma-4-E2B', { format: 'gguf' }), ['chat', 'sees', 'hears'], 'through its reader file', { sees: true, hears: true });
  is(m('LFM3-Omni-2B', { format: 'gguf' }), ['chat', 'sees', 'hears', 'live'], 'its reader file speaks too', { sees: true, hears: true, speaks: true });
  is(m('Qwen3-Omni-30B', { meta: { arch: 'qwen3_omni_moe', sees: true, hears: true } }), ['chat', 'sees', 'hears'], 'it takes turns');
  is(m('Haru-4B', { meta: { arch: 'haru' } }), ['chat', 'live']); is(m('Fish', { meta: { arch: 'fish_qwen3_omni' } }), ['chat'], 'it reads aloud');
  is(m('MiniCPM-o-4_5', { meta: { arch: 'minicpmo' } }), ['chat', 'hears', 'live']);
  is(m('MiniCPM-OCR', { meta: { arch: 'minicpmocr', sees: true } }), ['chat', 'sees', 'documents'], 'an "o" that begins "ocr" is not the talking one');
  is(m('mmproj-F16', { category: 'projector' }), [], 'an add-on for another model');
  is(m('bge-m3', { category: 'embedding' }), ['embeddings']); is(m('e5-large'), ['embeddings']);
  is(m('ggml-large-v3', { format: 'bin', category: 'speech' }), ['stt']);
  is(m('Qwen3-TTS', { meta: { task: 'text-to-speech' } }), ['tts']);
  is(m('Z-Image-Turbo', { format: 'diffusers', category: 'media' }), ['pictures']); is(m('Qwen Image 2.1', { format: 'lmstudio' }), ['pictures']); is(m('Wan2.2-T2V', { category: 'media' }), ['video']);
  is(m('musicgen-small', { category: 'media', meta: { task: 'text-to-audio' } }), ['music']);
});

test('the library reads which models see and hear from their own files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-kinds-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = (name, cfg) => { fs.mkdirSync(path.join(dir, name)); fs.writeFileSync(path.join(dir, name, 'config.json'), JSON.stringify(cfg)); fs.writeFileSync(path.join(dir, name, 'model.safetensors'), 'x'); };
  folder('Plain-7B', { model_type: 'llama' }); folder('Seer-7B', { model_type: 'x', vision_config: {} }); folder('Omni-7B', { model_type: 'x', thinker_config: { vision_config: {}, audio_config: {} } });
  const gguf = (name, kv) => { const p = []; const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); p.push(b); }, u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); p.push(b); }, str = s => { u64(s.length); p.push(Buffer.from(s)); };
    p.push(Buffer.from('GGUF')); u32(3); u64(0); u64(Object.keys(kv).length); for (const [k, v] of Object.entries(kv)) { str(k); if (typeof v === 'boolean') { u32(7); p.push(Buffer.from([+v])); } else if (typeof v === 'number') { u32(4); u32(v); } else { u32(8); str(v); } } p.push(Buffer.alloc(64)); fs.writeFileSync(path.join(dir, name), Buffer.concat(p)); };
  gguf('mmproj-ears.gguf', { 'general.architecture': 'clip', 'clip.has_vision_encoder': false, 'clip.has_audio_encoder': true });
  gguf('mmproj-voice.gguf', { 'general.architecture': 'clip', 'clip.has_audio_encoder': true, 'clip.has_gen_audio_encoder': true }); gguf('mmproj-reads-aloud.gguf', { 'general.architecture': 'clip', 'clip.has_gen_audio_encoder': true, 'clip.gen.audio.block_count': 3 });
  gguf('inside.gguf', { 'general.architecture': 'gemma3', 'gemma3.block_count': 26, 'gemma3.vision.block_count': 27 });
  const cache = {}, lib = scan([dir], ['gguf', 'safetensors'], cache).models, meta = n => lib.find(x => x.name === n).meta;
  assert.deepStrictEqual([meta('Plain-7B').sees, meta('Seer-7B').sees, meta('Seer-7B').hears, meta('Omni-7B').sees, meta('Omni-7B').hears], [undefined, true, undefined, true, true]);
  assert.deepStrictEqual([meta('mmproj-ears').sees, meta('mmproj-ears').hears, meta('inside').sees], [false, true, true]);
  assert.deepStrictEqual([meta('mmproj-voice').hears, meta('mmproj-voice').speaks, meta('mmproj-reads-aloud').hears, meta('mmproj-reads-aloud').speaks], [true, true, undefined, true]);
  // what an older version kept about a file did not say it: it is read again
  const old = Object.fromEntries(Object.entries(cache).map(([k]) => [k.replace(/\|3$/, ''), { arch: 'clip' }]));
  assert.strictEqual(scan([dir], ['gguf'], old).models.find(x => x.name === 'mmproj-ears').meta.hears, true);
});
