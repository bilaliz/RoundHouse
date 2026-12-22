'use strict';
// The plug-in field "presets" (spec section 40): its check, and the test that every shipped engine has it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const F = require('../../lib/startpresets/field');

const good = () => ({
  recommended: { values: { '--batch-size': 4 }, source: 'https://example.com/docs', checked: '2026-12-21', say: 'Its guide starts from these.' },
  maximum: { values: { '--n-seq': { of: 'cpu.cores', times: 2, min: 1, max: 64 }, '--gpu-layers': null } },
  minimum: { values: { '--batch-size': 1 }, say: 'One at a time.' },
  best: { values: { '--fast': true }, offload: 'auto', reserve: 'none' },
});

test('a well written field passes, and so does one where the makers publish nothing', () => {
  assert.strictEqual(F.check(good()), null);
  assert.strictEqual(F.check({ ...good(), recommended: { why: 'Its makers publish no recommended settings, so this is their defaults.', checked: '2026-12-21' } }), null);
  assert.strictEqual(F.check({ best: { offload: 'none' } }), null);
});

test('each mistake is explained in plain words', () => {
  const said = (change, m) => { const p = good(); change(p); return F.check(p, m); };
  assert.match(F.check([]), /must be an object/);
  assert.match(said(p => { p.fastest = {}; }), /"fastest", which is not a preset/);
  assert.match(said(p => { delete p.recommended.source; }), /needs "source"/);
  assert.match(said(p => { p.recommended.source = 'http://example.com'; }), /https/);
  assert.match(said(p => { delete p.recommended.checked; }), /needs "checked"/);
  assert.match(said(p => { p.recommended.why = 'None.'; }), /either "values".*or "why"/);
  assert.match(said(p => { p.best.offload = 'magic'; }), /"offload" must be one of auto, layers, experts, none/);
  assert.match(said(p => { p.best.reserve = true; }), /"reserve"/);
  assert.match(said(p => { p.maximum.values['--x'] = { of: 'moon' }; }), /must be one of model\.context/);
  assert.match(said(p => { p.maximum.values['--x'] = { of: 'context', plus: 2 }; }), /"plus"/);
  assert.match(said(p => { p.maximum.values['--x'] = { of: 'context', min: 9, max: 2 }; }), /"min" above its "max"/);
  assert.match(said(p => { p.maximum.values['--x'] = [1]; }), /must be a text, a number/);
  assert.match(said(p => { p.maximum.values['x y'] = 1; }), /one of the engine's own settings/);
  assert.match(said(p => { p.minimum.source = 'https://example.com'; }), /"source", which RoundHouse does not know/);
  assert.match(said(() => {}, { managed: ['--batch-size'] }), /fills in itself/);
});

test('no preset may set an address, a key, a log, a file, code that comes with a model, or what its makers call unsafe', () => {
  for (const flag of ['--host', '--port', '--api-key', '--ssl-keyfile', '--hf-token', '--alias', '--served-model-name', '--log-level', '--verbose', '--enable-metrics', '--chat-template-file', '--download-dir', '--trust-remote-code', '--allowed-origins', '--cors', '--accept-license', '--log-file']) assert.ok(F.forbidden(flag), flag);
  for (const flag of ['--ctx-size', '--batch-size', '--flash-attn', '--max-tokens', '--cont-batching', '--tensor-parallel-size', '--n-cpu-moe', '--mlock', '--enable-prefix-caching', '--top-k', '--max-num-batched-tokens', '--spec-type', '--reasoning-budget', '--fit', '--dtype', '--logits-all']) assert.strictEqual(F.forbidden(flag), null, flag);
  assert.match(F.forbidden('--fast', { flag: '--fast', type: 'bool', desc: 'Go faster (experimental)' }), /experimental/);
  assert.match(F.forbidden('--thing', { flag: '--thing', type: 'path', desc: '' }), /file/);
  const p = good(); p.maximum.values['--trust-remote-code'] = true; assert.match(F.check(p), /never sets something that lowers security/);
});

test('values are held against the engine\'s own list of settings', () => {
  const options = [{ flag: '--batch-size', type: 'number' }, { flag: '--n-seq', aliases: ['-ns'], type: 'number' }, { flag: '--gpu-layers', type: 'number' }, { flag: '--fast', type: 'bool' }, { flag: '--kind', type: 'enum', choices: ['a', 'b'] }];
  assert.deepStrictEqual(F.against(good(), options), []);
  assert.match(F.against({ best: { values: { '--kind': 'c' } } }, options)[0], /takes one of a, b/);
  assert.match(F.against({ best: { values: { '--other': 1 } } }, options)[0], /does not have/);
  assert.deepStrictEqual(F.against({ best: { values: { '--other': null } } }, options), [], '"leave it alone" needs no such setting');
  assert.match(F.against({ best: { values: { '--fast': { of: 'context' } } } }, options)[0], /does not take/);
});

test('advice for one model: the entry whose pattern and card fit, and a pattern that could take long is refused', () => {
  const entry = (match, more = {}) => ({ match, values: { '--batch-size': 2 }, source: 'https://example.com/m', say: 'For this one.', ...more });
  const p = { recommended: { why: 'No general advice.', checked: '2026-12-21', models: [entry('qwen3\\.?6.*35b', { card: { max: 16 } }), entry('qwen3\\.?6.*35b', { card: { min: 16 }, say: 'Large card.' }), entry('^gemma')] }, cardNames: ['vllm serve', 'python -m sglang.launch_server'] };
  assert.strictEqual(F.check(p), null);
  assert.strictEqual(F.entryFor(p, { name: 'Qwen3.6 35B A3B' }, 24).say, 'Large card.');
  assert.strictEqual(F.entryFor(p, { name: 'x', repo: 'Qwen/Qwen36-35B' }, 8), p.recommended.models[0]);
  assert.strictEqual(F.entryFor(p, { name: 'Qwen3.6 35B' }, null), null);
  assert.strictEqual(F.entryFor(p, { name: 'Llama' }, 24), null);
  for (const bad of ['(a+)+', '(a|a)*', '((a|b))+', '(a*){9}', '(?=a)b', '(a)\\1', 'Qwen', '(', 'a'.repeat(121), 'a*b*c*d*e*f*', 'a{900}', '([^x]*y)+']) assert.ok(F.badPattern(bad), bad);
  for (const ok of ['qwen3(?:\\.6)?.*35b', '[a-z0-9]+-70b', '(llama|qwen)-3', '(?:-gguf)?$', '\\d{1,3}b', '[(+*]+x']) assert.strictEqual(F.badPattern(ok), null, ok);
  assert.match(F.check({ recommended: { ...p.recommended, models: [entry('a', { source: undefined })] } }), /entry 1 of "models" needs "source"/);
  assert.match(F.check({ recommended: { ...p.recommended, models: [entry('a', { values: { '--api-key': 'x' } })] } }), /never sets a key/);
  assert.match(F.check({ cardNames: ['$(rm)'] }), /"cardNames"/);
  assert.match(F.against(p, [{ flag: '--batch-size', type: 'bool' }])[0], /models 1/);
});

// ---- the shipped plug-ins ----
// PENDING until the branches that fill the field in are joined: then set this to false, and an engine without the field
// fails the test. Until then the engines still without it are listed in the test's output.
const PENDING = false;
test('every shipped engine with start settings has the four presets', t => {
  const dir = path.join(__dirname, '..', '..', 'engines'); const E = require('../../lib/engines'); const { parseHelp } = require('../../lib/helpparse');
  const missing = [], wrong = [];
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); const id = m.id;
    if (m.noOptions && !(m.options || []).length && !(m.featured || []).length) continue;     // nothing to set at start
    const p = m.presets || (m.windows && m.windows.presets) || (m.linux && m.linux.presets);
    if (!p || F.IDS.some(x => !p[x]) || !p.best.offload) { missing.push(id); if (!p) continue; }
    const why = F.check(p, m); if (why) { wrong.push(`${id}: ${why}`); continue; }
    const help = ['help', 'addengine/help'].map(d => path.join(__dirname, '..', 'fixtures', d, `${id}.txt`)).find(f => fs.existsSync(f)) || (id === 'comfyui-own' ? path.join(__dirname, '..', 'fixtures', 'comfyui', 'help-from-source-0.49.0.txt') : '');
    const parsed = fs.existsSync(help) ? parseHelp(fs.readFileSync(help, 'utf8')) : [];
    const list = E.withFeatured(m, [...parsed.map(o => ({ ...o, ...((m.options || []).find(x => x.flag === o.flag) || {}) })), ...(m.options || []).filter(o => !parsed.some(x => x.flag === o.flag)).map(o => ({ type: o.choices ? 'enum' : 'text', ...o }))]);
    for (const w of F.against(p, list)) wrong.push(`${id}: ${w}`);
  }
  assert.deepStrictEqual(wrong, [], 'values an engine does not take');
  if (missing.length) t.diagnostic(`Without the four presets: ${missing.join(', ')}`);
  if (!PENDING) assert.deepStrictEqual(missing, [], 'engines without the four presets');
});

