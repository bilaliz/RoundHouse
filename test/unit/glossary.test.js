'use strict';
// The knowledge dictionary (lib/glossary) and its name reader (public/features/glossary-reader.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const glossary = require('../../lib/glossary');
const answers = require('../../lib/answers');

const ROOT = path.join(__dirname, '..', '..');
const plugins = fs.readdirSync(path.join(ROOT, 'engines')).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(ROOT, 'engines', f), 'utf8')));
const G = glossary.reader({ engines: () => plugins });
// "part=entry id" for each part of a name, "part=-" for a part with no explanation
const parts = (name, o) => G.read(name, o).filter(p => !p.sep).map(p => `${p.text}=${p.entry ? p.entry.id : '-'}`);

test('the name reader splits real-looking names and explains exactly the parts the dictionary knows', () => {
  const table = {
    'Qwen3-0.6B-Q4_K_M.gguf': ['Qwen3=family-qwen', '0.6B=params:0.6B', 'Q4_K_M=quant:Q4_K_M', 'gguf=gguf'],
    'GLM-5.3-Flash-Maya-XS-IQ1_S-00001-of-00002.gguf': ['GLM=family-glm', '5.3=version:5.3', 'Flash=flash', 'Maya=-', 'XS=size-hint-mini', 'IQ1_S=quant:IQ1_S', '00001-of-00002=split', 'gguf=gguf'],
    'Muse-Glimmer-1.5-30B-Uncensored-max-NVFP4.basalt': ['Muse-Glimmer=family-muse-glimmer', '1.5=version:1.5', '30B=params:30B', 'Uncensored=uncensored', 'max=max', 'NVFP4=nvfp4', 'basalt=format:basalt'],
    'unsloth/Mistral-7B-Instruct-v0.3-GGUF': ['unsloth=unsloth', 'Mistral=family-mistral', '7B=params:7B', 'Instruct=instruct', 'v0.3=version:0.3', 'GGUF=gguf'],
    'bartowski/Qwen2.5-14B-Instruct-Q5_K_L': ['bartowski=bartowski', 'Qwen2.5=family-qwen', '14B=params:14B', 'Instruct=instruct', 'Q5_K_L=quant:Q5_K_L'],
    'Qwen3-30B-A3B-Instruct-2507-UD-Q4_K_XL': ['Qwen3=family-qwen', '30B-A3B=params:30B-A3B', 'Instruct=instruct', '2507=date:2507', 'UD-Q4_K_XL=quant:UD-Q4_K_XL'],
    'Llama-3.3-70B-Instruct-exl3-4.0bpw': ['Llama=family-llama', '3.3=version:3.3', '70B=params:70B', 'Instruct=instruct', 'exl3=exl3', '4.0bpw=bpw:4.0'],
    'Qwen2.5-32B-Instruct-AWQ': ['Qwen2.5=family-qwen', '32B=params:32B', 'Instruct=instruct', 'AWQ=awq'],
    'Qwen3-8B-4bit-mlx': ['Qwen3=family-qwen', '8B=params:8B', '4bit=bits:4', 'mlx=mlx'],
    'mmproj-GLM-5.3-Flash-F16.gguf': ['mmproj=mmproj', 'GLM=family-glm', '5.3=version:5.3', 'Flash=flash', 'F16=f16', 'gguf=gguf'],
    'Zorblax-Quintessa-Frobnicator': ['Zorblax=-', 'Quintessa=-', 'Frobnicator=-'],
    'mistral-7b-instruct-v0.1.Q4_K_M.gguf': ['mistral=family-mistral', '7b=params:7B', 'instruct=instruct', 'v0.1=version:0.1', 'Q4_K_M=quant:Q4_K_M', 'gguf=gguf'],
    'Mixtral-8x7B-Instruct-v0.1': ['Mixtral=family-mixtral', '8x7B=params:8X7B', 'Instruct=instruct', 'v0.1=version:0.1'],
    'Qwen2.5-7B-Instruct-1M': ['Qwen2.5=family-qwen', '7B=params:7B', 'Instruct=instruct', '1M=ctx:1M'],
    'SmolLM2-135M-Instruct': ['SmolLM2=family-smollm', '135M=params:135M', 'Instruct=instruct'],
    'gemma-3-27b-it-qat-q4_0': ['gemma=family-gemma', '3=-', '27b=params:27B', 'it=it', 'qat=qat', 'q4_0=quant:Q4_0'],
    'DeepSeek-R1-Distill-Qwen-7B': ['DeepSeek=family-deepseek', 'R1=r1', 'Distill=distill', 'Qwen=family-qwen', '7B=params:7B'],
    'Qwen3-235B-A22B-FP8': ['Qwen3=family-qwen', '235B-A22B=params:235B-A22B', 'FP8=fp8'],
    'GLM-4-32B-0414': ['GLM=family-glm', '4=-', '32B=params:32B', '0414=date:0414'],
    'GLM-5-W8A8': ['GLM=family-glm', '5=-', 'W8A8=wa:8:8'],
    'RedHatAI/Meta-Llama-3.1-8B-Instruct-FP8-dynamic': ['RedHatAI=org-redhat', 'Meta=family-meta', 'Llama=family-llama', '3.1=version:3.1', '8B=params:8B', 'Instruct=instruct', 'FP8-dynamic=fp8-dynamic'],
    'OpenVINO/Qwen3-8B-int4-ov': ['OpenVINO=org-openvino', 'Qwen3=family-qwen', '8B=params:8B', 'int4=int:4', 'ov=openvino'],
    'Qwen-Image-2.1-Q4_K_M': ['Qwen-Image=family-qwen-image', '2.1=version:2.1', 'Q4_K_M=quant:Q4_K_M'],
    'HiDream-I1-Full': ['HiDream=family-hidream', 'I1=-', 'Full=-'],
    'GLM-4.5-Air': ['GLM=family-glm', '4.5=version:4.5', 'Air=air'],
    'SDXL-Lightning': ['SDXL=family-sd', 'Lightning=lightning'],
    'TheDrummer/Cydonia-24B-v4.3': ['TheDrummer=thedrummer', 'Cydonia=-', '24B=params:24B', 'v4.3=version:4.3'],
    'gpt-oss-20b-MXFP4_MOE.gguf': ['gpt-oss=family-gpt-oss', '20b=params:20B', 'MXFP4_MOE=mxfp4-moe', 'gguf=gguf'],
    'umt5_xxl_fp8_e4m3fn_scaled': ['umt5=-', 'xxl=size-hint-large', 'fp8=fp8', 'e4m3fn=fp8-kind', 'scaled=-'],
    'lmstudio-community/Qwen3-8B-GGUF': ['lmstudio-community=lmstudio-community', 'Qwen3=family-qwen', '8B=params:8B', 'GGUF=gguf'],
    'someone-new/Qwen3-8B-GGUF': ['someone-new=publisher', 'Qwen3=family-qwen', '8B=params:8B', 'GGUF=gguf'],
    'Qwen/Qwen3-8B': ['Qwen=org-qwen', 'Qwen3=family-qwen', '8B=params:8B'],
    'qwen3:8b': ['qwen3=family-qwen', '8b=params:8B'],
    'Huihui-Qwen3-8B-abliterated-v2': ['Huihui=huihui-ai', 'Qwen3=family-qwen', '8B=params:8B', 'abliterated=abliterated', 'v2=version:2'],
    'ggml-whisper-large-v3-turbo.bin': ['ggml=ggml', 'whisper=family-whisper', 'large=size-hint-large', 'v3=version:3', 'turbo=turbo', 'bin=bin'],
    'unsloth-Qwen3-8B-bnb-4bit': ['unsloth=unsloth', 'Qwen3=family-qwen', '8B=params:8B', 'bnb=bnb', '4bit=bits:4'],
    'Qwen3-14B-w4-g128-symm-a8': ['Qwen3=family-qwen', '14B=params:14B', 'w4=-', 'g128=group:128', 'symm=-', 'a8=-'],
  };
  for (const [name, want] of Object.entries(table)) assert.deepStrictEqual(parts(name), want, name);
  // separators stay as they were: the parts put back together give the name again
  for (const name of Object.keys(table)) assert.strictEqual(G.read(name).map(p => p.text).join(''), name);
  // a "/" that is not owner/name: a download's file path
  assert.deepStrictEqual(parts('a/b/Qwen3-8B-Q8_0.gguf', { repo: false }).slice(-3), ['8B=params:8B', 'Q8_0=quant:Q8_0', 'gguf=gguf']);
});

