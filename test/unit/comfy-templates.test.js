'use strict';
// ComfyUI workflow templates (engine spec section 30): loading, matching a model file to one, and filling the slots.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const T = require('../../lib/comfy/templates');
const fake = require('../fake-comfyui');

// What /object_info says, as the fake ComfyUI (ComfyUI 0.48.2's shapes) describes its nodes; lists may be replaced.
function info({ gguf = false, drop = [], lists = {} } = {}) {
  const n = JSON.parse(JSON.stringify(fake.nodes()));
  const set = (cls, input, list) => { const where = n[cls].input.required[input] ? 'required' : 'optional'; n[cls].input[where][input] = [list, {}]; };
  if (lists.text_encoders) { set('CLIPLoader', 'clip_name', lists.text_encoders); set('DualCLIPLoader', 'clip_name1', lists.text_encoders); set('DualCLIPLoader', 'clip_name2', lists.text_encoders); }
  if (lists.vae) set('VAELoader', 'vae_name', lists.vae);
  if (lists.diffusion_models) set('UNETLoader', 'unet_name', lists.diffusion_models);
  if (lists.checkpoints) set('CheckpointLoaderSimple', 'ckpt_name', lists.checkpoints);
  if (gguf) n.UnetLoaderGGUF = { input: { required: { unet_name: [lists.gguf || ['flux1-schnell-Q4_K_S.gguf'], {}] } }, output: ['MODEL'] };
  for (const d of drop) delete n[d];
  return n;
}
const shipped = () => T.load().list;
const byId = id => shipped().find(t => t.id === id);

test('every shipped template loads, and each one names its source', () => {
  const { list, problems } = T.load();
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(list.map(t => t.id).sort(), ['flux1', 'ltx-2-5', 'ltx-video-2b', 'qwen-image', 'qwen-image-2-1', 'sd-checkpoint', 'sdxl-checkpoint', 'wan22-14b-i2v', 'wan22-14b-t2v', 'wan22-5b', 'z-image-turbo']);
  for (const t of list) { assert.ok(t.from && t.from.length > 20, `${t.id} says where it comes from`); assert.strictEqual(t.makes, /^(wan|ltx)/.test(t.id) ? 'videos' : 'pictures'); }
});

test('a template that points a slot at a missing node, at a link, or has no prompt slot is refused with the reason', () => {
  const good = JSON.parse(fs.readFileSync(path.join(T.SHIPPED, 'sd-checkpoint.json'), 'utf8'));
  const bad = (change, re) => { const t = JSON.parse(JSON.stringify(good)); change(t); assert.throws(() => T.check(t, 'x.json'), re); };
  bad(t => { t.slots.prompt.at = [['99', 'text']]; }, /slot "prompt" points at node 99/);
  bad(t => { t.slots.prompt.at = [['2', 'clip']]; }, /is a link to another node/);
  bad(t => { delete t.slots.prompt; }, /needs a "prompt" slot/);
  bad(t => { t.slots.steps.type = 'text'; }, /slot "steps" must be of type int/);
  bad(t => { t.slots.width.max = undefined; }, /slot "width" needs "min" and "max"/);
  bad(t => { t.slots.lora = { type: 'file', at: [['1', 'ckpt_name']] }; }, /not one RoundHouse fills/);
  bad(t => { t.workflow['2'].inputs.clip = ['42', 1]; }, /links to node 42/);
  bad(t => { t.match.name = '(('; }, /not a pattern/);
});

