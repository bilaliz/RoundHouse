'use strict';
// colibri in one click (engines/colibri.json install.auto, lib/features/updates/sources.js): the plan an install makes
// on computers with and without a recent NVIDIA card, against the file names of colibri's real releases (read from
// GitHub's API on the date in test/fixtures/releases/colibri.json); the update into a copy of its own; the import of one
// chosen GGUF; and the pieces of the install-steps runner they need ("fetch" of a release's version, "file", "when":
// "nvidia>=8.0", a batch file refusing cmd's special characters, "imports"). Nothing here downloads or runs anything.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const engines = require('../../lib/engines');
const SOURCES = require('../../lib/features/updates/sources');
const FIX = require('../fixtures/releases/colibri.json');
const PLUGIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'colibri.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-colibri-'));
const runtime = path.join(tmp, 'runtime'), library = path.join(tmp, 'models');
const asGh = r => ({ tag_name: r.tag_name, html_url: `https://github.com/JustVugg/colibri/releases/tag/${r.tag_name}`,
  assets: r.assets.map(a => ({ name: a.name, size: a.size, digest: a.digest, browser_download_url: `https://github.com/JustVugg/colibri/releases/download/${r.tag_name}/${a.name}` })) });
const fail = (msg, status) => Object.assign(new Error(msg), { status });
function recipes({ gpus = [], cards = [] } = {}) {
  const asked = [];
  const R = require('../../lib/features/updates/recipes')({
    ctx: { gpus: async () => gpus, hardware: async () => ({ gpus: cards }), config: { roots: [library] }, engines, manifestOf: () => null }, platform: { ...platform, WIN: true }, fail,
    gh: async p => { asked.push(p); const tag = (p.match(/releases\/tags\/(.+)$/) || [])[1]; const r = tag ? FIX.releases.find(x => x.tag_name === decodeURIComponent(tag)) : FIX.releases[0]; return r ? asGh(r) : null; },
    download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => runtime, switchTo: () => {}, distro: async () => 'Ubuntu' });
  return { R, asked };
}
// the plug-in as Windows sees it, on whichever system this runs
const { linux: _l, mac: _m, platforms: _p, ...WINDOWS } = JSON.parse(JSON.stringify(PLUGIN)); const m = engines._normalize(WINDOWS, 'colibri.json');
const RTX = { gpus: [{ name: 'RTX 4090' }], cards: [{ vendor: 'nvidia', name: 'RTX 4090', compute: '8.9' }] };
// the uv install step is added only on a computer without uv: left out of the comparisons
const ours = p => p.steps.filter(s => !(s.kind === 'script' && /astral\.sh\/uv/.test(s.url || '')));
const copy = path.join(runtime, 'colibri', '2.4.0');

test('the release file names the plug-in picks are the real ones, one each, in the last two releases', () => {
  const [plain, cuda] = PLUGIN.install.auto.steps.filter(s => s.fetch).map(s => new RegExp(s.fetch.asset, 'i'));
  for (const r of FIX.releases) {
    assert.deepStrictEqual(r.assets.filter(a => plain.test(a.name)).map(a => a.name), [`colibri-${r.tag_name}-windows-x86_64.zip`]);
    assert.deepStrictEqual(r.assets.filter(a => cuda.test(a.name)).map(a => a.name), [`colibri-${r.tag_name}-windows-x86_64-cuda.zip`]);
    assert.ok(r.assets.every(a => /^sha256:[0-9a-f]{64}$/.test(a.digest)), 'every file has its SHA-256 on GitHub');
  }
});

