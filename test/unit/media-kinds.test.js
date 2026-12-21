'use strict';
// Which Try tab a running model lands in (public/features/media-kinds.js, shared by the window and the server): from the
// engine's plug-in "tasks" and the model's own kind, with the shipped plug-ins as they are.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { kindsOf } = require('../../public/features/media-kinds.js');
const server = require('../../lib/features/media.js');

const plugin = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
const tabs = (engine, model, i = {}) => [...kindsOf({ engine, ...i }, model, plugin(engine))].sort();

const diffusers = { name: 'Z-Image-Turbo', format: 'diffusers', category: 'media', meta: {} };
const tts = { name: 'Qwen3-TTS-12Hz-1.7B-CustomVoice', format: 'safetensors', category: 'chat', meta: { task: 'text-to-speech' } };

test('picture models: ComfyUI, sd.cpp, vLLM-Omni and SGLang diffusion all land in Images', () => {
  assert.deepStrictEqual(tabs('comfyui', { name: 'flux1-dev', format: 'comfyui', category: 'media', meta: {}, service: { engine: 'comfyui' } }, { serviceModel: 'diffusion_models/flux1-dev.safetensors' }), ['images']);
  assert.deepStrictEqual(tabs('sd-cpp', { name: 'sd-v1-5-Q8_0', format: 'gguf', category: 'media', meta: {} }), ['images']);
  for (const e of ['vllm-omni', 'vllm-omni-wsl', 'vllm-omni-docker', 'sglang-diffusion', 'sglang-diffusion-wsl', 'sglang-diffusion-docker']) assert.deepStrictEqual(tabs(e, diffusers), ['images'], e);
});

test('speech: Kokoro and a vLLM-Omni TTS model land in Speak, whisper.cpp in Transcribe', () => {
  assert.deepStrictEqual(tabs('kokoro-fastapi-docker', { name: 'kokoro', format: 'kokoro', category: 'chat', meta: {}, service: { engine: 'kokoro-fastapi-docker' } }, { serviceModel: 'kokoro' }), ['speak']);
  assert.deepStrictEqual(tabs('vllm-omni-wsl', tts), ['speak'], 'its card says text-to-speech');
  assert.deepStrictEqual(tabs('vllm-omni', { ...tts, meta: {} }), ['speak'], 'no card: its name says TTS');
  assert.deepStrictEqual(tabs('whisper-cpp', { name: 'ggml-large-v3-turbo', format: 'bin', category: 'speech', meta: {} }), ['speech']);
});

test('nothing else changes place', () => {
  assert.deepStrictEqual(tabs('vllm-omni', { name: 'Qwen3-Omni-30B-A3B-Instruct', format: 'safetensors', category: 'chat', meta: { task: 'any-to-any' } }), [], 'an omni chat model is for Chat');
  assert.deepStrictEqual(tabs('llama-cpp', { name: 'Qwen3-8B-Q4_K_M', format: 'gguf', category: 'chat', meta: {} }), []);
  assert.deepStrictEqual(tabs('llama-cpp', { name: 'nomic-embed-text-v1.5', format: 'gguf', category: 'embedding', meta: {} }, { args: ['--embeddings'] }), ['embeddings']);
  assert.deepStrictEqual(tabs('koboldcpp', { name: 'Qwen3-8B', format: 'gguf', category: 'chat', meta: {} }, { args: ['--sdmodel', 'x.safetensors'] }), ['images']);
  assert.deepStrictEqual(tabs('tei', { name: 'bge-m3', format: 'safetensors', category: 'embedding', meta: {} }), ['embeddings']);
  assert.deepStrictEqual(tabs('sie', { name: 'UAE-Large-V1', format: 'safetensors', category: 'embedding', meta: {} }), ['embeddings']);
  assert.deepStrictEqual(tabs('vllm', { name: 'Qwen3-8B', format: 'safetensors', category: 'chat', meta: {} }), []);
});

test('the server decides as the window does', () => {
  assert.deepStrictEqual([...server.kindsOf({ engine: 'sglang-diffusion' }, diffusers, plugin('sglang-diffusion'))], ['images']);
  assert.deepStrictEqual([...server.kindsOf({ engine: 'vllm-omni' }, tts, plugin('vllm-omni'))], ['speak']);
});
