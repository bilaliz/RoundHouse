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
  is('basalt', [['--expert-profile', 'path'], ['--rope-scaling', 'text'], ['--exp', 'text'], ['--peer-reserve-mib', 'text'], ['--temperature', 'number']]);
  is('flyx', [['--drafter-file', 'path'], ['--mmproj', 'path'], ['--prefer', 'enum', { choices: ['context', 'quality'] }], ['--top-p', 'number']]);
  is('vllm-wsl', [['--lora-modules', 'text'], ['--enable-log-requests', 'bool', { default: null }]]);
  is('llama-cpp', [['--tensor-split', 'text'], ['--ctx-size', 'number']]);
  is('koboldcpp', [['--contextsize', 'number', { default: '16384' }], ['--lora', 'text']]);
});
test('choices spelled out in the description', () => {
  is('kinetic', [['--cache-type-k', 'enum', { choices: ['f16', 'q8_0'], default: 'f16' }], ['--device', 'enum', { choices: ['auto', 'cpu', 'cuda', 'vulkan'] }]]);
  is('ignis', [['--model-prefill-dense-activations', 'enum', { choices: ['bf16', 'fp8'], default: 'bf16' }], ['--model-loop-guard', 'enum', { choices: ['off', 'log', 'rewind'] }]]);
  is('pegainfer-wsl', [['--decode-overlap', 'enum', { choices: ['off', 'stream', 'green-ctx'] }]]);
  assert.ok(opt('llama-cpp', '--cache-type-k').choices.includes('q8_0'));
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
