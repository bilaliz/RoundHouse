'use strict';
// RoundHouse's own copy of ComfyUI (spec section 35) end to end: the shipped plug-in with a stand-in main.py (test/
// fake-comfyui.js), beside a ComfyUI of the person's that already runs. Its models come from the disk, a start runs a
// ComfyUI of its own on a free port with the folders in a file, pictures come through RoundHouse's address, Stop ends it,
// and the person's ComfyUI is never sent anything but GETs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort } = require('../harness');

test('RoundHouse\'s own ComfyUI: beside the person\'s, start, picture, stop', { timeout: 180000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-comfyown-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (...p) => { const f = path.join(tmp, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'.repeat(100)); return f; };
  const sd = put('models', 'checkpoints', 'v1-5-pruned-emaonly.safetensors'); put('models', 'unet', 'qwen_image_fp8.safetensors');
  const theirs = path.dirname(put('theirs', 'checkpoints', 'sd_xl_base_1.0.safetensors'));
  // the copy: a folder with a main.py, as an install leaves it
  const copy = path.join(tmp, 'copy'); fs.mkdirSync(copy);
  fs.writeFileSync(path.join(copy, 'main.py'), `require(${JSON.stringify(path.join(__dirname, '..', 'fake-comfyui.js'))}).asOwn();\n`);
  fs.writeFileSync(path.join(copy, 'comfyui_version.py'), '');
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'comfyui-own.json'), 'utf8'));
  const here = a => a.filter(x => x !== '-s').map(x => x.replaceAll('{engine_dir}', copy));
  m.command = here(m.command); m.help = m.help.map(here); m.cwd = copy; delete m.engineDir; delete m.version;
  m.detect.command = ['{exe}', path.join(copy, 'main.py'), '--help']; delete m.linux; m.executable = { env: ['ROUNDHOUSE_FAKE_NODE'], candidates: [] };

  const port = await freePort(); const url = `http://127.0.0.1:${port}`;
  const person = spawn(process.execPath, [path.join(__dirname, '..', 'fake-comfyui.js'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FAKE_COMFY_FOLDERS: JSON.stringify({ checkpoints: [theirs], custom_nodes: [tmp] }) } });
  t.after(() => person.kill());
  await new Promise((resolve, reject) => { person.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); person.once('exit', c => reject(new Error(`the fake ComfyUI ended (${c})`))); });
  await fetch(`${url}/debug/files`, { method: 'POST', body: JSON.stringify({ folder: 'checkpoints', files: ['sd_xl_base_1.0.safetensors'] }) });
  const hub = await startHub({ engines: ['comfyui'], config: { roots: [path.join(tmp, 'models')], engines: { comfyui: { address: url } } }, env: { ROUNDHOUSE_COMFY_POLL_MS: '50' }, files: { 'engines/comfyui-own.json': JSON.stringify(m) } });
  t.after(() => hub.stop());

  const eng = await waitFor(async () => (await hub.api('engines')).engines.find(e => e.id === 'comfyui-own' && e.found), 30000, 'the copy to be found');
  assert.strictEqual(eng.name, 'ComfyUI (RoundHouse\'s copy)');
  const opts = await hub.api('engines/comfyui-own/options');
  const flags = JSON.stringify(opts); assert.ok(flags.includes('"--lowvram"') && flags.includes('"--fast"')); assert.ok(!flags.includes('"flag":"--listen"'));

  const models = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); const by = n => l.models.find(x => x.name === n); return by('sd_xl_base_1.0') && (by('sd_xl_base_1.0').runs || []).length === 2 && by('v1-5-pruned-emaonly') && l.models; }, 30000, 'the models of both');
  const by = n => models.filter(x => x.name === n);
  assert.strictEqual(by('sd_xl_base_1.0').length, 1, 'a file both ComfyUIs have is one model');
  assert.deepStrictEqual(by('sd_xl_base_1.0')[0].runs, ['comfyui', 'comfyui-own'], 'the person\'s own comes first');
  assert.deepStrictEqual(by('v1-5-pruned-emaonly')[0].runs, ['comfyui-own']);
  assert.match(by('qwen_image_fp8')[0].cannot['comfyui-own'], /needs a text encoder/);
  await assert.rejects(hub.api('launch', { method: 'POST', body: { engine: 'comfyui-own', model: by('qwen_image_fp8')[0].id, values: {} } }), e => e.status === 409 && /needs a text encoder/.test(e.message));

  const r = await hub.api('launch', { method: 'POST', body: { engine: 'comfyui-own', model: by('v1-5-pruned-emaonly')[0].id, values: { '--reserve-vram': '2' } } });
  const inst = await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === r.instance.id && i.status === 'ready'), 30000, 'the copy to be ready');
  assert.notStrictEqual(inst.port, port); assert.strictEqual(inst.endpoint, `${hub.base}/v1`);
  const own = async p => (await fetch(`http://127.0.0.1:${inst.port}${p}`)).json();
  const { argv } = await own('/debug/argv'); const val = f => argv[argv.indexOf(f) + 1];
  assert.strictEqual(val('--listen'), '127.0.0.1'); assert.strictEqual(val('--reserve-vram'), '2');
  for (const f of ['--disable-all-custom-nodes', '--disable-auto-launch']) assert.ok(argv.includes(f), f);
  const yaml = fs.readFileSync(val('--extra-model-paths-config'), 'utf8');
  assert.ok(yaml.indexOf(JSON.stringify(path.dirname(sd))) < yaml.indexOf(JSON.stringify(theirs)) && yaml.includes(JSON.stringify(theirs)), yaml);

  const g = await fetch(`${hub.base}/v1/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: inst.alias, prompt: 'a lighthouse', seed: 3 }) });
  const j = await g.json(); assert.strictEqual(g.status, 200, JSON.stringify(j)); assert.strictEqual(Buffer.from(j.data[0].b64_json, 'base64').subarray(1, 4).toString(), 'PNG');
  assert.strictEqual((await own('/debug/calls')).calls.find(c => c.path === '/prompt').body.prompt['1'].inputs.ckpt_name, 'v1-5-pruned-emaonly.safetensors');

  await hub.api(`instances/${inst.id}/stop`, { method: 'POST' });
  await waitFor(async () => { try { await fetch(`http://127.0.0.1:${inst.port}/system_stats`); return false; } catch { return true; } }, 15000, 'the copy to end');
  await waitFor(async () => !fs.existsSync(val('--extra-model-paths-config')), 15000, 'its scratch folder to go');
  assert.deepStrictEqual((await (await fetch(`${url}/debug/calls`)).json()).calls, [], 'the person\'s ComfyUI was only read');
  assert.ok(fs.existsSync(sd) && fs.existsSync(path.join(theirs, 'sd_xl_base_1.0.safetensors')));
});
