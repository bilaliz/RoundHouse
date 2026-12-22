'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { fitOf, pickEngine } = require('../../lib/features/codingtools');

const GB = 1024 ** 3;
test('how a model sits in memory: on the card, partly, not at all, not known', () => {
  const card = { totalMb: 8192 }, ram = { totalMb: 16384 };
  assert.strictEqual(fitOf({ size: 4 * GB }, card, ram), 'fits');
  assert.strictEqual(fitOf({ size: 10 * GB }, card, ram), 'partly');
  assert.strictEqual(fitOf({ size: 60 * GB }, card, ram), 'no');
  assert.strictEqual(fitOf({ size: 4 * GB }, null, ram), 'fits');
  assert.strictEqual(fitOf({ size: 20 * GB }, null, ram), 'no');
  assert.strictEqual(fitOf({ size: 0 }, card, ram), 'unknown');
  // one memory for everything: what is over the share still has to fit in the whole of it
  assert.strictEqual(fitOf({ size: 10 * GB }, { totalMb: 8192, unified: true }, { totalMb: 12288 }), 'no');
});

test('the engine Run would use: the fastest measured, the last used, the reference, one outside WSL', () => {
  const list = [{ id: 'a', exe: '/usr/bin/a' }, { id: 'llama-cpp', exe: '/usr/bin/b' }, { id: 'c', exe: 'wsl.exe' }]; const m = { format: 'gguf' };
  assert.strictEqual(pickEngine(m, [], null), null);
  assert.strictEqual(pickEngine(m, list, undefined).id, 'llama-cpp');
  assert.strictEqual(pickEngine(m, list, { lastEngine: 'c', engines: { c: { tps: 5 } } }).id, 'c');
  assert.strictEqual(pickEngine(m, list, { lastEngine: 'c', engines: { a: { tps: 50 }, c: { tps: 5 } } }).id, 'a');
  assert.strictEqual(pickEngine({ format: 'mlx' }, [list[2], list[0]], undefined).id, 'a');
});
