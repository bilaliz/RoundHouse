'use strict';
// The four ready-made presets (spec section 40): the memory sum, "Best for this computer", where values come from, and
// how a choice is kept beside the values set by hand.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const F = require('../../public/features/estimate-sum.js');
const fit = require('../../lib/fit');
const SP = require('../../lib/startpresets');
const SS = require('../../lib/startsettings');
const Card = require('../../lib/startpresets/card');
const R = require('../../lib/roles');

const G = F.GB;
// 128 KB of cache per token in full precision: 8K takes 1 GB, 32K 4 GB
const shape = (more = {}) => ({ arch: 'llama', layers: 32, kvLayers: 32, heads: 32, kvHeads: 8, keyLen: 128, valLen: 128, ctxTrain: 131072, ...more });
const model = (gb, more = {}) => ({ id: 'm', name: 'Some Model 8B', category: 'chat', size: gb * G, meta: {}, ...more });
const card = (free, total = 24) => ({ totalMb: total * 1024, freeMb: free * 1024 });
const ram = (free = 48, total = 64) => ({ totalMb: total * 1024, freeMb: free * 1024 });
const opt = (flag, type = 'number', more = {}) => ({ flag, aliases: [], type, desc: '', ...more });
const LLAMA = [opt('--ctx-size', 'number', { aliases: ['-c'] }), opt('--n-gpu-layers'), opt('--parallel'), opt('--threads'), opt('--batch-size', 'number', { default: '2048' }),
  opt('--cache-type-k', 'enum', { choices: ['f16', 'q8_0', 'q4_0'] }), opt('--cache-type-v', 'enum', { choices: ['f16', 'q8_0', 'q4_0'] }), opt('--flash-attn', 'bool'), opt('--temp'), opt('--top-p'),
  opt('--api-key', 'text'), opt('--mmproj', 'path'), opt('--reasoning-budget'), opt('--trust-remote-code', 'bool')];
const VLLM = [opt('--max-model-len'), opt('--gpu-memory-utilization'), opt('--max-num-seqs'), opt('--tensor-parallel-size')];
const E = (presets, more = {}) => ({ id: 'e', name: 'Engine', command: ['{exe}', 'serve'], ...more, ...(presets ? { presets } : {}) });
function make(o = {}) {
  const { m = E(), options = LLAMA, ...rest } = o;
  const b = SP.build({ m, options, resolved: R.resolve(m, options), model: model(8), shape: shape(), cards: [card(22)], ram: ram(), cpu: { real: 8, threads: 16 }, ...rest });
  return Object.fromEntries(b.presets.map(p => [p.id, p]));
}

test('the sum: weights, cache and working memory, against what is free', () => {
  const e = F.compute({ model: model(8), shape: shape(), st: { values: { '--ctx-size': '8192' }, options: LLAMA }, card: card(22), ram: ram() });
  assert.strictEqual(e.kv, G); assert.ok(Math.abs(e.need - 9.8 * G) < 1e6); assert.strictEqual(e.fits, true);
  const q8 = F.compute({ model: model(8), shape: shape(), st: { values: { '-c': '8192', '--cache-type-k': 'q8_0', '--cache-type-v': 'q8_0' }, options: LLAMA }, card: card(22), ram: ram() });
  assert.ok(Math.abs(q8.kv - G * 34 / 64) < 1e6);
  const some = F.compute({ model: model(8), shape: shape(), st: { values: { '--ctx-size': '8192', '--n-gpu-layers': '16' }, options: LLAMA }, card: card(22), ram: ram() });
  assert.strictEqual(some.weights, 4 * G); assert.ok(some.cpuPart > 4 * G);
  assert.strictEqual(F.compute({ model: model(8), shape: shape(), st: { values: {}, options: LLAMA }, card: null, ram: ram() }).kind, 'cpu');
});

