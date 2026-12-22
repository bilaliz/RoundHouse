'use strict';
// What a setting is when nobody sets it (spec section 42): the words of a help text as engines really write them, the
// plug-in's own entries, which of them wins, and what the window makes of it.
const test = require('node:test');
const assert = require('node:assert');
const { usualOf, annotate } = require('../../lib/usual');
const { withFeatured } = require('../../lib/engines');
const { problem } = require('../../lib/startsettings');
const P = require('../../public/features/settings-list');
const opt = (type, desc, more = {}) => ({ flag: '--x', aliases: [], type, desc, ...more });
const of = (o, ctx) => usualOf(o, { name: 'Engine', ...ctx });
const value = (o, v, from = 'help') => { const u = of(o); assert.deepStrictEqual([u.value, u.from], [v, from], `${o.desc}: ${JSON.stringify(u)}`); };
const words = (o, re, from = 'help') => { const u = of(o); assert.ok(u.value === undefined && u.from === from && re.test(u.text), `${o.desc}: ${JSON.stringify(u)}`); };

test('a plain default is a value', () => {
  value(opt('number', 'the freed memory goes to expert slots. 0 (default): all of it in VRAM. A context of N cells'), '0');
  value(opt('number', 'one more gets a 429 with Retry-After (0 = no limit, the default)'), '0');
  value(opt('number', 'on (default): the pool grows as conversations grow', { words: ['on', 'full'] }), 'on');
  value(opt('enum', 'KV storage: int8 codes, half the VRAM; default fp16', { choices: ['fp16', 'int8'] }), 'fp16');
  value(opt('enum', 'a request may set tfs; off (the default) such a request gets a 400', { choices: ['on', 'off'] }), 'off');
  value(opt('enum', "'auto' (default) uses whatever drafter the checkpoint carries; 'block' pins one", { choices: ['auto', 'block'] }), 'auto');
  value(opt('enum', 'prompt rows: fp4 (the default, as llama.cpp: W4A4 on the FP4 cores) or q8 (W4A8)', { choices: ['fp4', 'q8'] }), 'fp4');
  value(opt('number', 'RNG seed (default: -1, use random seed for -1)'), '-1');
  value(opt('number', 'Context of one conversation, in tokens (default 262,144).'), '262144');
  value(opt('text', 'the address the page listens on (default 127.0.0.1: this PC only)'), '127.0.0.1');
  value(opt('number', '[4      ] number of threads to use during computation'), '4');
  value(opt('number', 'max number of checkpoints (default: 32) [(more info)](https://example.com)'), '32');
});
test('anything that depends on something is words, never a number', () => {
  words(opt('number', "tokens one video may take (default: the model's own budget, else 8192): frames are sampled", { default: '8192' }), /^The model's own budget, else 8,192$/);
  words(opt('text', 'Which backend. Default: ggml_metal on macOS, ggml_cpu elsewhere (BACKEND env var overrides). Example: --x ggml_cuda'), /^ggml_metal on macOS, ggml_cpu elsewhere$/);
  words(opt('number', "Frames. Model default: 33, or 49 for Wan2.2-TI2V.", { default: '33' }), /^33, or 49 for Wan2\.2-TI2V$/);
  words(opt('number', 'a round every N decode windows (default 1 for a server, with or without the peer tier; 4 with the layers split)', { default: '1' }), /^1 for a server/);
  words(opt('number', 'worker count. Auto when not set: every physical core except the one the host loop spins on'), /^Every physical core/);
  words(opt('path', 'Text encoder. Default: same-directory scan. Example: --x a.gguf'), /^Same-directory scan$/);
  words(opt('text', 'How many API server processes to run. Defaults to data_parallel_size if not specified. (default: None)'), /data_parallel_size/);
  words(opt('text', 'Longest prompt in the log. The default of None means unlimited. (default: None)'), /^Unlimited$/);
  words(opt('text', 'Prefill backend. (default: None)'), /^Not set$/);
  words(opt('text', 'Settings of it. (default: AttentionConfig(backend=None, x={}))'), /^The engine's own set of values$/);
  words(opt('number', 'the layers it follows (inclusive; default 1 .. the last)', { default: '1' }), /^1 \.\. the last$/);
  words(opt('number', "default top_k for requests that leave it out, over the model file's: keep the K likeliest"), /^The model's own$/);
});
test('switches: on, off, or in words', () => {
  value(opt('bool', 'one card gets the prefix (off by default); sessions keep theirs', { negate: '--no-x' }), false);
  value(opt('bool', 'hold every tool call to a grammar (on by default; a request with strict gets it either way)', { negate: '--no-x' }), true);
  value(opt('bool', 'Serve metrics. (default: True)', { negate: '--no-x' }), true);
  value({ ...opt('bool', 'Do not serve the page. Default: UI on'), flag: '--no-webui' }, false);
  value(opt('bool', 'print the breakdown'), false, 'kind');
  words(opt('bool', 'Pick the fastest. Enabled by default except at `-O0`. (default: None)', { negate: '--no-x' }), /^On except at -O0$/);
  words(opt('bool', 'Write timestamps', { negate: '--no-x' }), /^Engine does not say$/, 'none');
});
test('what the kind says, and what nobody says', () => {
  words(opt('path', 'file of the picture reader'), /^Not used$/, 'kind'); words({ ...opt('text', 'the key apps send'), flag: '--api-key' }, /^Not used$/, 'kind');
  words(opt('number', 'layers in the CPU'), /^Engine does not say$/, 'none'); assert.strictEqual(usualOf(opt('number', '')).text, 'The engine does not say');
});
test('the model\'s makers, the plug-in and the help, in that order of who knows', () => {
  const temp = { ...opt('number', "default temperature, over the model file's: 0 = greedy"), flag: '--temperature' }; const sampling = { temperature: 0.6 };
  assert.deepStrictEqual(of(temp, { sampling }), { value: '0.6', text: '0.6', from: 'model' });
  assert.strictEqual(of({ ...temp, desc: 'temperature (default: 0.8)' }, { sampling }).value, '0.8', 'this engine does not read the file');
  const usual = { '--x': { value: 20, models: [{ match: 'minimax[-_]?h3', value: 40 }], source: 'https://example.com/a' } };
  assert.deepStrictEqual(of(opt('number', 'steps'), { usual }), { value: '20', text: '20', from: 'plugin', url: 'https://example.com/a' });
  assert.deepStrictEqual(of(opt('number', 'steps'), { usual, model: { name: 'MiniMax-H3 Q4', file: 'C:/m/a.gguf' } }), { value: '40', text: '40', from: 'model', url: 'https://example.com/a' });
  assert.strictEqual(of(opt('number', 'steps (default: 12)'), { usual }).value, '12', 'the installed version says it plainly');
  assert.strictEqual(of(opt('number', 'steps (default: as many as fit)'), { usual }).value, '20', 'a value from the makers before words');
  assert.deepStrictEqual(of(opt('enum', 'mode', { choices: ['a', 'b'] }), { usual: { '--x': { value: 'c', source: 'https://example.com/a' } } }).value, undefined, 'the setting does not take it');
  assert.deepStrictEqual(of({ ...opt('number', 'n'), flag: '--long', aliases: ['--x'] }, { usual }).value, '20', 'by another name of it');
  assert.strictEqual(annotate([opt('number', 'a'), null], null)[0].usual.from, 'none');
});

test('a sourced value of the plug-in fills a text box, and tells the kind of a setting nothing else tells', () => {
  const at = (value, more) => ({ usual: { '--x': { value, source: 'https://example.com/a', ...more } } });
  const both = (o, u) => { const r = of(o, u); return [r.value, r.text]; };
  assert.deepStrictEqual(both(opt('text', 'mode'), at('auto')), ['auto', 'Auto']); assert.deepStrictEqual(both(opt('text', 'mode'), at('auto', { text: 'All free memory' })), ['auto', 'All free memory']);
  assert.deepStrictEqual(both(opt('text', 'n'), at(4096)), ['4096', '4,096']); assert.strictEqual(of(opt('path', 'where'), at('models')).value, 'models');
  assert.strictEqual(of(opt('number', 'n'), at('auto')).value, undefined, 'a number that is not known to take the word');
  assert.deepStrictEqual(both(opt('enum', 'how', { choices: ['default', 'on'] }), at('default')), [undefined, 'The engine\'s own choice'], 'never the bare word');
  assert.deepStrictEqual(both(opt('unknown', 'n'), at(0)), [undefined, '0']); assert.deepStrictEqual(both(opt('unknown', 'n'), at(false)), [undefined, 'Off']);
  const kind = (value, more) => withFeatured({ featured: [{ flag: '--x', label: 'X' }], ...at(value, more) }, [])[0];
  assert.deepStrictEqual([kind(0).type, kind(false).type, kind('32').type, kind('auto').type, kind(null, { text: 'Not used' }).type], ['number', 'bool', 'number', 'unknown', 'unknown']);
  assert.strictEqual(kind(20, { models: [{ match: 'a', value: 'auto' }] }).type, 'unknown', 'a model\'s value of another kind'); assert.strictEqual(kind(0).unconfirmed, true);
  assert.strictEqual(problem(kind(0), '12'), null); assert.strictEqual(problem(kind(false), 'on'), null); assert.strictEqual(annotate([kind(0)], at(0))[0].usual.value, '0');
});
test('what a help says in passing', () => {
  const yarn = "YaRN's knobs; defaults: -1 (auto: 1 for yarn), 1, 32, 1"; const four = ['--ext', '--attn', '--fast', '--slow'].map(flag => ({ ...opt('number', yarn), flag }));
  assert.deepStrictEqual(annotate(four, {}).map(o => o.usual.value), ['-1', '1', '32', '1']); assert.strictEqual(annotate(four, {})[2].desc, yarn);
  assert.ok(annotate(four.slice(1), {}).every(o => o.usual.from === 'none'), 'not as many numbers as settings: no guess');
  value(opt('enum', 'hold every tool call to a grammar (on by default; a request with strict gets it either way)', { choices: ['on', 'off'] }), 'on');
  value(opt('bool', 'Compile it. [default: no-x]', { negate: '--no-x' }), false); value(opt('bool', 'Compile it. [default: x]', { negate: '--no-x' }), true);
  words(opt('text', 'suppress leakage: off (default, exact), auto (redraw only on hits), or ban-cjk (hard ban)'), /^Off$/);
  words(opt('number', 'Timeout in seconds for HTTP requests. Use 0 for the default timeout.'), /^The same as 0$/);
  words(opt('number', 'Default RNG seed when a request omits it (unset = per-request time-derived seed)'), /^Per-request time-derived seed$/);
  words(opt('number', 'a prefill width in rows, adjusted for alignment by default the planner chooses a split for each prompt'), /^The planner chooses a split for each prompt$/);
  words(opt('enum', 'Keeps models in memory. Left alone, it is on below 20 GB of graphics memory.', { choices: ['true', 'false'] }), /^On below 20 GB of graphics memory$/);
  words(opt('text', 'The attention backend. Empty lets SGLang choose.'), /^SGLang chooses$/);
});
test('a sampling setting says "The model\'s own" only when the help or the plug-in does', () => {
  const sampling = { temperature: 0.6, top_k: 20 }; const k = { ...opt('number', 'Pin the default top-k cutoff, 0 = off'), flag: '--top-k' };
  assert.deepStrictEqual(of(k, { sampling }), { text: 'Engine does not say', from: 'none' }); assert.strictEqual(of({ ...k, desc: '' }, { sampling }).from, 'none');
  assert.strictEqual(of(k, { sampling, usual: { '--top-k': { text: 'The model\'s own', source: 'https://example.com/a' } } }).text, 'The model\'s own');
});

test('the window: which choice is the engine\'s own, and what is said under it', () => {
  const o = opt('number', 'n', { usual: { value: '4', text: '4', from: 'help' } }); const sw = { value: true, text: 'On', from: 'help' };
  assert.ok(P.isUsual(o.usual, 4) && P.isUsual(sw, 'on') && P.isUsual(sw, true) && !P.isUsual(sw, 'off') && !P.isUsual(o.usual, '') && !P.isUsual({ text: 'x' }, '4'));
  assert.ok(P.saidBelow(o, { engine: { values: { '--x': 8 } } }, 'start') && P.saidBelow(o, { shared: { '--x': 8 } }, 'model') && P.saidBelow(o, { preset: { values: { '--x': 8 } } }, 'live'));
  assert.ok(!P.saidBelow(o, { engine: { values: { '--x': 8 } } }, 'engine'), 'the sheet that sets them itself'); assert.ok(!P.saidBelow(o, null, 'start'));
  assert.strictEqual(P.usualLine(o, 'Own').text, "Own's default"); assert.strictEqual(P.usualLine({ ...o, usual: { value: '1', text: '1', from: 'model', url: 'https://a' } }, 'Own').text, 'From the model\'s makers');
  assert.strictEqual(P.usualLine({ ...o, usual: undefined }, 'Own'), null); assert.strictEqual(P.usualLine({ type: 'bool' }, 'Own').text, 'Own does not say');
  assert.strictEqual(P.usualLine({ ...o, usual: { text: 'Every physical core except one', from: 'help' } }, 'Own').text, "Own's default: every physical core except one");
  assert.deepStrictEqual(P.withUsual([['1', ''], ['8', 'most']], o.usual, 'Own'), [['1', ''], ['4', "Own's default"], ['8', 'most']]);
});