test('a model file is matched by its folder, its name and what this ComfyUI can run', () => {
  const list = shipped(); const i = info();
  assert.strictEqual(T.match(list, 'checkpoints', 'v1-5-pruned-emaonly.safetensors', i).template.id, 'sd-checkpoint');
  assert.strictEqual(T.match(list, 'checkpoints', 'sd_xl_base_1.0.safetensors', i).template.id, 'sdxl-checkpoint');
  const flux = T.match(list, 'diffusion_models', 'flux1-dev-fp8.safetensors', i);
  assert.strictEqual(flux.template.id, 'flux1');
  assert.deepStrictEqual(flux.picks, { encoder1: 'clip_l.safetensors', encoder2: 't5xxl_fp8_e4m3fn.safetensors', vae: 'ae.safetensors' });
  // a family RoundHouse has no workflow for, and a checkpoint of another family, run in ComfyUI itself
  assert.match(T.match(list, 'diffusion_models', 'wan2.2_t2v_14B.safetensors', i).why, /no ready-made workflow for this kind yet/);
  assert.strictEqual(T.match(list, 'checkpoints', 'mystery-video-model.safetensors', i).template, null);
  // a FLUX model whose t5xxl encoder ComfyUI does not list: why, with the file it looked for
  const noT5 = T.match(list, 'diffusion_models', 'flux1-dev-fp8.safetensors', info({ lists: { text_encoders: ['clip_l.safetensors'] } }));
  assert.strictEqual(noT5.template, null); assert.match(noT5.why, /FLUX\.1 workflow needs a text encoder named like t5xxl, and ComfyUI lists none for its DualCLIPLoader node/);
  // a file the folder lists but the loader node does not (as ComfyUI's lists can differ by extension)
  assert.match(T.match(list, 'diffusion_models', 'flux1-other.safetensors', i).why, /does not list flux1-other\.safetensors/);
});

test('a .gguf model takes the GGUF loader only when ComfyUI has that custom node', () => {
  const list = shipped();
  const without = T.match(list, 'diffusion_models', 'flux1-schnell-Q4_K_S.gguf', info());
  assert.strictEqual(without.template, null); assert.match(without.why, /\.gguf files need ComfyUI's UnetLoaderGGUF node, which is a custom node/);
  const t = T.match(list, 'diffusion_models', 'flux1-schnell-Q4_K_S.gguf', info({ gguf: true }));
  assert.strictEqual(t.template.id, 'flux1');
  const { prompt, used } = T.fill(t.template, { file: 'flux1-schnell-Q4_K_S.gguf', values: { prompt: 'a cat' } }, info({ gguf: true }));
  assert.deepStrictEqual(prompt['1'], { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'flux1-schnell-Q4_K_S.gguf' } });
  assert.strictEqual(used.steps, 4, 'a schnell model takes its own default of 4 steps');
});