test('best: a model that fits easily gets all of its context, in full precision', () => {
  const { best } = make({ model: model(2) });
  assert.strictEqual(best.values['--ctx-size'], '131072'); assert.strictEqual(best.values['--cache-type-k'], 'f16'); assert.strictEqual(best.values['--n-gpu-layers'], '33');
  assert.strictEqual(best.values['--threads'], '8'); assert.strictEqual(best.values['--parallel'], '1');
  assert.match(best.say, /whole model fits.*128K, which is all this model was trained for/); assert.strictEqual(best.memory.fits, true);
});
test('best: one that fits only with a smaller context stays on the card, and says how much is left', () => {
  const { best } = make({ model: model(19.6), options: LLAMA.filter(o => !/cache-type/.test(o.flag)) });
  assert.strictEqual(best.place, 'card'); assert.ok(+best.values['--ctx-size'] < 8192 && +best.values['--ctx-size'] >= 2048, best.values['--ctx-size']);
  assert.strictEqual(best.memory.fits, true); assert.match(best.say, /what the free memory holds/);
});
test('best: 8-bit cache only when that is what reaches 32K, and never 4-bit', () => {
  const { best } = make({ model: model(17) });                   // 22 * .95 - 17 - .8 = 3.1 GB: 25K in full, 46K in 8-bit
  assert.strictEqual(best.values['--cache-type-k'], 'q8_0'); assert.ok(+best.values['--ctx-size'] >= 32768); assert.match(best.say, /8-bit/);
  const { best: full } = make({ model: model(16) });
  assert.strictEqual(full.values['--cache-type-k'], 'f16'); assert.ok(+full.values['--ctx-size'] >= 32768);
  assert.ok(!JSON.stringify(make({ model: model(19.8) }).best.values).includes('q4'));
});
test('best: too big for the card, with and without a way to keep part of it in main memory', () => {
  const layers = make({ model: model(30) }).best;
  assert.strictEqual(layers.place, 'layers'); const n = +layers.values['--n-gpu-layers']; assert.ok(n > 10 && n < 32, String(n)); assert.strictEqual(layers.values['--ctx-size'], '8192'); assert.strictEqual(layers.memory.fits, true); assert.match(layers.say, new RegExp(`${n} of its 32 layers`));
  const auto = make({ model: model(30), m: E({ best: { offload: 'auto' } }) }).best;
  assert.strictEqual(auto.place, 'auto'); assert.ok(!('--n-gpu-layers' in auto.values)); assert.match(auto.say, /fits it itself/); assert.strictEqual(auto.memory.part, true);
  const none = make({ model: model(30), m: E({ best: { offload: 'none' } }) }).best;
  assert.strictEqual(none.place, 'no'); assert.match(none.say, /does not fit.*about 30 GB|does not fit.*of about (1\d|20) GB or less would fit/); assert.strictEqual(none.memory.fits, false);
  assert.strictEqual(make({ model: model(90) }).best.place, 'no', 'larger than the card and the main memory together');
});
test('best: an engine that sets aside a share gets one worked out from what is free', () => {
  const m = E(null, { command: ['{exe}', 'serve'] }); const a = make({ m, options: VLLM, cards: [card(22)] }).best, b = make({ m, options: VLLM, cards: [card(14)] }).best;
  assert.strictEqual(a.values['--gpu-memory-utilization'], '0.87'); assert.strictEqual(b.values['--gpu-memory-utilization'], '0.55');
  assert.ok(+a.values['--max-model-len'] > +b.values['--max-model-len']); assert.strictEqual(a.memory.fits, true); assert.strictEqual(b.memory.fits, true);
  assert.ok(!('--max-num-seqs' in a.values), 'one cache for all requests: its own default stays');
});
test('best: a mixture-of-experts model keeps experts, not whole layers, in main memory', () => {
  const options = [...LLAMA, opt('--n-cpu-moe')];
  const { best } = make({ model: model(40), shape: shape({ experts: 8, expertShare: 0.9 }), options, m: E({ best: { offload: 'experts' } }) });
  assert.strictEqual(best.place, 'experts'); const n = +best.values['--n-cpu-moe']; assert.ok(n > 5 && n <= 32, String(n)); assert.strictEqual(best.values['--n-gpu-layers'], '33'); assert.match(best.say, /experts of \d+ of its 32 layers/); assert.strictEqual(best.memory.fits, true);
});
test('best: two graphics cards', () => {
  const options = [...LLAMA, opt('--split-mode', 'enum', { choices: ['none', 'layer'] })];
  const { best } = make({ model: model(30), options, cards: [card(22), card(22)] });
  assert.strictEqual(best.place, 'card'); assert.match(best.say, /cards, divided over 2/); assert.strictEqual(best.memory.fits, true);
  const v = make({ model: model(30), options: VLLM, cards: [card(22), card(22)] }).best;
  assert.strictEqual(v.values['--tensor-parallel-size'], '2'); assert.strictEqual(v.memory.fits, true);
  assert.ok(!('--tensor-parallel-size' in make({ model: model(8), options: VLLM, cards: [card(22), card(22)] }).best.values), 'one card is enough');
});
test('best: no graphics card, and a Mac whose graphics share the memory', () => {
  const { best, maximum } = make({ cards: [], ram: ram(20, 32) });
  assert.strictEqual(best.place, 'cpu'); assert.strictEqual(best.values['--ctx-size'], '32768'); assert.ok(!('--n-gpu-layers' in best.values)); assert.ok(!('--n-gpu-layers' in maximum.values)); assert.match(best.say, /runs on the processor/);
  const mac = make({ model: model(4), cards: [{ totalMb: 21845, freeMb: 9 * 1024 }], ram: ram(9, 32) }).best;
  assert.strictEqual(mac.place, 'card'); assert.ok(+mac.values['--ctx-size'] >= 28 * 1024); assert.strictEqual(mac.memory.fits, true);
});
test('best: a model whose shape is unknown gets only what can be known, and says so', () => {
  const { best } = make({ shape: null });
  assert.ok(!('--ctx-size' in best.values)); assert.strictEqual(best.values['--threads'], '8'); assert.match(best.say, /cannot read this model's shape/);
  assert.strictEqual(make({ shape: null, model: model(8, { meta: { ctx: 40960 } }) }).best.values['--ctx-size'], '8192');
});
test('best: memory another model uses is not counted on', () => {
  const free = make({ model: model(4) }).best, partly = make({ model: model(4), cards: [card(9)] }).best;
  assert.ok(+partly.values['--ctx-size'] < +free.values['--ctx-size']); assert.strictEqual(partly.memory.fits, true);
});
test('best: a past run that took more than the sum said, and one that ran out of memory', () => {
  const v = { '--ctx-size': '8192' }; const plain = make({ model: model(10) }).best;
  const more = make({ model: model(10), runs: [{ ok: true, oom: false, measured: 14 * G, freeMb: 22000, values: v }] }).best;
  assert.ok(+more.values['--ctx-size'] < +plain.values['--ctx-size']); assert.match(more.say, /Corrected by a past run/);
  const at = +plain.values['--ctx-size'];
  const run = { ok: false, oom: true, measured: null, freeMb: 22 * 1024, values: plain.values };
  const crash = make({ model: model(10), runs: [run] }).best;
  assert.ok(+crash.values['--ctx-size'] <= at * 0.75); assert.match(crash.say, /ran out of memory here/);
  assert.strictEqual(make({ model: model(10), runs: [{ ok: true, oom: false, measured: null, freeMb: 22000, values: plain.values }, run] }).best.values['--ctx-size'], String(at), 'it worked since');
});

test('maximum and minimum: the ends of what engine and model can do', () => {
  const { maximum, minimum } = make({ model: model(20) });
  assert.strictEqual(maximum.values['--ctx-size'], '131072'); assert.strictEqual(maximum.values['--cache-type-v'], 'f16'); assert.strictEqual(maximum.values['--flash-attn'], true); assert.ok(!('--reasoning-budget' in maximum.values));
  assert.match(maximum.memory.text, /Needs about 37 GB; 22 GB is free\. It will probably not start\./);
  assert.deepStrictEqual(minimum.values, { '--ctx-size': '2048', '--parallel': '1', '--cache-type-k': 'q4_0', '--cache-type-v': 'q4_0', '--batch-size': '256' });
  assert.strictEqual(make({ shape: shape({ ctxTrain: 512 }) }).minimum.values['--ctx-size'], '512');
  for (const p of Object.values(make())) for (const f of ['--api-key', '--mmproj', '--trust-remote-code']) assert.ok(!(f in p.values));
});
test('the plug-in adds its own settings, and null leaves one alone', () => {
  const m = E({ maximum: { values: { '--batch-size': { of: 'context', max: 4096 }, '--n-gpu-layers': null } }, best: { values: { '--threads': { of: 'cpu.threads', times: 0.75 } }, offload: 'layers' }, minimum: { values: { '--ctx-size': 4096 } } });
  const p = make({ m });
  assert.strictEqual(p.maximum.values['--batch-size'], '4096'); assert.ok(!('--n-gpu-layers' in p.maximum.values)); assert.strictEqual(p.best.values['--threads'], '12'); assert.strictEqual(p.minimum.values['--ctx-size'], '4096');
});

test('recommended: page over model entry over the model\'s own numbers over the general advice', () => {
  const src = 'https://example.com/docs';
  const m = E({ recommended: { values: { '--temp': 0.1, '--top-p': 0.1, '--batch-size': 512, '--parallel': 2 }, source: src, checked: '2026-12-21', models: [{ match: 'some.model', values: { '--batch-size': 1024, '--parallel': 3 }, source: `${src}/m`, say: 'For this one.' }] }, cardNames: ['engine serve'] });
  const text = '# Hi\n```bash\npip install engine\n$ engine serve org/model --parallel 4 \\\n  --ctx-size 32768 --api-key abc --port 1 --cache-type-k huge --made-up 3 --trust-remote-code\n```\n';
  const { recommended: r } = make({ m, shape: shape({ sampling: { temperature: 0.6, top_p: 0.95 } }), card: { text, url: 'https://huggingface.co/org/model' } });
  assert.deepStrictEqual(r.values, { '--temp': '0.6', '--top-p': '0.95', '--batch-size': '1024', '--parallel': '4', '--ctx-size': '32768' });
  assert.deepStrictEqual([r.from['--parallel'].text, r.from['--parallel'].url], ['From the model\'s page', 'https://huggingface.co/org/model']);
  assert.strictEqual(r.from['--batch-size'].url, `${src}/m`); assert.strictEqual(r.from['--temp'].what, 'model');
  const none = make({ m: E({ recommended: { why: 'Its makers publish none.', checked: '2026-12-21' } }) }).recommended;
  assert.deepStrictEqual(none.values, {}); assert.match(none.say, /publish none/);
  const help = make({ options: [...LLAMA, opt('--n-draft', 'number', { desc: 'Tokens to draft (recommended: 4)' })] }).recommended;
  assert.strictEqual(help.values['--n-draft'], '4'); assert.match(help.from['--n-draft'].text, /own help/);
});
test('a model page is untrusted: only a start command of this engine, and only values it takes', () => {
  const m = { command: ['{exe}', '-m', 'sglang.launch_server'], executable: { candidates: ['~/venv/bin/python'] } };
  const o = [opt('--context-length'), opt('--tp-size'), opt('--mode', 'enum', { choices: ['a', 'b'] })];
  const at = t => Card.advice(`\`\`\`\n${t}\n\`\`\``, { m, options: o, cards: 1 });
  assert.deepStrictEqual(at('python3 -m sglang.launch_server --model x --context-length 4096 --tp-size 8 --mode a'), { '--context-length': '4096', '--mode': 'a' });
  assert.strictEqual(at('vllm serve x --context-length 4096'), null); assert.strictEqual(at('python -m sglang.launch_server --context-length $(rm) --mode zzz'), null);
  assert.strictEqual(Card.advice('python -m sglang.launch_server --context-length 4096', { m, options: o }), null, 'outside a code block');
  const t0 = Date.now(); Card.advice('```\n' + '\\\n'.repeat(200000) + '```', { m, options: o }); Card.advice('```\n' + 'a "'.repeat(150000), { m, options: o }); assert.ok(Date.now() - t0 < 3000);
});
test('for an engine as a whole, what depends on the model is named, not made up', () => {
  const p = make({ model: null, shape: null });
  assert.ok(p.maximum.depends.some(d => d.flag === '--ctx-size')); assert.ok(p.best.depends.some(d => d.flag === '--ctx-size')); assert.ok(!('--ctx-size' in p.best.values)); assert.strictEqual(p.best.memory, null);
});

test('a choice is kept beside the values set by hand, which always win', () => {
  const o = { options: LLAMA }; const resolved = R.resolve(E(), LLAMA); const P = values => ({ values, rules: ['--ctx-size', '-c', '--parallel'] }); const base = { engine: 'e', model: 'm', resolved, o };
  const c = { launches: {}, defaults: { e: { values: { '--temp': '0.5', '--ctx-size': '1000' }, extra: '' } }, loads: { m: { context: 9000 } } };
  SS.keep({ config: c, ...base, values: { '--ctx-size': '8192', '--parallel': '7', '--temp': '0.5' }, at: 1, choice: { id: 'best', shown: { '--ctx-size': '8192', '--parallel': '1' }, rules: P({}).rules } });
  assert.deepStrictEqual(c.launches['e::m'].values, { '--parallel': '7' });
  const now = SS.settle({ config: c, ...base, loads: c.loads.m, preset: P({ '--ctx-size': '4096', '--parallel': '1' }) });
  assert.deepStrictEqual(now.values, { '--temp': '0.5', '--parallel': '7', '--ctx-size': '4096' }, 'worked out again, over the engine\'s and the shared settings'); assert.deepStrictEqual(now.preset, { id: 'best', level: 'model', flags: ['--ctx-size'] });
  // emptied by hand: it stays out
  SS.keep({ config: c, ...base, values: { '--ctx-size': '8192' }, at: 1, choice: { id: 'best', shown: { '--ctx-size': '8192', '--parallel': '1' }, rules: P({}).rules } });
  assert.ok(!('--parallel' in SS.settle({ config: c, ...base, preset: P({ '--ctx-size': '4096', '--parallel': '1' }) }).values));
});
test('a choice for the engine reaches every model on it, under all that was set by hand', () => {
  const o = { options: LLAMA }; const resolved = R.resolve(E(), LLAMA); const base = { engine: 'e', model: 'm', resolved, o }; const preset = { values: { '--ctx-size': '4096', '--parallel': '1' }, rules: ['--ctx-size', '--parallel'] };
  const c = { launches: {}, defaults: {}, loads: {} };
  SS.saveEngine(c, 'e', { values: { '--parallel': '1', '--temp': '0.5' }, preset: 'minimum', shown: { '--parallel': '1' } });
  assert.deepStrictEqual(c.defaults.e, { values: { '--temp': '0.5' }, extra: '', preset: 'minimum' });
  assert.deepStrictEqual(SS.settle({ config: c, ...base, preset }).values, { '--temp': '0.5', '--ctx-size': '4096', '--parallel': '1' });
  assert.strictEqual(SS.settle({ config: c, ...base, loads: { context: 9000 }, preset }).values['--ctx-size'], '9000', 'the model\'s own setting is above the engine\'s preset');
  // a start that only follows the engine's choice leaves no choice of the model's own behind
  SS.keep({ config: c, ...base, values: { '--temp': '0.5', '--ctx-size': '4096', '--parallel': '1' }, at: 1, choice: { id: 'minimum', shown: { '--ctx-size': '4096', '--parallel': '1' }, rules: preset.rules, inherited: true } });
  SS.saveEngine(c, 'e', null); assert.strictEqual(SS.choiceOf(c, 'e', 'm'), null); assert.deepStrictEqual(SS.settle({ config: c, ...base }).values, {});
  // "Your own" on a model holds against the engine's choice
  SS.saveEngine(c, 'e', { preset: 'minimum' }); SS.keep({ config: c, ...base, values: { '--parallel': '2' }, at: 2, choice: { id: null } });
  assert.strictEqual(SS.choiceOf(c, 'e', 'm'), null); assert.deepStrictEqual(SS.choiceOf(c, 'e', 'other'), { id: 'minimum', level: 'engine', left: [] });
});

test('what a GGUF says of its experts and answer settings, and what ships beside a model folder', () => {
  const parts = []; const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); }, u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); }, f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); parts.push(b); }, str = s => { u64(Buffer.byteLength(s)); parts.push(Buffer.from(s)); };
  parts.push(Buffer.from('GGUF')); u32(3); u64(3); u64(5);
  str('general.architecture'); u32(8); str('llama'); str('llama.block_count'); u32(4); u32(2); str('llama.expert_count'); u32(4); u32(8); str('general.sampling.temp'); u32(6); f32(0.6); str('general.sampling.top_k'); u32(5); u32(20);
  for (const [n, at] of [['blk.0.ffn_gate_exps.weight', 0], ['blk.0.attn_q.weight', 900], ['blk.1.x.weight', 1000]]) { str(n); u32(1); u64(10); u32(0); u64(at); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-shape-'));
  try {
    const f = path.join(dir, 'x.gguf'); fs.writeFileSync(f, Buffer.concat(parts)); const s = require('../../lib/features/estimate').shapeOf({ file: f, format: 'gguf' });
    assert.deepStrictEqual(s.sampling, { temperature: 0.6, top_k: 20 }); assert.strictEqual(s.experts, 8); assert.strictEqual(s.expertShare, 0.6);
    fs.writeFileSync(path.join(dir, 'config.json'), '{"num_hidden_layers":2,"num_attention_heads":4,"hidden_size":64}'); fs.writeFileSync(path.join(dir, 'generation_config.json'), '{"temperature":0.7,"top_p":"x"}');
    assert.deepStrictEqual(require('../../lib/features/estimate').shapeOf({ file: dir, format: 'safetensors' }).sampling, { temperature: 0.7 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
