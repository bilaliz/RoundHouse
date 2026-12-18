'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const { cleanSettings, reportOf } = require('../../lib/features/community');

test('settings keep plain options and values', () => {
  assert.deepStrictEqual(cleanSettings(['-ngl', '99', '--ctx-size', '32768', '-fa', 'on']), ['-ngl', '99', '--ctx-size', '32768', '-fa', 'on']);
});

test('settings drop paths, names, addresses and secrets', () => {
  const out = cleanSettings(['-m', 'C:\\Users\\you\\models\\x.gguf', '--host', '0.0.0.0', '--port', '8080', '--api-key', 'abc123',
    '--alias', 'my-model', '--hf-token=hf_secret', '--chat-template-file', '/home/user/t.jinja', '--threads', '8']);
  const text = out.join(' ');
  for (const bad of ['you', 'user', '0.0.0.0', '8080', 'abc123', 'my-model', 'hf_secret', '.jinja', '.gguf']) assert.ok(!text.includes(bad), `${bad} leaked: ${text}`);
  assert.ok(text.includes('--threads 8'));
});

test('options that change speed are kept by name only', () => {
  assert.deepStrictEqual(cleanSettings(['--draft-model', 'D:\\m\\draft.gguf', '--lora', 'x.safetensors']), ['--draft-model', '--lora']);
});

const run = { id: 'r1', startedAt: Date.UTC(2026, 11, 1), endedAt: Date.UTC(2026, 11, 1, 1), engine: 'llama-cpp', requests: [], settings: [] };

test('a model from a public repo is reported by its repo name', () => {
  const r = reportOf({ ...run, modelName: 'local-alias' }, { repo: 'unsloth/Qwen3-8B-GGUF', meta: { arch: 'qwen3', params: '8B' } }, 'salt');
  assert.strictEqual(r.model.repo, 'unsloth/Qwen3-8B-GGUF');
});

test('a private model is described without its name', { todo: 'day 7: private-model rule in the new compat/1 payload' }, () => {
  const r = reportOf({ ...run, modelName: 'acme-legal-finetune-v3' }, { meta: { arch: 'llama', params: '8B' } }, 'salt');
  assert.ok(!JSON.stringify(r).includes('acme-legal'), 'the local model name is sent');
});