test('a choice this ComfyUI does not offer, or a node input it now wants, makes a template not fit', () => {
  const list = shipped(); const i = info({ lists: { diffusion_models: ['qwen_image_fp8.safetensors'], text_encoders: ['qwen_2.5_vl_7b_fp8_scaled.safetensors'], vae: ['qwen_image_vae.safetensors'] } });
  assert.strictEqual(T.match(list, 'diffusion_models', 'qwen_image_fp8.safetensors', i).template.id, 'qwen-image');
  i.CLIPLoader.input.required.type = [['stable_diffusion', 'wan'], {}];
  assert.match(T.match(list, 'diffusion_models', 'qwen_image_fp8.safetensors', i).why, /CLIPLoader node does not offer "qwen_image" for type/);
  const j = info(); j.KSampler.input.required.noise_mode = [['a', 'b'], {}];
  assert.match(T.match(list, 'checkpoints', 'v1-5-pruned-emaonly.safetensors', j).why, /KSampler node wants "noise_mode"/);
  assert.match(T.match(list, 'checkpoints', 'v1-5-pruned-emaonly.safetensors', info({ drop: ['SaveImage'] })).why, /needs ComfyUI's SaveImage node/);
});

test('a growing list that may stay empty does not have to be given (the pictures of the Qwen-Image 2.1 text node)', () => {
  const list = shipped(), file = 'qwen_image_2.1_fp8.safetensors', grow = min => ['COMFY_AUTOGROW_V3', { template: { input: { required: { image: ['IMAGE', {}] } }, names: ['image_1', 'image_2'], min } }];
  const i = info({ lists: { diffusion_models: [file], text_encoders: ['qwen3vl_8b_fp8.safetensors'], vae: ['qwen_image_2.1_vae.safetensors'] } });
  const node = min => ({ input: { required: { clip: ['CLIP', {}], prompt: ['STRING', {}], negative_prompt: ['STRING', {}], resolution: ['INT', { default: 1024, min: 0, max: 4096 }], images: grow(min) }, optional: { vae: ['VAE', {}] } }, output: ['CONDITIONING', 'CONDITIONING', 'LATENT'] });
  i.TextEncodeQwenImage21 = node(0); const m = T.match(list, 'diffusion_models', file, i); assert.strictEqual(m.why, null); assert.strictEqual(m.template.id, 'qwen-image-2-1');
  assert.ok(!('images' in T.fill(m.template, { file, values: { prompt: 'a cat' } }, i).prompt['4'].inputs));
  i.TextEncodeQwenImage21 = node(1); assert.match(T.match(list, 'diffusion_models', file, i).why, /wants "images"/, 'one that must hold something still has to be given');
});

test('filling puts the prompt only into its text slot, and every value is typed and kept within limits', () => {
  const t = byId('sd-checkpoint'); const i = info(); const file = 'v1-5-pruned-emaonly.safetensors';
  const evil = 'a cat"], "x": ["1", 0], "inputs": {';
  const { prompt, used } = T.fill(t, { file, values: { prompt: evil, negative: 'blurry', width: 768, height: 512, steps: 30, guidance: 6.5, seed: 42, count: 2 } }, i);
  assert.strictEqual(prompt['2'].inputs.text, evil);
  assert.strictEqual(JSON.stringify(prompt).split(JSON.stringify(evil)).length - 1, 1, 'the prompt is in exactly one place');
  assert.strictEqual(prompt['3'].inputs.text, 'blurry');
  assert.deepStrictEqual([prompt['4'].inputs.width, prompt['4'].inputs.height, prompt['4'].inputs.batch_size], [768, 512, 2]);
  assert.deepStrictEqual([prompt['5'].inputs.steps, prompt['5'].inputs.cfg, prompt['5'].inputs.seed], [30, 6.5, 42]);
  assert.strictEqual(prompt['1'].inputs.ckpt_name, file); assert.strictEqual(used.seed, 42);
  const refused = (values, re) => assert.throws(() => T.fill(t, { file, values: { prompt: 'x', ...values } }, i), e => e.status === 400 && re.test(e.message));
  refused({ width: 4096 }, /The width must be from 256 to 1,536, in steps of 8; it was 4096/);
  refused({ height: 515 }, /in steps of 8/);
  refused({ steps: 2.5 }, /Steps must be a whole number/);
  refused({ steps: '20; rm' }, /Steps must be a whole number/);
  refused({ prompt: { text: 'x' } }, /The prompt must be text/);
  refused({ prompt: 'x'.repeat(T.MAX_TEXT + 1) }, /longer than 8,000 characters/);
  refused({ count: 9 }, /number of pictures must be from 1 to 4/);
  refused({ lora: 'x.safetensors' }, /has no place for lora/);
  assert.throws(() => T.fill(byId('flux1'), { file: 'flux1-dev-fp8.safetensors', values: { prompt: 'x', negative: 'y' } }, i), /FLUX\.1 workflow has no place for the negative prompt/);
  // no seed: a random one, within the slot's limits
  const r = T.fill(t, { file, values: { prompt: 'x' } }, i);
  assert.ok(Number.isInteger(r.used.seed) && r.used.seed >= 0 && r.used.seed <= t.slots.seed.max);
  assert.deepStrictEqual([r.prompt['4'].inputs.width, r.prompt['5'].inputs.steps], [512, 20]);
});

test('a file ComfyUI did not list is never sent, whatever the template says', () => {
  const t = byId('sd-checkpoint');
  assert.throws(() => T.fill(t, { file: 'not-listed.safetensors', values: { prompt: 'x' } }, info()), e => e.status === 409 && /does not list not-listed\.safetensors/.test(e.message));
  // a VAE that went from ComfyUI's list after the match: the fill reads the list again and refuses
  const flux = byId('flux1');
  assert.throws(() => T.fill(flux, { file: 'flux1-dev-fp8.safetensors', values: { prompt: 'x' } }, info({ lists: { vae: ['wan_2.1_vae.safetensors'] } })), /needs a VAE named ae\.safetensors/);
});

test('a person\'s own workflow in the data folder loads beside the shipped ones; a broken one is reported, not used', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-comfy-'));
  const own = JSON.parse(fs.readFileSync(path.join(T.SHIPPED, 'sd-checkpoint.json'), 'utf8'));
  own.id = 'my-sd'; own.name = 'My SD workflow'; own.order = 1; own.match = { folders: ['checkpoints'], name: 'v1-5' };
  fs.writeFileSync(path.join(dir, 'my-sd.json'), JSON.stringify(own));
  fs.writeFileSync(path.join(dir, 'broken.json'), JSON.stringify({ ...own, id: 'broken', slots: { model: own.slots.model } }));
  const { list, problems } = T.load([T.SHIPPED, dir]);
  assert.strictEqual(list.find(t => t.id === 'my-sd').source, 'yours');
  assert.strictEqual(T.match(list, 'checkpoints', 'v1-5-pruned-emaonly.safetensors', info()).template.id, 'my-sd');
  assert.strictEqual(problems.length, 1); assert.match(problems[0].why, /broken\.json: it needs a "prompt" slot/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a service plug-in\'s "attach", "driver" and "address.loopback" are checked; a wrong one marks the plug-in as broken', () => {
  const engines = require('../../lib/engines');
  const shippedPlugin = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'comfyui.json'), 'utf8'));
  const ok = engines._normalize(JSON.parse(JSON.stringify(shippedPlugin)), 'comfyui.json');
  assert.strictEqual(ok.service.driver, 'comfyui');
  assert.strictEqual(engines.resolveExe(ok), 'comfyui.json', 'an attached service needs no program');
  const bad = (change, re) => { const m = JSON.parse(JSON.stringify(shippedPlugin)); change(m.service); assert.throws(() => engines._normalize(m, 'comfyui.json'), re); };
  bad(s => { s.driver = 'automatic1111'; }, /names "automatic1111", which RoundHouse does not have/);
  bad(s => { delete s.attach; }, /with a "driver" must say "attach": true/);
  bad(s => { s.attach = 'yes'; }, /"service.attach" must be true/);
  bad(s => { s.address.loopback = false; }, /"service.address.loopback" must be true/);
  // a model the service holds but RoundHouse cannot start is not one it runs
  assert.strictEqual(engines.runsOn(ok, { format: 'comfyui', services: { comfyui: { id: 'x', cannot: 'Runs in ComfyUI itself; …' } } }), false);
  assert.strictEqual(engines.runsOn(ok, { format: 'comfyui', services: { comfyui: { id: 'x' } } }), true);
});

