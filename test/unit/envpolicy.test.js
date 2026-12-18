'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { baseEnv } = require('../../lib/envpolicy');

const from = { PATH: '/bin', SystemRoot: 'C:\\Windows', CUDA_PATH: 'x', CUDA_PATH_V13_5: 'y', HF_HOME: 'h', OLLAMA_HOST: 'o',
  GITHUB_TOKEN: 'g', OPENAI_API_KEY: 'k', HTTPS_PROXY: 'p', HF_ENDPOINT: 'evil', PYTHONPATH: 'pp', PIP_INDEX_URL: 'i',
  NODE_OPTIONS: '--require evil', COR_ENABLE_PROFILING: '1', SWITCHBOARD_DATA: 'd', RANDOM_THING: 'r' };

test('engines get the system, graphics-card and model-cache variables', () => {
  const e = baseEnv(null, [], from);
  for (const k of ['PATH', 'SystemRoot', 'CUDA_PATH', 'CUDA_PATH_V13_5', 'HF_HOME']) assert.ok(k in e, k);
});

test('secrets, proxies, download redirects and code-loading variables are left out', () => {
  const e = baseEnv(null, [], from);
  for (const k of ['GITHUB_TOKEN', 'OPENAI_API_KEY', 'HTTPS_PROXY', 'HF_ENDPOINT', 'PYTHONPATH', 'PIP_INDEX_URL', 'NODE_OPTIONS', 'COR_ENABLE_PROFILING', 'SWITCHBOARD_DATA', 'RANDOM_THING', 'OLLAMA_HOST'])
    assert.ok(!(k in e), k);
});

test('a plug-in can ask for names and prefixes it needs', () => {
  const e = baseEnv({ envPass: ['OLLAMA_*', 'PYTHONPATH'] }, [], from);
  assert.strictEqual(e.OLLAMA_HOST, 'o'); assert.strictEqual(e.PYTHONPATH, 'pp');
});

test('the user can add names, but never ones that load code', () => {
  const e = baseEnv(null, ['HTTPS_PROXY', 'NODE_OPTIONS', 'SWITCHBOARD_*'], from);
  assert.strictEqual(e.HTTPS_PROXY, 'p'); assert.ok(!('NODE_OPTIONS' in e)); assert.ok(!('SWITCHBOARD_DATA' in e));
});

test('names match without regard to case, as Windows does', () => {
  const e = baseEnv(null, [], { Path: 'x', systemroot: 'y' });
  assert.deepStrictEqual(Object.keys(e).sort(), ['Path', 'systemroot']);
});
