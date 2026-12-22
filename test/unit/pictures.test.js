'use strict';
// A plug-in's "pictures" (spec section 31): how each engine takes the Try page's picture settings.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const P = require('../../public/features/media-pictures.js');
const engines = require('../../lib/engines');
const comfy = require('../../lib/comfy');

const plugin = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
const values = { steps: '20', guidance: '5', negative: 'blurry', seed: '7', size: '768x768', count: 1 };

test('every shipped "pictures" block is well formed, and a malformed one marks the plug-in as broken', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', '..', 'engines')).filter(x => x.endsWith('.json'))) {
    const m = plugin(f.slice(0, -5)); if (m.pictures != null) assert.strictEqual(P.check(m.pictures), null, f);
  }
  const bad = [[[], /must be an object/], [{ names: { steps: 3 } }, /"names" cannot name "steps"/], [{ names: { colour: 'c' } }, /cannot name "colour"/],
    [{ limits: { steps: [9, 1] } }, /"limits" for "steps"/], [{ ignores: ['size'] }, /cannot list size/], [{ inPrompt: { tag: 'x', settings: ['count'] } }, /"inPrompt" needs/],
    [{ slots: 'yes' }, /"slots" must be true/], [{ colour: 1 }, /does not know/],
    [{ usual: [{ steps: 4 }] }, /needs "source"/], [{ usual: [{ seconds: 4, source: 'https://x.y' }] }, /does not know/], [{ ask: { http: 'GET http://evil', usual: { steps: 'a' } } }, /"ask" needs/], [{ ask: { http: 'GET /a', usual: { steps: '../x' } } }, /ask.usual/]];
  for (const [b, why] of bad) {
    assert.match(P.check(b), why);
    assert.throws(() => engines._normalize({ id: 'x', formats: ['gguf'], command: ['{exe}', '-m', '{model}', '--port', '{port}'], pictures: b }, 'x.json'), /Its "pictures"/);
  }
});

test('sd.cpp: steps, prompt strength, negative prompt and seed inside the prompt, as its server API reads them', () => {
  const { body } = P.request({ model: 'a', prompt: 'a cat', values }, plugin('sd-cpp'));
  assert.deepStrictEqual(body, { model: 'a', prompt: 'a cat <sd_cpp_extra_args>{"sample_params":{"sample_steps":20,"guidance":{"txt_cfg":5}},"negative_prompt":"blurry","seed":7}</sd_cpp_extra_args>', response_format: 'b64_json', output_format: 'png', size: '768x768', n: 1 });
});

test('vLLM-Omni and SGLang diffusion: num_inference_steps and guidance_scale; vLLM-Omni\'s own limits', () => {
  for (const id of ['vllm-omni', 'vllm-omni-wsl', 'vllm-omni-docker', 'sglang-diffusion', 'sglang-diffusion-wsl', 'sglang-diffusion-docker']) {
    const { body } = P.request({ model: 'a', prompt: 'a cat', values }, plugin(id));
    assert.deepStrictEqual(body, { model: 'a', prompt: 'a cat', response_format: 'b64_json', output_format: 'png', num_inference_steps: 20, guidance_scale: 5, negative_prompt: 'blurry', seed: 7, size: '768x768', n: 1 }, id);
  }
  const seeds = [1, 2].map(() => P.request({ model: 'a', prompt: 'x', values: { seed: '' } }, plugin('sglang-diffusion')).body.seed); assert.ok(seeds.every(Number.isInteger) && seeds[0] !== seeds[1], 'SGLang alone would use 42 each time');
  assert.throws(() => P.request({ model: 'a', prompt: 'x', values: { steps: 201 } }, { name: 'vLLM-Omni', ...plugin('vllm-omni') }), /Steps must be from 1 to 200 for vLLM-Omni/);
  assert.throws(() => P.request({ model: 'a', prompt: 'x', values: { count: 11 } }, plugin('vllm-omni')), /from 1 to 10/);
  assert.throws(() => P.request({ model: 'a', prompt: 'x', values: { guidance: 25 } }, plugin('vllm-omni')), /from 0 to 20/);
});

test('an engine with no block gets what the page always sent', () => {
  const { body } = P.request({ model: 'a', prompt: 'x', values }, { name: 'KoboldCpp' });
  assert.deepStrictEqual(body, { model: 'a', prompt: 'x', response_format: 'b64_json', output_format: 'png', steps: 20, cfg_scale: 5, negative_prompt: 'blurry', seed: 7, size: '768x768', n: 1 });
});

test('ComfyUI: each model\'s workflow says which settings it takes; one it lacks is greyed with the reason and not sent', () => {
  const eng = { name: 'ComfyUI', ...plugin('comfyui') };
  const { list } = comfy.templates();
  const flux = comfy.picturesOf(list.find(t => t.id === 'flux1')), sd = comfy.picturesOf(list.find(t => t.id === 'sd-checkpoint'));
  assert.deepStrictEqual(flux.has, ['seed', 'steps', 'guidance']);
  assert.deepStrictEqual(sd.has, ['negative', 'seed', 'steps', 'guidance']);
  const st = P.state('negative', eng, flux);
  assert.strictEqual(st.on, false); assert.match(st.why, /^RoundHouse's FLUX\.1 workflow has no place for it/);
  const { body, skipped } = P.request({ model: 'a', prompt: 'x', values }, eng, flux);
  assert.deepStrictEqual(skipped, ['negative']);
  assert.deepStrictEqual(body, { model: 'a', prompt: 'x', response_format: 'b64_json', output_format: 'png', steps: 20, cfg_scale: 5, seed: 7, size: '768x768', n: 1 }, 'the names the ComfyUI driver reads');
  assert.ok(P.state('negative', eng, sd).on);
  assert.strictEqual(P.state('steps', eng, null).on, false, 'no workflow known: nothing is sent blind');
  assert.deepStrictEqual(flux.limits.count, [1, 4]);
  assert.deepStrictEqual(flux.usual, { size: '1024x1024', steps: 20, guidance: 1 }, 'the workflow\'s own values');
  assert.strictEqual(comfy.picturesOf(list.find(t => t.id === 'flux1'), 'flux1-schnell.safetensors').usual.steps, 4, 'by the model file\'s name');
  assert.throws(() => P.request({ model: 'a', prompt: 'x', values: { count: 5 } }, eng, flux), /from 1 to 4/);
});
