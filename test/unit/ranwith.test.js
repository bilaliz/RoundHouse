'use strict';
// What a published speed says about its settings: closed words and numbers, each from what the engine reported, what it was
// given, or its documented own value, and left out when none of these says it.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const RAN = require('../../lib/ranwith');
const roles = require('../../lib/roles');
const engines = require('../../lib/engines');
const openrepos = require('../../lib/openrepos');

const o = (flag, type, more = {}) => ({ flag, aliases: [], type, desc: '', ...more });
const LLAMA = [o('--ctx-size', 'number', { aliases: ['-c'] }), o('--n-gpu-layers', 'text', { aliases: ['-ngl'] }), o('--batch-size', 'number', { aliases: ['-b'] }), o('--cache-type-k', 'text'), o('--cache-type-v', 'text'),
  o('--flash-attn', 'text', { aliases: ['-fa'] }), o('--model-draft', 'path', { aliases: ['-md'] }), o('--draft-max', 'number'), o('--spec-type', 'text')];
const said = (value, from = 'https://example.org') => ({ value, source: from });
const M = { id: 'llama-cpp', name: 'llama.cpp', usual: { '--ctx-size': said(0), '--batch-size': said(2048), '--cache-type-k': said('f16'), '--cache-type-v': said('f16'), '--flash-attn': said('auto'), '--model-draft': { text: 'Not used', source: 'https://example.org' }, '--spec-type': said('none') } };
const of = (args = [], more = {}, m = M, options = LLAMA) => RAN.settingsOf({ inst: { kind: 'chat', exe: 'C:\\x\\llama-server.exe', args: args.map(String), ...more.inst }, m, options, model: { meta: { layers: 32 } }, cards: 1, parallel: 1, ...more });
const pick = (r, ...k) => k.map(x => r[x]);

