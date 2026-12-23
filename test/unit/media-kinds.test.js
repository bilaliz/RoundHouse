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

test('speech: Kokoro and a vLLM-Omni TTS model land in Text to speech, whisper.cpp in Speech to text', () => {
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

const { canChat, chatModel, chatEngine } = require('../../public/features/media-kinds.js');
test('which models can chat: one rule for the Chat page, Explain\'s chooser, comparisons, tests and the default model', () => {
  const chat = { name: 'Qwen3-8B', format: 'safetensors', category: 'chat', meta: {} };
  const omni = { name: 'Qwen3-Omni-30B-A3B-Instruct', format: 'safetensors', category: 'chat', meta: { task: 'any-to-any' } };
  const comfyModel = { name: 'flux1-dev-fp8', format: 'comfyui', category: 'media', meta: {}, service: { engine: 'comfyui' } };
  // not chat: a TTS model and a picture model on vLLM-Omni, a ComfyUI or SGLang diffusion picture model, Kokoro, TEI
  assert.strictEqual(canChat({}, tts, plugin('vllm-omni')), false);
  assert.strictEqual(canChat({}, { ...tts, meta: {} }, plugin('vllm-omni')), false, 'by its name alone');
  assert.strictEqual(canChat({}, diffusers, plugin('vllm-omni')), false);
  assert.strictEqual(canChat({ serviceModel: 'diffusion_models/flux1-dev-fp8.safetensors' }, comfyModel, plugin('comfyui')), false);
  assert.strictEqual(canChat({}, diffusers, plugin('sglang-diffusion')), false);
  assert.strictEqual(canChat({ serviceModel: 'kokoro' }, { name: 'kokoro', format: 'kokoro', category: 'chat', meta: {} }, plugin('kokoro-fastapi-docker')), false);
  assert.strictEqual(canChat({}, { name: 'bge-m3', format: 'safetensors', category: 'embedding', meta: {} }, plugin('tei')), false);
  assert.strictEqual(canChat({ args: ['--embeddings'] }, { name: 'Qwen3-8B-Q4_K_M', format: 'gguf', category: 'chat', meta: {} }, plugin('llama-cpp')), false, 'started as an embedding server');
  // chat: an omni chat model on vLLM-Omni, a chat model on an engine with no tasks or with text tasks
  assert.strictEqual(canChat({}, omni, plugin('vllm-omni')), true);
  assert.strictEqual(canChat({}, chat, plugin('vllm')), true);
  assert.strictEqual(canChat({}, chat, plugin('mlx-lm')), true);
  assert.strictEqual(canChat({}, chat, null), true, 'an engine not known yet');
  // by themselves
  assert.ok(chatModel(chat) && chatModel(omni) && !chatModel(tts) && !chatModel(diffusers) && !chatModel({ name: 'jina-reranker-v2', category: 'embedding' }));
  assert.ok(chatEngine(plugin('vllm-omni')) && chatEngine(plugin('llama-cpp')) && !chatEngine(plugin('sglang-diffusion')) && !chatEngine(plugin('comfyui')) && !chatEngine(plugin('whisper-cpp')) && !chatEngine(plugin('sie')));
});

test('video models land in Videos, by their pipeline, their card or their name, and cannot chat; picture models stay in Images', () => {
  const m = (name, meta = {}, format = 'diffusers') => ({ name, format, category: format === 'diffusers' ? 'media' : 'chat', meta });
  const tab = (model, engine = 'sglang-diffusion', extra = {}) => [...kindsOf({ engine, ...extra }, model, plugin(engine))];
  for (const x of [m('Wan2.2-T2V-A14B-Diffusers'), m('my-folder', { pipeline: 'WanImageToVideoPipeline' }), m('ltx', { pipeline: 'LTXPipeline' }), m('x', { task: 'text-to-video' }), m('HunyuanVideo'), m('CogVideoX-5b'), m('MiniMax-H3')])
    for (const e of ['sglang-diffusion', 'vllm-omni']) { assert.deepStrictEqual(tab(x, e), ['videos'], `${x.name} on ${e}`); assert.strictEqual(canChat({ engine: e }, x, plugin(e)), false, x.name); }
  for (const x of [m('FLUX.2-dev', { pipeline: 'Flux2Pipeline' }), m('Qwen-Image'), m('some-folder')]) assert.deepStrictEqual(tab(x), ['images'], x.name);
  assert.deepStrictEqual(tab(m('wan2.2-t2v', {}, 'gguf'), 'localai'), ['videos'], 'an engine that names no tasks and says how it makes videos');
  for (const n of ['LLaVA-Video-7B-Qwen2', 'Video-LLaMA3-7B', 'Taiwan-LLM-7B', 'Qwen3-8B']) assert.ok(!tab(m(n, {}, 'gguf'), 'localai').includes('videos'), n);
});
