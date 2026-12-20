'use strict';
const test = require('node:test');
const assert = require('node:assert');
const typical = require('../../lib/typical');

test('context length offers sizes from 2K up to 1M tokens, in fine steps, for every common flag name', () => {
  for (const flag of ['--ctx-size', '-c', '--n-ctx', '--max-ctx', '--context', '--max-context-tokens', '--max-model-len', '--contextsize']) {
    const t = typical.annotate([{ flag, aliases: flag === '-c' ? ['--ctx-size'] : [] }])[0].typical;
    assert.ok(t, `${flag} has sizes`);
    assert.strictEqual(t[0][0], '2048'); assert.strictEqual(t.at(-1)[0], '1048576'); assert.strictEqual(t.at(-1)[1], '1M tokens');
    const n = t.map(([v]) => +v);
    assert.deepStrictEqual(n, [...n].sort((a, b) => a - b), 'in size order');
    for (let i = 1; i < n.length; i++) assert.ok(n[i] / n[i - 1] <= 2, `no gap wider than double: ${n[i - 1]} to ${n[i]}`);
    assert.ok(n.includes(131072) && n.includes(196608) && n.includes(786432), 'steps between the powers of two');
  }
  for (const flag of ['--context-shift', '--ctx-checkpoints']) assert.strictEqual(typical.forFlag(flag), null, `${flag} is not a size`);
});