test('a value comes from what the engine reports, then what it was given, then its documented own value', () => {
  assert.strictEqual(of(['-c', 40000], { inst: { reported: { context: 9000 }, kind: 'chat', exe: 'x', args: ['-c', '40000'] } }).context, 8192);
  assert.strictEqual(of(['-c', 40000]).context, 32768, 'to the step at or below it'); assert.strictEqual(of(['-c', 1000]).context, undefined, 'below the first step');
  assert.strictEqual(of(['--ctx-size', 8192, '-c=16384']).context, 16384, 'the last one given counts');
  assert.strictEqual(of().context, undefined, '0 is the model\'s own length, which is not a number');
  assert.deepStrictEqual(pick(of(), 'batch', 'cache', 'flash', 'draft', 'layers', 'cards', 'place', 'parallel'), [2048, '16', undefined, 'off', undefined, 1, 'direct', 1]);
  assert.strictEqual(of(['-b', 1000]).batch, undefined, 'a number not on the list is left out');
});
test('layers, cache and flash attention', () => {
  const ranges = { '--n-gpu-layers': { special: { '-1': 'every layer on the graphics card', '-2': 'as many as fit' } } };
  for (const [v, w] of [['all', 'all'], ['-1', 'all'], ['-2', undefined], ['auto', undefined], [99, 'all'], [32, undefined], [28, 'most'], [16, 'half'], [3, 'some'], [0, 'none']]) assert.strictEqual(of(['-ngl', v], {}, { ...M, ranges }).layers, w, String(v));
  assert.strictEqual(of(['-ngl', 99], { cards: 0 }).layers, undefined, 'asked for, but no card held it'); assert.ok(!('cards' in of([], { cards: 0 })));
  assert.strictEqual(of([], { inst: { kind: 'service', exe: 'x', reported: { memory: { gpu: 5, total: 10 } } } }).layers, 'half');
  for (const [k, v, w] of [['q8_0', 'q8_0', '8'], ['q8_0', 'q4_0', 'other'], ['q5_1', 'q5_1', 'other'], ['auto', 'auto', undefined]]) assert.strictEqual(of(['--cache-type-k', k, '--cache-type-v', v]).cache, w, `${k} ${v}`);
  for (const [v, w] of [['bf16', '16'], ['fp8_e4m3', '8'], ['int8', '8'], ['nvfp4', '4'], ['8,8', '8'], ['6,6', 'other'], ['k8v4', 'other'], ['native', undefined], ['true', undefined]]) assert.strictEqual(RAN._test.bits(v), w, v);
  assert.deepStrictEqual([['-fa', 'on'], ['-fa'], ['--flash-attn', 'off'], ['-fa', 'auto']].map(a => of(a).flash), ['on', 'on', 'off', undefined]);
  const kobold = { id: 'koboldcpp', usual: { '--noflashattention': said(false) } }, no = [o('--noflashattention', 'bool')];
  assert.deepStrictEqual([of([], {}, kobold, no).flash, of(['--noflashattention'], {}, kobold, no).flash], ['on', 'off']);
});
test('drafting is named only when it is clear, and "off" only when all of it is off', () => {
  assert.strictEqual(of(['-md', '/private/small.gguf']).draft, 'draft'); assert.ok(!/private/.test(JSON.stringify(of(['-md', '/private/small.gguf']))));
  assert.strictEqual(of(['-md', 'x', '--spec-type', 'none']).draft, undefined, 'two that do not agree');
  assert.deepStrictEqual(['draft-mtp', 'ngram-simple', 'something-new'].map(v => of(['--spec-type', v]).draft), ['mtp', 'ngram', undefined]);
  assert.strictEqual(of(['--draft-max', 4]).draft, undefined, 'something about it was set'); assert.strictEqual(of([], {}, { ...M, usual: {} }).draft, undefined, 'nothing says what it is by itself');
  assert.deepStrictEqual([[], ['--mtp'], ['--ngram', 5]].map(a => of(a, {}, { id: 'x', usual: { '--mtp': said(false), '--ngram': said(0) } }, [o('--mtp', 'bool'), o('--ngram', 'number')]).draft), ['off', 'mtp', 'ngram']);
});
test('nothing is taken for the engine\'s own value when a settings file or another app decided', () => {
  assert.deepStrictEqual(of(['--config', 'mine.yaml', '-b', 512]), { parallel: 1, batch: 512, cards: 1, place: 'direct' });
  assert.deepStrictEqual(of([], { inst: { kind: 'service', attached: true, exe: 'x', values: { '--ctx-size': 8192 }, reported: { context: 4096 } } }), { context: 4096, parallel: 1, cards: 1 });
});
test('where the engine ran', () => {
  const at = (inst, id = 'x') => RAN.placeOf({ kind: 'chat', ...inst }, { id });
  assert.deepStrictEqual([at({ exe: 'C:\\Windows\\System32\\wsl.exe' }), at({ exe: '/usr/bin/docker' }), at({ kind: 'service', exe: 'ollama.exe' }, 'ollama'), at({ kind: 'service', exe: 'x' }, 'localai-docker')], ['wsl', 'docker', undefined, 'docker']);
  assert.strictEqual(at({ exe: 'x', upstream: { host: '192.0.2.4' } }), undefined); assert.ok(RAN.elsewhere({ upstream: { host: '192.0.2.4' } })); assert.ok(!RAN.elsewhere({ upstream: { host: '127.0.0.1' } })); assert.ok(!RAN.elsewhere({}));
});
test('memory and power count only the cards that held the model', () => {
  const g = (a, b, w = 100) => [{ usedMb: a, watts: w }, { usedMb: b, watts: 20 }];
  assert.deepStrictEqual(RAN.measuresOf({ loadMs: 3100.4, readings: [g(5000, 900), g(7000, 900, 300), g(6000, 9000, null)], base: [1000, 900], used: [0] }), { loadMs: 3100, peakMb: 6000, watts: 200 });
  assert.deepStrictEqual(RAN.measuresOf({ loadMs: null, readings: [g(5000, 900)], base: null, used: [0, 1] }), { watts: 120 });
  assert.deepStrictEqual(RAN.measuresOf({ loadMs: 10, readings: [g(5000, 900), []], base: [0, 0], used: [] }), { loadMs: 10 });
});
test('every shipped plug-in gives allowed settings only, and the extra roles stay out of the start sheet', () => {
  const dir = path.join(__dirname, '..', '..', 'engines');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '')); const options = engines.withFeatured(m, (m.options || []).map(x => ({ aliases: [], desc: '', ...x })));
    const s = of([], {}, m, options); assert.deepStrictEqual(RAN.clean(s), s, f);
    for (const id of roles.EXTRA_IDS) assert.ok(!(id in roles.resolve(m, options)), f);
  }
  assert.strictEqual(roles.checkPlugin({ flash: '--fa', mtp: null }), null); assert.match(roles.checkPlugin({ speed: '--x' }), /does not have: speed/);
});
test('a repository is noted as public only when Hugging Face showed it without a sign-in', async t => {
  const hub = require('../../lib/hub'), accounts = require('../../lib/accounts'), real = global.fetch, own = accounts.ownToken; t.after(() => { global.fetch = real; accounts.ownToken = own; });
  let code = 200; global.fetch = async () => new Response('[{"type":"file","path":"a.gguf","size":1}]', { status: code, headers: { 'content-type': 'application/json' } }); const look = (repo, from = 'huggingface') => hub.choices({ formats: ['gguf'] }, from, repo).catch(() => {});
  accounts.ownToken = () => 'hf_x'; await look('unsloth/With-Sign-In'); accounts.ownToken = () => null; await look('unsloth/Open'); await look('unsloth/On-ModelScope', 'modelscope'); code = 401; await look('unsloth/Private');
  assert.deepStrictEqual(['unsloth/With-Sign-In', 'UNSLOTH/open', 'unsloth/On-ModelScope', 'unsloth/Private', 'constructor'].map(openrepos.has), [false, true, false, false, false]);
});