test('GGUF compression labels not listed word for word are read from their pieces, and an unknown piece gets nothing', () => {
  const piece = id => G.entry(id).text;
  const cases = {
    Q3_K_XL: ['quant-k', 'quant-size'], IQ2_XXS: ['quant-i', 'quant-size'], Q6_K: ['quant-k'], IQ4_NL: ['quant-i', 'quant-nl'],
    Q4_1: ['quant-legacy-1'], Q5_0: ['quant-legacy-0'], TQ1_0: ['quant-t'], 'UD-IQ2_M': ['unsloth-dynamic', 'quant-i', 'quant-size'], Q8: [],
  };
  for (const [label, pieces] of Object.entries(cases)) {
    const e = G.lookup(label); assert.ok(e, label);
    assert.strictEqual(e.category, 'quant'); assert.deepStrictEqual(e.parts, pieces, label);
    const bits = +/(\d)/.exec(label)[1];
    assert.match(e.text, new RegExp(`^The ${bits}-bit kind of compressed copy: on average about [\\d.]+( to [\\d.]+)? bits`), label);
    for (const id of pieces.filter(x => x !== 'quant-size')) assert.ok(e.text.includes(piece(id)), `${label} says what ${id} means`);
    assert.ok(e.forYou && e.brief.startsWith(`${bits}-bit, `), label);
  }
  assert.match(G.lookup('Q3_K_XL').text, /XL is the extra-large mix/);
  // the popover leads with the label and its summary, then one short line per piece
  // the label's number is the tier; the text says what such files really average (llama.cpp's quantize table)
  assert.match(G.lookup('Q4_K_M').text, /about 4\.2 to 5 bits/); assert.match(G.lookup('IQ1_S').text, /about 1\.5 to 1\.8 bits/); assert.match(G.lookup('Q8_0').text, /about 8\.5 bits/);
  assert.deepStrictEqual(G.lookup('UD-Q4_K_XL').lines, ['UD: unsloth picks a level for each layer', 'K: a k-quant, packed in small blocks that each have their own scale', 'XL: the extra-large mix; bigger keeps more parts more exact']);
  for (const e of glossary.load().entries.filter(x => /^quant-|^unsloth-dynamic$/.test(x.id) && !x.words && !x.patterns)) assert.ok(e.short && e.short.length <= 80, `${e.id} has a short form`);
  assert.match(glossary.check({ id: 'x', category: 'general', title: 'X', text: 'Y', short: 'z'.repeat(81) }, new Set(['general'])).join(), /short.*at most 80/);
  assert.match(G.lookup('IQ2_XXS').text, /XXS is the extra-extra-small mix/);
  for (const bad of ['Q4_K_Z', 'Q9_K', 'Q0_K', 'Q4_K_M_L', 'IQ3_QQ']) assert.strictEqual(G.lookup(bad), null, `${bad}: no guess`);
  assert.strictEqual(G.lookup('Q4_0_4_4').id, 'quant-arm');
  // other families read from their numbers
  assert.strictEqual(G.lookup('INT4').title, 'INT4'); assert.strictEqual(G.lookup('W4A16').title, 'W4A16');
  assert.match(G.lookup('6.5bpw').text, /6\.5 bits/); assert.match(G.lookup('35B-A3B').text, /35 billion .* 3 billion/);
  assert.match(G.lookup('A3B').text, /3 billion/); assert.match(G.lookup('32k').text, /32 thousand tokens/);
  assert.match(G.lookup('20250731').text, /31 July 2025/); assert.match(G.lookup('2507').text, /July 2025/);
  assert.strictEqual(G.lookup('9999'), null); assert.strictEqual(G.lookup('7k'), null);
  // four digits: a date only where it is surely one; picture sizes and impossible months stay plain
  assert.deepStrictEqual(parts('sdxl-1024'), ['sdxl=family-sd', '1024=-']);
  assert.strictEqual(G.lookup('1216'), null); assert.strictEqual(G.lookup('1080'), null);
  assert.match(G.lookup('0414').text, /Usually a release date: 14 April/);
  assert.match(G.lookup('1106').text, /Usually a release date: 6 November/);
  assert.match(G.lookup('2507').text, /Usually a release date: July 2025/);
  assert.match(G.lookup('2412').text, /December 2024/);
  assert.strictEqual(G.lookup('2513'), null, 'no 13th month');
  const later = glossary.reader({ engines: () => plugins }); assert.ok(later.lookup('2601'));
  const { makeGlossary } = require('../../public/features/glossary-reader.js');
  assert.strictEqual(makeGlossary(glossary.served().dict, { year: 2026 }).lookup('2801'), null, 'not two years ahead');
  assert.ok(makeGlossary(glossary.served().dict, { year: 2026 }).lookup('2701'), 'next year is fine');
  // a one-line summary for a download choice
  assert.strictEqual(G.summary('Q4_K_M'), '4-bit, a common balance of size and quality');
  assert.strictEqual(G.summary('BF16'), '16-bit, the original, no compression');
  assert.strictEqual(G.summary('Qwen3-8B-UD-Q2_K_XL.gguf'), '2-bit, very small, noticeably less exact');
  assert.strictEqual(G.summary('Whole model'), null);
});