test('"experimental" about one value of a setting puts that value out, not the setting; a setting that only has "host" in it is no address', () => {
  const split = { flag: '--split-mode', type: 'enum', choices: ['none', 'layer', 'tensor'], desc: 'how to split the model, one of: - none: use one GPU only - layer (default): pipelined - tensor: split weights (parallelized, EXPERIMENTAL)' };
  assert.strictEqual(F.forbidden('--split-mode', split), null); assert.strictEqual(F.forbidden('--split-mode', split, { value: 'layer' }), null);
  assert.match(F.forbidden('--split-mode', split, { value: 'tensor', given: true }), /experimental/);
  const kv = { flag: '--kv', type: 'enum', choices: ['fp16', 'int8', 'k8v5'], desc: 'KV storage\nhybrid: rotated Q8_0 K; experimental, one card' };
  assert.match(F.forbidden('--kv', kv, { value: 'int8' }), /experimental/, 'RoundHouse does not choose among values when it cannot tell which one is meant');
  assert.strictEqual(F.forbidden('--kv', kv, { value: 'int8', given: true }), null);
  assert.match(F.forbidden('--fast', { flag: '--fast', type: 'bool', desc: 'Experimental: faster' }, { value: true, given: true }), /experimental/);
  assert.strictEqual(F.forbidden('--host-expert-layers', null), null);
  for (const f of ['--host', '--api-host', '--hostname', '--host-ip', '--server-port', '--dist-init-addr']) assert.match(F.forbidden(f, null), /address/, f);
});

