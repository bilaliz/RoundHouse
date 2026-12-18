'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { compatOf } = require('../../lib/features/community');

const run = { id: 'r1', engine: 'llama-cpp', engineVersion: '0.9.2', startedAt: Date.parse('2026-12-16T10:00:00Z'), endedAt: Date.parse('2026-12-16T10:30:00Z'), ended: 'stopped',
  gpu: 'NVIDIA GeForce RTX 4090', vramTotalMb: 24564, peakVramMb: 9000, quant: 'Q4_K_M', format: 'gguf', host: { os: 'linux' }, requests: [{ status: 200 }] };

test('the collector accepts exactly what the app sends, and refuses anything more', async () => {
  const { checkCompat } = await import('../../community/src/index.js');
  const row = compatOf(run, { repo: 'bartowski/x-GGUF', meta: {} }, 'salt');
  const ok = checkCompat(row);
  assert.notStrictEqual(typeof ok, 'string', ok);
  assert.strictEqual(typeof checkCompat({ ...row, tps: 88 }), 'string', 'a speed field is refused');
  assert.strictEqual(typeof checkCompat({ ...row, engine: { id: 'x', version: 'you@pc' } }), 'string', 'a build string with an @ is refused');
  assert.strictEqual(typeof checkCompat({ ...row, model: { repo: 'a/b', arch: 'llama' } }), 'string', 'a repo and a description together are refused');
  const priv = compatOf(run, { repo: 'jdoe/own-GGUF', meta: { arch: 'llama', params: '8B' } }, 'salt');
  assert.notStrictEqual(typeof checkCompat(priv), 'string');
});