test('every entry has text, keeps to the length limits, holds no link, and no two entries claim the same word', () => {
  const d = glossary.load();
  assert.deepStrictEqual(d.problems, []);
  const cats = new Set(d.categories.map(c => c.id));
  for (const e of d.entries) {
    assert.ok(e.title.trim() && e.text.trim(), e.id);
    assert.deepStrictEqual(glossary.check(e, cats), [], e.id);
  }
  // the lint itself
  const long = { id: 'x', category: 'general', title: 'X', text: 'a'.repeat(glossary.LIMITS.text + 1) };
  assert.match(glossary.check(long, cats).join(), /at most/);
  assert.match(glossary.check({ id: 'x', category: 'general', title: 'X', text: 'See https://example.com' }, cats).join(), /link/);
  assert.match(glossary.check({ id: 'x', category: 'general', title: 'X', text: 'See example.com for more.' }, cats).join(), /link/);
  assert.match(glossary.check({ id: 'x', category: 'nope', title: 'X', text: 'Y' }, cats).join(), /category/);
  // no word is claimed twice, and no entry's pattern takes another entry's word
  const seen = new Map();
  for (const e of d.entries) for (const w of e.words || []) { assert.ok(!seen.has(w), `"${w}": ${seen.get(w)} and ${e.id}`); seen.set(w, e.id); }
  for (const e of d.entries) for (const p of e.patterns || []) { const re = new RegExp(`^(?:${p})$`, 'i'); for (const [w, id] of seen) if (id !== e.id) assert.ok(!re.test(w), `${e.id}'s pattern takes "${w}" from ${id}`); }
  // every word leads to its own entry
  for (const [w, id] of seen) assert.strictEqual(G.lookup(w).id, id, w);
  // a second source may add terms, never replace one
  const more = glossary.load({ extra: [{ source: 'plugin:demo', entries: [{ id: 'gguf', category: 'format', title: 'G', text: 'Other.' }, { id: 'demo-x', category: 'format', words: ['gguf'], title: 'G', text: 'Other.' }, { id: 'demo-y', category: 'format', words: ['demofmt'], title: 'Demo', text: 'A demo format.' }] }] });
  assert.strictEqual(more.problems.length, 2);
  assert.strictEqual(more.entries.find(e => e.id === 'demo-y').source, 'plugin:demo');
});

