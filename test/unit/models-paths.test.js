'use strict';
// Folder names say a model belongs to a picture tool (ComfyUI's diffusion_models, checkpoints, vae…) only below the
// model folder the person added, or when that folder is itself one of them; never the folders above it.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { scan } = require('../../lib/models');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-paths-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const file = rel => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); return p; };
const folder = (rel, cfg) => { const d = path.join(tmp, rel); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify(cfg)); fs.writeFileSync(path.join(d, 'model.safetensors'), ''); };
const kinds = root => Object.fromEntries(scan([path.join(tmp, root)], ['gguf', 'safetensors']).models.map(m => [m.name, m.category]));

test('a library under a folder named comfyui (or clip, vae…) keeps its chat models as chat', () => {
  file('D/comfyui/models/llm/Qwen3-8B-Q4_K_M.gguf');
  folder('D/comfyui/models/llm/Qwen3-4B', { architectures: ['Qwen3ForCausalLM'], model_type: 'qwen3' });
  assert.deepStrictEqual(kinds('D/comfyui/models/llm'), { 'Qwen3-8B-Q4_K_M': 'chat', 'Qwen3-4B': 'chat' });
  file('home/clip/models/Llama-3.2-3B-Q8_0.gguf');
  assert.deepStrictEqual(kinds('home/clip/models'), { 'Llama-3.2-3B-Q8_0': 'chat' });
});

test('ComfyUI\'s own model tree still comes out as pictures', () => {
  // the root above ComfyUI's folder: models/comfyui/diffusion_models/x
  file('A/models/comfyui/diffusion_models/mymodel-Q4_K_M.gguf');
  file('A/models/chat/Qwen3-8B-Q4_K_M.gguf');
  assert.deepStrictEqual(kinds('A/models'), { 'mymodel-Q4_K_M': 'media', 'Qwen3-8B-Q4_K_M': 'chat' });
  // the root is ComfyUI's models folder: the telling folder is the first one below it
  file('B/ComfyUI/models/diffusion_models/othermodel-Q8_0.gguf');
  file('B/ComfyUI/models/text_encoders/encoder-Q8_0.gguf');
  file('B/ComfyUI/models/llm/Qwen3-1.7B-Q8_0.gguf');
  assert.deepStrictEqual(kinds('B/ComfyUI/models'), { 'othermodel-Q8_0': 'media', 'encoder-Q8_0': 'media', 'Qwen3-1.7B-Q8_0': 'chat' });
  // the root is a picture folder itself: its own name counts, nothing above it
  file('C/comfyui/models/checkpoints/somecheckpoint-Q8_0.gguf');
  assert.deepStrictEqual(kinds('C/comfyui/models/checkpoints'), { 'somecheckpoint-Q8_0': 'media' });
});
