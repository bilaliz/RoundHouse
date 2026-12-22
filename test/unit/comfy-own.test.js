'use strict';
// RoundHouse's own copy of ComfyUI (spec section 35): the plan its install makes for each kind of graphics card, which
// settings of its main.py the window can reach, the model files found on disk, the file that tells ComfyUI where they
// are, and what a start adds. Nothing here downloads or runs ComfyUI.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const engines = require('../../lib/engines');
const services = require('../../lib/services');
const Own = require('../../lib/comfy/own');
const comfy = require('../../lib/comfy');
const SOURCES = require('../../lib/features/updates/sources');
const { parseHelp } = require('../../lib/helpparse');

const PLUGIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'comfyui-own.json'), 'utf8'));
const { linux: _l, mac: _m, platforms: _p, ...WINDOWS } = JSON.parse(JSON.stringify(PLUGIN)); const m = engines._normalize(WINDOWS, 'comfyui-own.json');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-comfyown-')); test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const runtime = path.join(tmp, 'runtime'), copy = path.join(runtime, 'comfyui-own', '0.49.0');
const put = (p, text = 'x') => { const f = path.join(tmp, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const fail = (msg, status) => Object.assign(new Error(msg), { status });
function plan(cards, opt) {
  const asked = []; const nvidia = cards.filter(c => c.vendor === 'nvidia');
  const R = require('../../lib/features/updates/recipes')({
    ctx: { gpus: async () => nvidia, hardware: async () => ({ gpus: cards }), config: { roots: [] }, engines, manifestOf: () => null }, platform: { ...platform, WIN: true }, fail,
    gh: async p => { asked.push(p); return { tag_name: 'v0.49.0', assets: [] }; }, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => runtime, switchTo: () => {}, distro: async () => 'Ubuntu' });
  return R.plan(m, ...(opt || [])).then(p => ({ p, asked, steps: p.steps.filter(s => !/astral\.sh\/uv/.test(s.url || '')) }));
}

test('the install: the release\'s source, then everything its requirements.txt names, in an environment of its own', async () => {
  const { p, asked, steps } = await plan([{ vendor: 'nvidia', name: 'RTX 4090', compute: '8.9' }]);
  assert.deepStrictEqual(steps.map(s => s.kind), ['fetch', 'python', 'rescan']);
  assert.strictEqual(steps[0].file.url, 'https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.49.0.zip');
  assert.strictEqual(steps[0].into, copy); assert.strictEqual(steps[0].strip, 1, 'GitHub puts the source in one folder');
  assert.match(steps[0].say, /no checksum/);
  assert.match(steps[1].cmd, /--python 3\.13 /); assert.ok(steps[1].cmd.includes(`-r ${path.join(copy, 'requirements.txt')}`) || steps[1].cmd.includes(`-r ${copy}`), steps[1].cmd);
  assert.match(steps[1].cmd, /--torch-backend=auto/);
  assert.strictEqual(p.version, '0.49.0'); assert.strictEqual(p.copyDir, copy);
  assert.ok(p.exe.startsWith(copy)); assert.deepStrictEqual(asked, ['repos/Comfy-Org/ComfyUI/releases/latest']);
});
test('the install: an older NVIDIA card gets the CUDA 12.6 build first, an AMD card AMD\'s own, any other neither', async () => {
  const older = (await plan([{ vendor: 'nvidia', name: 'GTX 1080', compute: '6.1' }])).steps;
  assert.deepStrictEqual(older.map(s => s.kind), ['fetch', 'python', 'python', 'rescan']);
  assert.match(older[1].cmd, /--python 3\.12 /); assert.match(older[1].cmd, /--torch-backend=cu126/);
  const amd = (await plan([{ vendor: 'amd', name: 'RX 9070 XT' }])).steps;
  assert.deepStrictEqual(amd.map(s => s.kind), ['fetch', 'python', 'python', 'rescan']);
  assert.match(amd[1].cmd, /torch\[device-all\]==2\.13\.0\+rocm10\.0\.0/); assert.match(amd[1].cmd, /stable\.repo\.amd\.com/);
  for (const cards of [[], [{ vendor: 'intel', name: 'Arc B580' }], [{ vendor: 'amd', name: 'Radeon Graphics', shared: true }], [{ vendor: 'nvidia', name: 'card', compute: null }], [{ vendor: 'nvidia', compute: '8.9' }, { vendor: 'nvidia', compute: '6.1' }]])
    assert.deepStrictEqual((await plan(cards)).steps.map(s => s.kind), ['fetch', 'python', 'rescan'], JSON.stringify(cards));
});
test('an update makes a copy of its own from the release being installed', async () => {
  const u = SOURCES['comfyui-own'].update;
  const { p, asked } = await plan([], ['install', { list: u.steps, vars: { version: '0.50.0', tag: 'v0.50.0', current: copy }, verb: 'update', exe: u.exe, copyDir: u.dir }]);
  assert.deepStrictEqual(asked, ['repos/Comfy-Org/ComfyUI/releases/tags/v0.50.0']);
  assert.strictEqual(p.copyDir, path.join(runtime, 'comfyui-own', '0.50.0'));
});

test('every start setting of ComfyUI\'s main.py is read from its --help; only the ones RoundHouse sets itself are left out', () => {
  const all = parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'comfyui', 'help-from-source-0.49.0.txt'), 'utf8')).map(o => o.flag);
  assert.ok(all.length >= 116, `${all.length}`);
  assert.deepStrictEqual(PLUGIN.managed.filter(f => !all.includes(f)), []);
  assert.deepStrictEqual(PLUGIN.featured.map(f => f.flag).filter(f => !all.includes(f) || PLUGIN.managed.includes(f)), []);
  for (const f of ['--cpu', '--lowvram', '--highvram', '--fast', '--preview-method', '--use-pytorch-cross-attention', '--cache-lru', '--front-end-version']) assert.ok(all.includes(f) && !PLUGIN.managed.includes(f), f);
  assert.deepStrictEqual(PLUGIN.command.filter(a => a.startsWith('--') && !PLUGIN.managed.includes(a)), [], 'a flag RoundHouse gives cannot also be given by a person');
});
test('the check runs ComfyUI\'s own program and looks at every package its list names, not only for files', () => {
  const [exe, , c, code, main] = PLUGIN.detect.command;
  assert.deepStrictEqual([exe, c, main], ['{exe}', '-c', '{engine_dir}/main.py']);
  for (const need of ['requirements.txt', 'import torch', '--help', 'runpy']) assert.ok(code.includes(need), need);
  assert.ok(!/\{\w/.test(code), 'nothing in the code looks like a value RoundHouse fills in');
});
test('"driver" on a plug-in: only one RoundHouse has, and beside "command" only on a process', () => {
  assert.strictEqual(services.driverOf(m), comfy); assert.strictEqual(services.driverOf({ kind: 'process' }), null); assert.strictEqual(services.driverOf({ kind: 'process', driver: 'constructor' }), null);
  assert.throws(() => engines._normalize({ ...WINDOWS, driver: 'other' }, 'x.json'), /names "other", which RoundHouse does not have/);
});

const lib = path.join(tmp, 'lib');
test('model files are found in folders named as ComfyUI names them; pipelines, programs and hidden folders are left alone', () => {
  put('lib/ComfyUI/models/checkpoints/v1-5-pruned-emaonly.safetensors'); put('lib/ComfyUI/models/checkpoints/xl/sd_xl_base_1.0.safetensors');
  put('lib/ComfyUI/models/checkpoints/notes.txt'); put('lib/ComfyUI/models/unet/qwen_image_fp8.safetensors'); put('lib/ComfyUI/models/vae/ae.safetensors');
  put('lib/ComfyUI/custom_nodes/x/checkpoints/hidden.safetensors'); put('lib/flux-pipe/model_index.json', '{}'); put('lib/flux-pipe/vae/part.safetensors');
  const theirs = path.dirname(put('theirs/diffusion_models/flux1-dev-fp8.safetensors'));
  const { files } = Own.scan([lib], [{ type: 'diffusion_models', dir: theirs }, { type: 'custom_nodes', dir: theirs }]);
  assert.deepStrictEqual(files.checkpoints.map(f => f.name).sort(), ['v1-5-pruned-emaonly.safetensors', path.join('xl', 'sd_xl_base_1.0.safetensors')]);
  assert.deepStrictEqual(files.diffusion_models.map(f => f.name).sort(), ['flux1-dev-fp8.safetensors', 'qwen_image_fp8.safetensors']);
  assert.deepStrictEqual(files.vae.map(f => f.name), ['ae.safetensors']);
  assert.ok(!files.custom_nodes);
});
test('each model has its workflow, or the exact file it still lacks', () => {
  comfy.setData(path.join(tmp, 'data')); Own.forget();
  const all = comfy.onDisk([lib]); const by = n => all.find(e => e.name === n);
  assert.strictEqual(by('v1-5-pruned-emaonly').cannot, null); assert.match(by('v1-5-pruned-emaonly').note, /Stable Diffusion 1\.x/);
  assert.ok(by('v1-5-pruned-emaonly').path.endsWith('.safetensors'));
  assert.match(by('qwen_image_fp8').cannot, /needs a text encoder named like qwen_2\.5_vl_7b, and ComfyUI lists none/);
  assert.ok(!by('ae'), 'a VAE is not a model');
});
test('what the person\'s ComfyUI says about its folders is kept, and anything odd in it is not', () => {
  const dir = path.join(tmp, 'theirs', 'diffusion_models');
  assert.strictEqual(Own.learn({ diffusion_models: [dir, 'relative/x', `${dir}\nevil: 1`, 5], custom_nodes: [dir], __proto__: [dir] }), true);
  assert.deepStrictEqual(Own.theirs(), [{ type: 'diffusion_models', dir }]);
  assert.strictEqual(Own.learn({ diffusion_models: [dir] }), false, 'nothing new'); assert.strictEqual(Own.learn('x'), false);
  assert.ok(comfy.onDisk([lib]).some(e => e.name === 'flux1-dev-fp8'), 'its models show while it is closed');
});
test('the extra model paths file: one section a folder, the chosen model\'s first, names quoted', () => {
  const t = Own.pathsFile([{ type: 'vae', dir: 'C:\\a "b"\\vae' }, { type: 'checkpoints', dir: '/m/checkpoints' }, { type: 'vae', dir: '/x\ncustom_nodes: /y' }], '/m/checkpoints');
  assert.deepStrictEqual(t.split('\n').slice(1), ['folder_1:', '  checkpoints: "/m/checkpoints"', 'folder_2:', '  vae: "C:\\\\a \\"b\\"\\\\vae"', '']);
});
test('a start on a computer whose PyTorch finds no graphics card adds --cpu, and says so; a clash is said before anything runs', async () => {
  Own.setRoots(() => [lib]); const e = comfy.onDisk([lib]).find(x => x.name === 'v1-5-pruned-emaonly');
  const model = { file: e.path, services: { 'comfyui-own': { id: e.id } } }; const exe = path.join(tmp, 'python'); const vars = { run_dir: path.join(tmp, 'run') };
  const go = args => Own.prepare({ manifest: m, exe, model, vars, args });
  Own._devices.set(exe, 'cpu');
  const p = await go([]); assert.deepStrictEqual(p.args, ['--cpu']); assert.match(p.notes[0], /on the processor/);
  assert.strictEqual(p.files[0].file, path.join(vars.run_dir, 'model-paths.yaml')); assert.deepStrictEqual(p.inst, { driver: 'comfyui', driverModel: e.id });
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'comfyui', 'pictures')));
  assert.deepStrictEqual((await go(['--cpu'])).args, []); await assert.rejects(go(['--highvram']), /Take --highvram out/);
  Own._devices.set(exe, 'cuda'); assert.deepStrictEqual((await go(['--highvram'])).args, []);
  Own._devices.set(exe, 'mps'); assert.deepStrictEqual((await go([])).args, [], 'the graphics part of Apple silicon');
  fs.rmSync(e.path); await assert.rejects(go([]), /not there any more/);
});
test('a model kept in a ComfyUI models folder is not deleted from here', () => {
  assert.match(require('../../lib/remove').plan({ id: 'a', file: '/x/checkpoints/a.safetensors', keptIn: '/x/checkpoints', alsoAt: [] }, [], ['/x'], false).blocked, /in a ComfyUI models folder/);
});
