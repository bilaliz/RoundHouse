'use strict';
// What kind of value each setting takes, read from the saved help texts (spec section 26): a list is a list, a number a
// number, and a setting whose value the help forgets to name is not shown as a switch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { parseHelp } = require('../../lib/helpparse');
const cache = {};
const opt = (id, flag) => (cache[id] = cache[id] || parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'addengine', 'help', `${id}.txt`), 'utf8'))).find(o => o.flag === flag);
const is = (id, rows) => { for (const [flag, type, more = {}] of rows) { const o = opt(id, flag); assert.ok(o, `${id} ${flag}`); assert.strictEqual(o.type, type, `${id} ${flag}`); for (const [k, v] of Object.entries(more)) assert.deepStrictEqual(o[k], v ?? undefined, `${id} ${flag} ${k}`); } };

test('a word or any number: the words are suggestions, not the only choices', () => {
  is('basalt', [['--kv-pool', 'number', { words: ['on', 'full'], choices: null }], ['--expert-cache', 'number', { words: ['auto'] }], ['--gap-warnings', 'number', { words: ['all'] }]]);
  is('flyx', [['--ctx', 'number', { words: ['max'] }]]); is('rustingstrata', [['--kv-host', 'number', { words: ['all'] }]]);
});
test('lists, names and files are not numbers', () => {
  is('basalt', [['--expert-profile', 'path'], ['--exp', 'text'], ['--peer-reserve-mib', 'text'], ['--temperature', 'number']]);
  is('flyx', [['--drafter-file', 'path'], ['--mmproj', 'path'], ['--prefer', 'enum', { choices: ['context', 'quality'] }], ['--top-p', 'number']]);
  is('vllm-wsl', [['--lora-modules', 'text'], ['--enable-log-requests', 'bool', { default: null }]]);
  is('llama-cpp', [['--tensor-split', 'text'], ['--ctx-size', 'number']]);
  is('koboldcpp', [['--contextsize', 'number', { default: '16384' }], ['--lora', 'text']]);
});
test('choices spelled out in the description', () => {
  // in prose: "none, linear (position interpolation) or yarn", "f32, f16, q8_0, or q4_0", "bf16 (the default: …), int8 (…) or …"
  is('basalt', [['--rope-scaling', 'enum', { choices: ['none', 'linear', 'yarn'] }]]);
  is('tensorsharp', [['--kv-cache-dtype', 'enum'], ['--prompt-attention', 'enum'], ['--diffusion-products', 'enum'], ['--video-width', 'number'], ['--video-height', 'number']]);
  is('kinetic', [['--cache-type-k', 'enum', { choices: ['f16', 'q8_0'], default: 'f16' }], ['--device', 'enum', { choices: ['auto', 'cpu', 'cuda', 'vulkan'] }]]);
  is('ignis', [['--model-prefill-dense-activations', 'enum', { choices: ['bf16', 'fp8'], default: 'bf16' }], ['--model-loop-guard', 'enum', { choices: ['off', 'log', 'rewind'] }]]);
  is('pegainfer-wsl', [['--decode-overlap', 'enum', { choices: ['off', 'stream', 'green-ctx'] }]]);
  assert.ok(opt('llama-cpp', '--cache-type-k').choices.includes('q8_0'));
});
test('vLLM: a value named after its own setting, with limits in its text, is a number', () => {
  const o = parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'help', 'vllm-wsl.txt'), 'utf8')).find(x => x.flag === '--video-pruning-rate'); assert.strictEqual(o && o.type, 'number');
});
test('a sentence that goes on with a setting\'s name is text, and an off form belongs to its own setting', () => {
  const all = parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'addengine', 'help', 'tensorsharp.txt'), 'utf8')); assert.ok(!all.some(o => /[,.]$/.test(o.flag)), 'no setting whose name ends in a comma');
  assert.strictEqual(opt('koboldcpp', '--lowvram').negate, undefined); assert.strictEqual(opt('llama-cpp', '--mmproj-auto').negate, '--no-mmproj');
  assert.deepStrictEqual(parseHelp('  --size <tokens|off>  most tokens\n  --at <path|none>  where\n  --ui <bool>  a page').map(o => [o.type, o.words || o.choices]), [['number', ['off']], ['path', undefined], ['enum', ['true', 'false']]]);
});
test('stable-diffusion.cpp: a setting whose value is not named still takes one', () => {
  is('sd-cpp', [['--log-level', 'enum', { default: 'info' }], ['--batched-cfg', 'enum', { choices: ['on', 'off'] }], ['--download-threads', 'number', { default: '8' }], ['--model-dir', 'path'], ['--seed', 'text'],
    ['--color', 'bool'], ['--diffusion-fa', 'bool'], ['--vae-tiling', 'bool'], ['--mmap', 'bool']]);
  assert.ok(opt('sd-cpp', '--sampling-method').choices.includes('euler_a'));
  assert.ok(opt('sd-cpp', '--control-type').words.includes('depth'), 'other words are accepted too: suggestions only');
});
test('one setting with two names, or an on and an off form, is one row', () => {
  assert.deepStrictEqual(opt('tensorsharp', '--n-cpu-moe').aliases, ['-ncmoe']); assert.strictEqual(opt('tensorsharp', '-ncmoe'), undefined);
  is('tensorsharp', [['--spec', 'bool', { negate: '--no-spec' }]]); is('transformers-serve', [['--compile', 'bool', { negate: '--no-compile', default: 'off' }]]);
});

test('vLLM\'s example of writing JSON values is not a setting', () => {
  const p = require('path').join(__dirname, '..', 'fixtures', 'help', 'vllm-wsl.txt');
  assert.deepStrictEqual(parseHelp(require('fs').readFileSync(p, 'utf8')).filter(o => /json-arg/.test(o.flag)), []);
});