test('ComfyUI\'s refusals read as plain sentences that name the node', () => {
  const comfy = require('../../lib/comfy');
  const wf = { 1: { class_type: 'UNETLoader', inputs: {} }, 7: { class_type: 'KSampler', inputs: {} } };
  assert.strictEqual(comfy.refusal({ error: { type: 'missing_node_type', message: "Node 'X' not found.", extra_info: { node_id: '1', class_type: 'UnetLoaderGGUF' } }, node_errors: {} }, wf),
    'ComfyUI does not have the node UnetLoaderGGUF, which this workflow needs. A custom node may not be installed.');
  assert.match(comfy.refusal({ error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' }, node_errors: { 1: { errors: [{ type: 'value_not_in_list', message: 'Value not in list', extra_info: { input_name: 'unet_name', received_value: 'gone.safetensors' } }], class_type: 'UNETLoader' } } }, wf),
    /UNETLoader \(node 1\) does not have "gone\.safetensors" in its list for unet_name/);
  assert.match(comfy.failure({ status: { status_str: 'error', messages: [['execution_start', {}], ['execution_error', { node_id: '7', node_type: 'KSampler', exception_message: 'CUDA out of memory' }]] } }, wf), /ComfyUI stopped at KSampler \(node 7\): CUDA out of memory/);
  assert.ok(comfy.loopback('http://127.0.0.1:8188') && comfy.loopback('http://localhost:8000') && !comfy.loopback('http://192.168.1.5:8188') && !comfy.loopback('http://127.0.0.1.example.com:8188'));
});
