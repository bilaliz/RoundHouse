'use strict';
// What a shared result says (public/features/share-core.js): the figures of the page, and nothing private.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../../public/features/share-core');

const machine = { gpus: [{ name: 'NVIDIA GeForce RTX 3060', totalMb: 12288 }], ramMb: 32768 };
const pair = (engine, engineName, tps, more = {}) => ({ engine, engineName, model: 'm', modelName: 'Aurora-8B-Q4_K_M', format: 'gguf', state: 'done', values: {}, loadMs: 4100, vramDeltaMb: 6144, timed: { tps, ttftMs: 80, totalMs: 3000, tokens: 2210 }, ...more });
const compared = (more = {}) => ({ prompt: { id: 'story', text: 'Write a story.' }, machine, maxTokens: null, pairs: [pair('kobold', 'KoboldCpp', 52.3), pair('llama', 'llama.cpp', 64.4, { engineVersion: 'b9120', values: { '--ctx-size': '32768', '--model-path': 'C:\\Users\\you\\x.gguf', '--api-key': 'sk-secret', '-ngl': '99' } }), { ...pair('x', 'vLLM', 0), state: 'failed', timed: undefined, error: 'C:\\Users\\you\\vllm crashed' }], ...more });

test('a comparison becomes a title, a table with the fastest first, and a question', () => {
  const r = K.ofCompare(compared()), post = K.longPost(r, true);
  assert.strictEqual(K.titleOf(r, true), 'Aurora-8B-Q4_K_M: llama.cpp 64.4, KoboldCpp 52.3 tokens/s (RTX 3060)');
  assert.ok(post.indexOf('| llama.cpp b9120 | 64.4 | 80 ms | 4.1 s | 6 GB | 2,210 |') < post.indexOf('| KoboldCpp | 52.3 |') && post.includes('| llama.cpp b9120 | 64.4 |'), post);
  assert.match(post, /\n\| :-- \| --: \| --: \|/, 'words at the left, figures at the right');
  const other = K.ofCompare(compared({ maxTokens: 300, pairs: [pair('llama', 'llama.cpp', 64.4, { reused: true, vramDeltaMb: null }), pair('v', 'vLLM', 30, { reused: true, vramDeltaMb: null, modelName: 'Cedar-14B', format: 'safetensors' })] }));
  assert.strictEqual(K.titleOf(other, false), 'Aurora-8B-Q4_K_M on llama.cpp 64.4, Cedar-14B (SAFETENSORS) on vLLM 30 tokens/s');
  assert.match(K.longPost(other, true), /\| Engine \| Model \| Tokens\/s \| First token \| Tokens written \|\n\| :-- \| :-- \| --: /, 'a column with no figure is left out'); assert.match(K.longPost(other, true), /Longest answer allowed:\*\* 300 tokens/);
  assert.match(post, /\*\*Hardware:\*\* NVIDIA GeForce RTX 3060 \(12 GB\), 32 GB memory/);
  assert.match(post, /\*\*Main settings:\*\* llama\.cpp: context 32,768, GPU layers 99/); assert.match(post, /\*\*Did not finish:\*\* vLLM/);
  assert.match(post, /\?\n\nMeasured with RoundHouse: https:\/\/github\.com\/bilaliz\/RoundHouse$/);
});

test('nothing private is in a post: paths, keys, error texts, a prompt of one\'s own', () => {
  const r = K.ofCompare(compared({ prompt: { id: 'custom', text: 'My medical letter' } })), all = [K.titleOf(r, true), K.longPost(r, true), K.shortPost(r, true)].join('\n');
  assert.doesNotMatch(all, /Users|sk-secret|api-key|crashed|medical/); assert.match(all, /one of my own/);
  assert.strictEqual(K.settingsOf(['-m', '{model}', '-c', '8192', '--api-key', 'abc', '--flash-attn', '--mmproj', 'D:\\models\\p.gguf', '--threads=8', '--host', '127.0.0.1']), 'context 8,192, flash attention, threads 8');
  assert.strictEqual(K.settingsOf({ '--ctx-size': '/home/you/secret', '-t': '8' }), 'threads 8', 'a known setting with an odd value is left out too');
});

test('the computer can be taken out and put back without touching what the person wrote', () => {
  const r = K.ofCompare(compared()), was = { title: `Hello, ${K.titleOf(r, true)}`, text: `My own first line.\n\n${K.longPost(r, true)}` };
  const off = K.withMachine(r, false, was); assert.doesNotMatch(off.title + off.text, /3060|32 GB memory|Hardware/); assert.match(off.text, /^My own first line\./);
  const on = K.withMachine(r, true, off); assert.strictEqual(on.title, was.title); assert.strictEqual(on.text, was.text);
  const older = K.ofCompare(compared({ machine: undefined })); assert.doesNotMatch(K.longPost(older, true), /Hardware/, 'a result that did not note it claims nothing');
});

