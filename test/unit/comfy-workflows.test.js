'use strict';
// A person's own ComfyUI workflows (spec section 35.5): what a file is, which inputs are the prompt, the seed and so on,
// what a ComfyUI lacks for one, and that a workflow is only ever data.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const W = require('../../lib/comfy/workflows');
const T = require('../../lib/comfy/templates');
const fake = require('../fake-comfyui');

const n = (class_type, inputs, title) => ({ class_type, inputs, ...(title ? { _meta: { title } } : {}) });
const SD = () => ({
  4: n('CheckpointLoaderSimple', { ckpt_name: 'v1-5-pruned-emaonly.safetensors' }),
  6: n('CLIPTextEncode', { text: 'a bottle', clip: ['4', 1] }, 'Positive'), 7: n('CLIPTextEncode', { text: 'text, watermark', clip: ['4', 1] }),
  5: n('EmptyLatentImage', { width: 640, height: 512, batch_size: 1 }),
  3: n('KSampler', { seed: 42, steps: 20, cfg: 8, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] }),
  8: n('VAEDecode', { samples: ['3', 0], vae: ['4', 2] }), 9: n('SaveImage', { filename_prefix: 'x', images: ['8', 0] }) });
const at = g => Object.fromEntries(Object.entries(W.guess(g).slots).map(([k, s]) => [k, s.at.map(a => a.join('.')).join(' ')]));
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]); };
const withText = (...parts) => Buffer.concat([fake.PNG.subarray(0, 33), ...parts, fake.PNG.subarray(33)]);
const refused = (buf, re) => assert.throws(() => W.read(Buffer.from(buf)), e => e.status === 400 && re.test(e.message));