test('a switch named like an address may be in a preset, also when the engine\'s help could not be read', () => {
  const E = require('../../lib/engines'); const m = { featured: [{ flag: '--embed-host', suggest: ['auto', 'on', 'off'] }, { flag: '--api-host', suggest: ['127.0.0.1'] }] };
  const list = E.withFeatured(m, []);
  assert.deepStrictEqual(F.against({ maximum: { values: { '--embed-host': 'off' } } }, list), []);
  assert.match(F.against({ maximum: { values: { '--api-host': '0.0.0.0' } } }, list)[0], /address/);
});

test('a start command that KTransformers and SGLang share goes to the one whose settings it has', () => {
  const card = require('../../lib/startpresets/card');
  const load = id => JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
  const options = [{ flag: '--mem-fraction-static', type: 'number' }, { flag: '--kt-cpuinfer', type: 'number' }];
  const md = line => ['Start it:', '```bash', line, '```'].join('\n');
  const plain = md('python -m sglang.launch_server --model-path x --mem-fraction-static 0.8');
  const kt = md('python -m sglang.launch_server --model-path x --kt-cpuinfer 60 --mem-fraction-static 0.98');
  assert.deepStrictEqual(card.advice(plain, { m: load('sglang'), options }), { '--mem-fraction-static': '0.8' });
  assert.strictEqual(card.advice(kt, { m: load('sglang'), options }), null);
  assert.strictEqual(card.advice(plain, { m: load('ktransformers'), options }), null);
  assert.deepStrictEqual(card.advice(kt, { m: load('ktransformers'), options }), { '--kt-cpuinfer': '60', '--mem-fraction-static': '0.98' });
});

test('"unless": what a value cannot stand beside, checked in plain words', () => {
  const said = (unless, id = 'maximum') => { const p = good(); p[id].unless = unless; return F.check(p, { options: [{ flag: '--n-seq', aliases: ['-ns'] }] }); };
  for (const id of F.IDS) assert.strictEqual(said({ '--cache': ['--disk', '-d'] }, id), null, id);
  assert.match(said([]), /"maximum": "unless" must say which settings/); assert.match(said({}), /must say which settings/);
  assert.match(said({ 'a cache': ['--disk'] }), /names "a cache", which must be one of the engine's own settings/);
  assert.match(said({ '--cache': '--disk' }), /needs a list of 1 to 10 settings/); assert.match(said({ '--cache': [] }), /needs a list/);
  assert.match(said({ '--cache': [5] }), /lists 5, which must be/); assert.match(said({ '--cache': ['--cache'] }), /cannot rule itself out/);
  assert.match(said({ '--cache': ['-ns'] }), /cannot stand beside "-ns", but this preset sets "-ns" itself/, 'by another name too');
  assert.strictEqual(said({ '--cache': ['--gpu-layers'] }), null, 'null sets nothing');
});