test('every setting the window shows has an entry, with the same wording as its hint, and engine options find theirs by flag', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const rows = [...app.match(/const ANSWER_ROWS = \[([\s\S]*?)\];/)[1].matchAll(/\['(\w+)', '([^']+)'\]/g)].map(m => [m[1], m[2]]);
  assert.ok(rows.length >= 10);
  for (const [k, label] of rows) { const e = G.entry(k); assert.ok(e && e.category === 'setting', k); assert.strictEqual(e.title, label, `${k} is called the same`); }
  for (const k of Object.keys(answers.FIELDS)) assert.ok(G.entry(k), `answer setting ${k}`);
  for (const id of ['thinking-budget', 'context-length', 'gpu-layers', 'parallel', 'threads', 'batch-size', 'kv-cache-type', 'flash-attention', 'draft-model', 'mmproj', 'unload-idle']) assert.ok(G.entry(id), id);
  const flags = { '--ctx-size': 'context-length', '-c': 'context-length', '--max-model-len': 'context-length', '-ngl': 'gpu-layers', '--n-gpu-layers': 'gpu-layers', '--threads': 'threads', '-t': 'threads',
    '--batch-size': 'batch-size', '--ubatch-size': 'batch-size', '--parallel': 'parallel', '--max-num-seqs': 'parallel', '--cache-type-k': 'kv-cache-type', '--flash-attn': 'flash-attention', '-fa': 'flash-attention',
    '--temp': 'temperature', '--top-p': 'top_p', '--top_k': 'top_k', '--repeat-penalty': 'repeat_penalty', '--seed': 'seed', '--reasoning-budget': 'thinking-budget', '--model-draft': 'draft-model', '--mmproj': 'mmproj', '--n-predict': 'max_tokens' };
  for (const [f, id] of Object.entries(flags)) assert.strictEqual((G.forFlag(f) || {}).id, id, f);
  for (const f of ['--port', '--host', '--model', '--draft', '--context-shift']) assert.strictEqual(G.forFlag(f), null, f);
  // the hints under "How it answers" are the dictionary's own words, not a second copy in the page
  assert.ok(!/const ANSWER_HINTS/.test(app), 'no second wording in app.js');
});