test('an install on a computer with an RTX 30 card or newer: the Windows zip, the CUDA zip over it, its own Python, its launcher', async () => {
  const { R, asked } = recipes(RTX);
  const p = await R.plan(m);
  assert.deepStrictEqual(ours(p).map(s => s.kind), ['fetch', 'fetch', 'python', 'file', 'rescan']);
  const [plain, cuda, py, file] = ours(p);
  assert.strictEqual(plain.cmd, `colibri-v2.4.0-windows-x86_64.zip -> ${copy}`);
  assert.strictEqual(cuda.cmd, `colibri-v2.4.0-windows-x86_64-cuda.zip -> ${copy}`);
  assert.strictEqual(plain.into, cuda.into, 'the CUDA zip is unpacked over the first, into the same folder');
  assert.strictEqual(plain.file.sha256, '7ca472458bb8770c10f3cc6aebda528a9af97e92fc5dcce2c547a831612a5bd0');
  assert.strictEqual(cuda.file.size, 93451261);
  assert.match(plain.say, /^Download colibri's Windows build, colibri-v2\.4\.0-windows-x86_64\.zip \(24 MB\), from its release 2\.4\.0 on GitHub, check it against its published SHA-256/);
  assert.match(cuda.say, /\(93 MB\)/);
  assert.strictEqual(py.cmd, `uv venv --python 3.12 ${path.join(copy, '.venv')} && uv pip install --python ${path.join(copy, '.venv')}\\Scripts\\python.exe numpy pillow`);
  assert.strictEqual(file.path, path.join(copy, 'coli-roundhouse.cmd'));
  assert.match(file.text, /"%~dp0\.venv\\Scripts\\python\.exe" "%~dp0coli" %\*/);
  assert.strictEqual(p.exe, path.join(copy, 'coli-roundhouse.cmd'));
  assert.strictEqual(p.copyDir, copy, 'its own folder, marked as RoundHouse\'s');
  assert.strictEqual(p.version, '2.4.0');
  assert.deepStrictEqual(asked, ['repos/JustVugg/colibri/releases/latest'], 'one look at the newest release, for every step');
  assert.ok(!p.steps.some(s => s.kind === 'run'), 'the import of a model is never part of the install');
});

test('without an NVIDIA card, or with one older than the RTX 30 generation, there is no CUDA zip', async () => {
  for (const hw of [{}, { gpus: [{ name: 'GTX 1080' }], cards: [{ vendor: 'nvidia', name: 'GTX 1080', compute: '6.1' }] },
    { gpus: [{ name: 'RTX 2080' }], cards: [{ vendor: 'nvidia', name: 'RTX 2080', compute: '7.5' }] }, { gpus: [{ name: 'card' }], cards: [{ vendor: 'nvidia', name: 'card', compute: null }] }]) {
    const p = await recipes(hw).R.plan(m);
    assert.deepStrictEqual(ours(p).map(s => s.kind), ['fetch', 'python', 'file', 'rescan']);
    assert.ok(!p.steps.some(s => /cuda/.test(s.cmd)), JSON.stringify(hw));
  }
});

test('an update goes into a copy of its own, from the release being installed', async () => {
  const { R, asked } = recipes(RTX);
  const u = SOURCES.colibri.update;
  const p = await R.plan(m, 'install', { list: u.steps, vars: { version: '2.3.0', tag: 'v2.3.0', current: copy }, verb: 'update', exe: u.exe, copyDir: u.dir });
  assert.deepStrictEqual(asked, ['repos/JustVugg/colibri/releases/tags/v2.3.0']);
  assert.strictEqual(ours(p)[0].cmd, `colibri-v2.3.0-windows-x86_64.zip -> ${path.join(runtime, 'colibri', '2.3.0')}`);
  assert.strictEqual(p.exe, path.join(runtime, 'colibri', '2.3.0', 'coli-roundhouse.cmd'));
  assert.strictEqual(p.copyDir, path.join(runtime, 'colibri', '2.3.0'));
  assert.strictEqual(SOURCES.colibri.how, 'manual', 'RoundHouse does not download it as a plain zip: its install steps do');
});

test('a GGUF is set up for colibri by its own import, run for that model only, with what it does said first', async () => {
  const { R } = recipes(RTX);
  const inUse = path.join(copy, 'coli-roundhouse.cmd');
  const file = path.join(library, 'unsloth', 'Flint-UD-Q4_K_XL.gguf');
  const p = await R.plan(m, 'models', { inUse, model: { id: 'x', name: 'Flint-UD-Q4_K_XL', file, format: 'gguf' } });
  assert.deepStrictEqual(p.steps.map(s => s.kind), ['run', 'rescan']);
  assert.strictEqual(p.steps[0].exe, inUse);
  assert.deepStrictEqual(p.steps[0].args, ['import', file]);
  assert.strictEqual(p.steps[0].cwd, copy);
  assert.match(p.steps[0].say, /^Run colibri's own import on Flint-UD-Q4_K_XL\.gguf: it reads the file's settings and writes a folder beside it, Flint-UD-Q4_K_XL\.colibri/);
  assert.match(p.steps[0].say, /The GGUF file itself is only read: it is not changed or moved, and llama\.cpp and the other engines can still use it\./);
  assert.strictEqual(p.exe, inUse, 'the copy in use stays the one in use');
  await assert.rejects(R.plan(m, 'models', { inUse }), e => e.status === 400 && /one model at a time/.test(e.message));
});

test('which GGUF files colibri is offered, and where its import puts the folder', () => {
  const g = (name, file = `${name}.gguf`) => ({ name, file: path.join(library, file), format: 'gguf' });
  for (const n of ['Flint-UD-Q4_K_XL', 'Qwen3.6-35B-A3B-UD-Q4_K_M', 'Qwen3-Coder-30B-A3B-Instruct-UD-Q4_K_XL', 'GLM-5.3-UD-IQ1_S', 'Qwen4-35B-A3B-UD-Q4_K_XL', 'Inkling-2-Mini-UD-Q4_K_XL', 'Ternary-Bonsai-2-27B-Q2_0']) assert.ok(engines.runsOn(m, g(n)), n);
  for (const n of ['Llama-3.3-70B-Instruct-Q4_K_M', 'mmproj-Qwen3.6-35B-A3B-F16', 'mtp-Qwen3.8-27B-Q4_0', 'Qwen3-VL-8B-Instruct-Q4_K_M']) assert.ok(!engines.runsOn(m, g(n)), n);
  assert.strictEqual(engines.baseOf('GLM-5.3-UD-IQ1_S-00001-of-00006.gguf'), 'GLM-5.3-UD-IQ1_S', 'a split model: named as colibri names it');
  const split = g('GLM-5.3-UD-IQ1_S', 'GLM-5.3-UD-IQ1_S-00001-of-00006.gguf');
  const i = engines.importOf(m, split);
  assert.deepStrictEqual(i, { folder: path.join(library, 'GLM-5.3-UD-IQ1_S.colibri'), ready: false });
  fs.mkdirSync(i.folder, { recursive: true }); fs.writeFileSync(path.join(i.folder, 'gguf.json'), '{}');
  assert.strictEqual(engines.importOf(m, split).ready, true);
  assert.strictEqual(engines.importOf(m, { name: 'x', file: i.folder, format: 'colibri' }), null, 'a colibri folder needs no import');
});

test('"imports" is checked: its formats are the plug-in\'s, its folder is beside the file, and it is not "modelSetup"', () => {
  const norm = extra => { try { engines._normalize({ id: 'x', name: 'X', formats: ['gguf', 'y'], command: ['{exe}'], ...extra }, 'x.json'); return null; } catch (e) { return e.message; } };
  assert.strictEqual(norm({ imports: { formats: ['gguf'], as: '{model_dir}/{model_base}.y', has: 'gguf.json' } }), null);
  assert.match(norm({ imports: { formats: ['safetensors'], as: '{model_dir}/{model_base}.y', has: 'gguf.json' } }), /formats/);
  assert.match(norm({ imports: { formats: ['gguf'], as: 'C:/models/{model_base}.y', has: 'gguf.json' } }), /beside the file/);
  assert.match(norm({ imports: { formats: ['gguf'], as: '{model_dir}/../{model_base}.y', has: 'gguf.json' } }), /beside the file/);
  assert.match(norm({ imports: { formats: ['gguf'], as: '{model_dir}/{model_base}.y', has: '../x' } }), /"has"/);
  assert.match(norm({ imports: { formats: ['gguf'], as: '{model_dir}/{model_base}.y', has: 'gguf.json' }, modelSetup: { configs: 'x-*.json', names: ['arg:--m'] } }), /cannot be used with "modelSetup"/);
});

test('the "file" step writes only inside the runtime folder, and a batch file is never given cmd\'s special characters', async () => {
  const { R } = recipes();
  await assert.rejects(R.plan({ id: 'x', name: 'X' }, 'install', { list: [{ file: { path: path.join(tmp, 'elsewhere.cmd'), text: 'x' } }] }), /outside RoundHouse's runtime folder/);
  const p = await R.plan({ id: 'x', name: 'X' }, 'install', { list: [{ file: { path: '{runtime}/x/a.cmd', text: '@echo off\r\n' } }] });
  const j = { abort: new AbortController(), lines: [] };
  await R.runSteps(j, p);
  assert.strictEqual(fs.readFileSync(path.join(runtime, 'x', 'a.cmd'), 'utf8'), '@echo off\r\n');
  const run = { kind: 'run', say: 'x', exe: path.join(copy, 'coli-roundhouse.cmd'), args: ['import', 'E:\\models\\a&calc.gguf'], cwd: tmp, ms: 5000 };
  await assert.rejects(R.runSteps({ abort: new AbortController(), lines: [] }, { steps: [run] }), /batch file, which cannot be given "E:\\models\\a&calc\.gguf" safely/);
  const odd = { ...run, exe: path.join(tmp, 'a&calc', 'x.cmd'), args: ['import'] };
  await assert.rejects(R.runSteps({ abort: new AbortController(), lines: [] }, { steps: [odd] }), /batch file, which cannot be given ".*a&calc.*" safely/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