test('a test run says how many questions, whose they are, and never calls a speed a score', () => {
  const meta = { math: { name: 'Maths' }, speed: { name: 'Speed', speed: true }, 'ds:gsm8k': { name: 'GSM8K' } };
  const m = (modelName, rate, tg) => ({ modelName, engineName: 'llama.cpp', engine: 'l', overall: rate, scores: { math: { rate, n: 40 }, speed: { pp: 900, tg } } });
  const run = { suites: [{ id: 'math', n: 40 }, { id: 'speed', n: 6 }], models: [m('Small', 0.5, 90), m('Big', 0.9, 30)], temperature: 0, seed: 7, maxTokens: null, machine };
  let post = K.longPost(K.ofTests(run, meta), true);
  assert.ok(post.indexOf('| Big | llama.cpp | 90% | 900 | 30 |') > 0 && post.indexOf('| Big |') < post.indexOf('| Small |'), post); assert.match(post, /same 40 questions/); assert.match(post, /not official benchmark scores/);
  const speedOnly = { ...run, suites: [{ id: 'speed', n: 6 }], models: run.models.map(x => ({ ...x, overall: null, scores: { speed: x.scores.speed } })) };
  const s = K.ofTests(speedOnly, meta); assert.match(s.title, /^Small 90, Big 30 tokens\/s$/); assert.doesNotMatch(K.longPost(s, true), /Score|%|questions/);
  assert.strictEqual(K.ofTests({ ...run, models: [{ modelName: 'x', scores: {} }] }, meta), null, 'nothing scored, nothing to share');
});

test('runs of one engine are told apart by their settings', () => {
  const run = (tps, ctx) => ({ modelName: 'Aurora', engine: 'l', engineName: 'llama.cpp', settings: ['-m', '{model}', '-c', ctx], tps, firstMs: 90, promptTps: 800, loadMs: 3000, vramMb: 5000, gpu: 'NVIDIA GeForce RTX 3060', vramTotalMb: 12288 });
  const r = K.ofRuns([run(40, '131072'), run(60, '8192')]);
  assert.deepStrictEqual(r.bars.rows.map(x => x.label), ['llama.cpp, context 8,192', 'llama.cpp, context 131,072']); assert.match(K.longPost(r, true), /RTX 3060 \(12 GB\)/);
  const unknown = K.ofRuns([{ ...run(40), settings: ['--odd', '1'] }, { ...run(30), settings: ['--odd', '2'] }]);   // neither may be called the engine's defaults
  assert.deepStrictEqual(unknown.bars.rows.map(x => x.label), ['llama.cpp', 'llama.cpp (2)']); assert.doesNotMatch(K.longPost(unknown, true), /default|Main settings/);
  assert.strictEqual(K.ofRuns([{ ...run(1, '1'), tps: null }]), null);
});

test('links: the right community, the whole post when it fits, and only the title when it does not', () => {
  assert.deepStrictEqual(['LocalLLaMA', 'r/ollama', '/r/ollama/', 'https://www.reddit.com/r/ollama/top', 'no such place', '', '../x'].map(K.subOf), ['LocalLLaMA', 'ollama', 'ollama', 'ollama', null, null, null]);
  const u = new URL(K.redditLink('LocalLLaMA', 'A & B', 'x | y\n#1')); assert.strictEqual(u.origin + u.pathname, 'https://www.reddit.com/r/LocalLLaMA/submit'); assert.deepStrictEqual([u.searchParams.get('title'), u.searchParams.get('text')], ['A & B', 'x | y\n#1']);
  assert.ok(!K.redditLink('', 'T', 'x'.repeat(9000)).includes('text=')); assert.match(K.redditLink('', 'T', 'x'), /^https:\/\/www\.reddit\.com\/submit\?/);
  const many = { ...K.ofCompare(compared()), short: Array.from({ length: 12 }, (_, i) => `Engine number ${i} with a long name: ${i} tokens/s`) };
  for (const r of [K.ofCompare(compared()), many]) for (const s of K.SITES) assert.ok(K.lengthOn(s, K.shortPost(r, true)) <= s.most, `${s.name}: ${K.shortPost(r, true)}`);
  assert.match(K.shortPost(many, true), /and \d+ more/);
});