test('a file is recognised for what it is; the wrong kind says how to get the right one', () => {
  assert.strictEqual(W.read(Buffer.from(`\uFEFF${JSON.stringify(SD())}`)).from, 'file');
  assert.strictEqual(W.read(Buffer.from(JSON.stringify({ prompt: SD(), client_id: 'x' }))).kind, 'graph', 'what an app posts to ComfyUI');
  assert.strictEqual(W.read(Buffer.from(JSON.stringify({ id: 'x', workflow: SD(), slots: {} }))).kind, 'template');
  refused(JSON.stringify({ last_node_id: 9, nodes: [], links: [], version: 0.4 }), /as ComfyUI's window saves it.*Export \(API\)/);
  refused('hello', /does not hold JSON/); refused('{"a":1}', /not a ComfyUI workflow/); refused('', /empty/);
  refused(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), /Only a PNG/);
  refused(JSON.stringify(Object.fromEntries(Array.from({ length: 501 }, (_, k) => [k, n('X', {})]))), /more than 500 nodes/);
  refused(' '.repeat((2 << 20) + 1), /larger than 2 MB/);
});
test('the workflow is read from a picture ComfyUI saved, however it was written', () => {
  const text = JSON.stringify(SD());
  for (const c of [chunk('tEXt', Buffer.from(`prompt\0${text}`)), chunk('zTXt', Buffer.concat([Buffer.from('prompt\0\0'), zlib.deflateSync(text)])), chunk('iTXt', Buffer.concat([Buffer.from('prompt\0\x01\0\0\0'), zlib.deflateSync(text)]))])
    assert.deepStrictEqual(W.read(withText(c)), { kind: 'graph', graph: SD(), from: 'picture' });
  refused(fake.PNG, /holds no ComfyUI workflow/); refused(withText(chunk('tEXt', Buffer.from('workflow\0{"nodes":[]}'))), /only in the form ComfyUI's window opens/);
  refused(withText(chunk('zTXt', Buffer.concat([Buffer.from('prompt\0\0'), zlib.deflateSync(Buffer.alloc(20 << 20, 32))]))), /holds no ComfyUI workflow/);
  const cut = withText(chunk('tEXt', Buffer.from(`prompt\0${text}`))); refused(cut.subarray(0, 200), /holds no/);
});
test('the prompt, negative prompt, seed, size, steps, strength, count and model of a usual workflow', () => {
  assert.deepStrictEqual(at(SD()), { prompt: '6.text', negative: '7.text', guidance: '3.cfg', seed: '3.seed', steps: '3.steps', width: '5.width', height: '5.height', count: '5.batch_size', model: '4.ckpt_name' });
  const g = W.guess(SD()); assert.deepStrictEqual([g.output, g.makes, g.slots.width.default, g.slots.seed.default], ['9', 'pictures', 640, undefined]);
  // the prompts swapped in the file: followed by link, not by order or name
  const s = SD(); s[3].inputs.positive = ['7', 0]; s[3].inputs.negative = ['6', 0]; assert.deepStrictEqual([at(s).prompt, at(s).negative], ['7.text', '6.text']);
});
test('values that come from another node are found where they really are', () => {
  const g = SD(); g[20] = n('PrimitiveStringMultiline', { value: 'a fox' }); g[21] = n('PrimitiveInt', { value: 9 }); g[6].inputs.text = ['20', 0]; g[3].inputs.seed = ['21', 0];
  assert.deepStrictEqual([at(g).prompt, at(g).seed], ['20.value', '21.value']);
  // through a node with both sides, each side stays its own; a LoRA is not the model
  const c = SD(); c[30] = n('ControlNetApplyAdvanced', { positive: ['6', 0], negative: ['7', 0], strength: 1 }); c[3].inputs.positive = ['30', 0]; c[3].inputs.negative = ['30', 1]; c[31] = n('LoraLoader', { lora_name: 'a.safetensors', model: ['4', 0], clip: ['4', 1] }); c[3].inputs.model = ['31', 0];
  assert.deepStrictEqual([at(c).prompt, at(c).negative, at(c).model], ['6.text', '7.text', '4.ckpt_name']);
});
test('a "custom" sampler with its parts in nodes of their own; a run split over two samplers keeps its steps', () => {
  const g = { 1: n('UNETLoader', { unet_name: 'flux1-dev-fp8.safetensors', weight_dtype: 'default' }), 2: n('CLIPTextEncode', { text: 'a cat', clip: ['9', 0] }), 3: n('FluxGuidance', { guidance: 3.5, conditioning: ['2', 0] }), 4: n('BasicGuider', { model: ['1', 0], conditioning: ['3', 0] }),
    5: n('RandomNoise', { noise_seed: 5 }), 6: n('BasicScheduler', { steps: 25, denoise: 1, scheduler: 'simple', model: ['1', 0] }), 7: n('EmptySD3LatentImage', { width: 1024, height: 1024, batch_size: 1 }), 8: n('SamplerCustomAdvanced', { noise: ['5', 0], guider: ['4', 0], sampler: ['10', 0], sigmas: ['6', 0], latent_image: ['7', 0] }),
    9: n('DualCLIPLoader', { clip_name1: 'a', clip_name2: 'b', type: 'flux' }), 10: n('KSamplerSelect', { sampler_name: 'euler' }), 11: n('VAEDecode', { samples: ['8', 0], vae: ['12', 0] }), 12: n('VAELoader', { vae_name: 'ae.safetensors' }), 13: n('SaveImage', { images: ['11', 0], filename_prefix: 'x' }) };
  assert.deepStrictEqual(at(g), { prompt: '2.text', guidance: '3.guidance', seed: '5.noise_seed', steps: '6.steps', width: '7.width', height: '7.height', count: '7.batch_size', model: '1.unet_name' });
  const s = SD(); const adv = (o, latent) => n('KSamplerAdvanced', { add_noise: 'enable', noise_seed: 7, steps: 20, cfg: 3, start_at_step: 0, end_at_step: 10, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: latent, ...o });
  s[3] = adv({}, ['5', 0]); s[33] = adv({ add_noise: 'disable', noise_seed: 0, start_at_step: 10, end_at_step: 10000 }, ['3', 0]); s[8].inputs.samples = ['33', 0];
  assert.strictEqual(at(s).seed, '3.noise_seed', 'the sampler that adds the noise'); assert.strictEqual(at(s).steps, undefined);
});
test('a workflow that starts from a picture, one that makes a video, and one with loops or nonsense in it', () => {
  const g = SD(); delete g[5]; g[40] = n('LoadImage', { image: 'example.png' }); g[41] = n('VAEEncode', { pixels: ['40', 0], vae: ['4', 2] }); g[3].inputs.latent_image = ['41', 0];
  assert.strictEqual(at(g).image, '40.image'); assert.strictEqual(at(g).width, undefined);
  const v = SD(); v[5] = n('EmptyHunyuanLatentVideo', { width: 640, height: 640, length: 81, batch_size: 1 }); v[9] = n('SaveVideo', { video: ['10', 0], filename_prefix: 'v' }); v[10] = n('CreateVideo', { images: ['8', 0], fps: 16 });
  const x = W.guess(v); assert.strictEqual(x.makes, 'videos'); assert.strictEqual(x.slots.count, undefined); assert.strictEqual(x.slots.seconds.default, 5);
  T.check({ id: 'v', name: 'V', makes: x.makes, slots: x.slots, output: x.output, workflow: v });
  const loop = { 1: n('A', { x: ['2', 0], images: ['2', 0] }), 2: n('B', { x: ['1', 0] }), 3: n('SaveImage', { images: ['1', 0] }), constructor: n('__proto__', { toString: 'x' }) };
  assert.doesNotThrow(() => W.guess(loop)); assert.deepStrictEqual(W.missing({ workflow: loop }, {}).map(m => m.kind), ['node', 'node', 'node', 'node']);
});
test('a guess always makes a workflow that passes the check a hand-written one does, and an input can be chosen instead', () => {
  const g = SD(); const x = W.guess(g); const t = T.check({ id: 'a', name: 'A', makes: x.makes, slots: x.slots, output: x.output, workflow: g });
  const info = fake.nodes(); const { prompt } = T.fill(t, { file: null, values: { prompt: 'a "dog"', seed: 3, width: 512, height: 512 } }, info);
  const want = SD(); want[6].inputs.text = 'a "dog"'; want[3].inputs.seed = 3; want[5].inputs.width = 512;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(prompt)), JSON.parse(JSON.stringify(want)), 'nothing but the slots changed');
  assert.deepStrictEqual(W.slotFor(g, 'steps', '3', 'steps').at, [['3', 'steps']]);
  assert.throws(() => W.slotFor(g, 'steps', '6', 'text'), /does not hold a whole number/); assert.throws(() => W.slotFor(g, 'prompt', '6', 'clip'), /not in the workflow/); assert.throws(() => W.slotFor(g, 'prompt', 'x', 'y'), /not in the workflow/);
  assert.throws(() => W.slotFor(g, 'constructor', '6', 'text'), /not something/);
  assert.ok(W.inputs(g).some(i => i.title === 'Positive' && i.input === 'text') && !W.inputs(g).some(i => i.input === 'clip'));
});
test('what a ComfyUI lacks, and which nodes are not its own', () => {
  const g = SD(); g[4].inputs.ckpt_name = 'gone.safetensors'; g[3].inputs.sampler_name = 'nope'; g[50] = n('FancySharpen', { image: ['8', 0] }); g[51] = n('FancySharpen', { image: ['50', 0] });
  const info = fake.nodes(); const t = { workflow: g, slots: {}, swap: [] };
  assert.deepStrictEqual(W.missing(t, info).map(m => m.kind).sort(), ['choice', 'model', 'node']);
  for (const k of Object.keys(info)) info[k].python_module = 'nodes'; info.VAEDecode.python_module = 'comfy_extras.nodes_x'; info.SaveImage.python_module = 'comfy_api_nodes.nodes_y'; delete info.EmptyLatentImage.python_module; info.FancySharpen = { python_module: 'custom_nodes.fancy-pack' };
  assert.deepStrictEqual(W.foreign(t, info).sort((a, b) => a.class.localeCompare(b.class)), [{ class: 'EmptyLatentImage', from: null, paid: false }, { class: 'FancySharpen', from: 'fancy-pack', paid: false }, { class: 'SaveImage', from: 'comfy_api_nodes.nodes_y', paid: true }]);
});
test('a form with a picture in it', () => {
  const b = 'xx'; const f = W.multipart(Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nh\u00e9llo\r\n--${b}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), fake.PNG, Buffer.from(`\r\n--${b}--\r\n`)]), `multipart/form-data; boundary=${b}`);
  assert.strictEqual(f.fields.prompt, 'h\u00e9llo'); assert.ok(f.files[0].buf.equals(fake.PNG)); assert.strictEqual(W.pictureType(f.files[0].buf), 'png'); assert.strictEqual(W.pictureType(Buffer.from('<svg xmlns="x"></svg>')), null);
  assert.strictEqual(W.multipart(Buffer.from('x'), 'text/plain'), null);
});
