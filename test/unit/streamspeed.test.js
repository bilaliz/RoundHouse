'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { meter } = require('../../lib/streamspeed');
const piece = t => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: t } }] })}\n\n`;

test('the speed of an answer is counted as it passes, and falls to nothing when it stalls', () => {
  let t = 1000000; const m = meter(() => t);
  m.add(Buffer.from('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n: still here\n\n')); assert.equal(m.pieces, 0, 'nothing written yet'); assert.equal(m.now(), null);
  for (let k = 0; k < 250; k++) { m.add(Buffer.from(piece('word'))); t += 20; }   // 50 a second
  assert.ok(Math.abs(m.now() - 50) < 5, `${m.now()}`); assert.equal(m.tokens(), 250); assert.ok(Math.abs(m.now(2) - 100) < 10, 'two tokens in a piece');
  t += 5000; assert.equal(m.now(), 0);
});
test('a piece cut in two counts once, and pieces of many words count as several tokens', () => {
  let t = 5000; const m = meter(() => t), s = piece('hello'); m.add(Buffer.from(s.slice(0, 30))); assert.equal(m.pieces, 0); m.add(Buffer.from(s.slice(30))); assert.equal(m.pieces, 1);
  const big = meter(() => t); for (let k = 0; k < 10; k++) big.add(Buffer.from(piece('x'.repeat(45)))); assert.equal(big.tokens(), 100);
  const two = meter(() => t); for (let k = 0; k < 10; k++) two.add(Buffer.from(piece('y'.repeat(9)))); assert.equal(two.tokens(), 20, 'two in each'); assert.equal(two.tokens(1.5), 15, 'what the engine said before is trusted more');
});