test('every shipped engine is explained from its own plug-in, and every format an engine reads is explained', () => {
  for (const m of plugins) {
    const e = G.entry(`engine:${m.id}`);
    assert.ok(e, m.id); assert.strictEqual(e.title, m.name); assert.strictEqual(e.text, m.tagline); assert.ok(e.text, `${m.id} has a tagline`);
    assert.strictEqual(e.forYou, `Reads: ${m.formats.map(f => f.toUpperCase()).join(', ')}.`);
    for (const f of m.formats) if (!/[-_./\s:]/.test(f)) assert.ok(G.lookup(f), `${m.id} format ${f}`);
  }
  assert.match(G.lookup('basalt').text, /Basalt/);
});

test('the dictionary served to the window stays small', () => {
  const { json, etag } = glossary.served();
  // fetched once by the window and reused (ETag), from this computer: room for every engine's settings, not unlimited
  assert.ok(json.length < 160 * 1024, `${json.length} bytes`);
  assert.match(etag, /^"g[0-9a-f]{16}"$/);
  const d = JSON.parse(json); assert.ok(d.entries.length >= 150 && d.templates.quant && d.categories.length === 12);
  assert.ok(!json.includes('"problems"'));
});

test('the engine options the plug-ins offer are explained, and no option is claimed by two entries', () => {
  const norm = f => f.replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
  const flags = new Set(); for (const m of plugins) for (const o of [...(m.featured || []), ...(m.options || [])]) if (o && o.flag) flags.add(norm(o.flag));
  const entries = glossary.load().entries.filter(e => e.flags);
  for (const f of flags) {
    const hits = entries.filter(e => e.flags.some(p => new RegExp(`^(?:${p})$`, 'i').test(f)));
    assert.ok(hits.length <= 1, `${f}: ${hits.map(e => e.id).join(', ')}`);
  }
  const covered = [...flags].filter(f => G.forFlag(f));
  assert.ok(covered.length >= 130, `${covered.length} of ${flags.size} option names explained`);
  // the same name means different things in different engines: left out rather than explained wrongly
  for (const f of ['--device', '--gpu', '--timeout', '--cache-size', '--max-batch-size', '--draft', '--spec', '--backend']) assert.strictEqual(G.forFlag(f), null, f);
});
