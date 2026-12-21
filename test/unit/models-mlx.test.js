'use strict';
// An MLX conversion (config.json with mlx-lm's "quantization" key) is the format "mlx", run only by engines that list it;
// a plain Hugging Face folder, and one quantized for transformers (quantization_config), stays "safetensors".
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { scan } = require('../../lib/models');
const engines = require('../../lib/engines');

const ROOT = path.join(__dirname, '..', 'fixtures', 'library', 'mlx');
const lib = scan([ROOT], ['gguf', 'safetensors']).models;
const model = name => { const m = lib.find(x => x.name === name); assert.ok(m, `${name} is in the library`); return m; };
const plugin = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));

test('MLX folders are the format mlx; plain and transformers-quantized folders stay safetensors', () => {
  assert.strictEqual(model('Qwen3-8B-4bit').format, 'mlx');
  assert.strictEqual(model('Llama-3.2-3B-Instruct-mlx').format, 'mlx');
  assert.strictEqual(model('Llama-3.2-3B-Instruct-mlx').quant, '8BIT', 'the bits from its config when the name does not say');
  assert.strictEqual(model('Qwen2.5-7B-Instruct-AWQ').format, 'safetensors');
  assert.strictEqual(model('Qwen3-8B').format, 'safetensors');
});

test('MLX LM server runs both kinds of folder; vLLM and other safetensors engines are not offered an MLX folder', () => {
  const mlxLm = plugin('mlx-lm'), vllm = plugin('vllm-wsl'), tei = plugin('tei');
  assert.deepStrictEqual(mlxLm.formats, ['safetensors', 'mlx']);
  assert.ok(engines.runsOn(mlxLm, model('Qwen3-8B-4bit')) && engines.runsOn(mlxLm, model('Qwen3-8B')));
  assert.ok(!engines.runsOn(vllm, model('Qwen3-8B-4bit')) && engines.runsOn(vllm, model('Qwen3-8B')));
  assert.ok(!engines.runsOn(tei, model('Qwen3-8B-4bit')));
  const others = fs.readdirSync(path.join(__dirname, '..', '..', 'engines')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
    .filter(id => (plugin(id).formats || []).includes('mlx'));
  assert.deepStrictEqual(others, ['mlx-lm'], 'only MLX engines list the format');
});

test('the dictionary explains the format mlx', () => {
  const G = require('../../lib/glossary').reader({ engines: () => [] });
  assert.strictEqual(G.lookup('mlx').title, 'MLX');
});
