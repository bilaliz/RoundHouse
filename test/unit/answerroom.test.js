'use strict';
// How long an answer may be when RoundHouse asks (lib/answerroom.js), and when one that will not end is stopped.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../../lib/answerroom');

const ask = text => [{ role: 'user', content: text }];

test('an answer gets the room the running model has left after the prompt', () => {
  const model = { meta: { ctx: 262144 } };
  assert.strictEqual(R.roomFor({ reported: { context: 131072 }, asked: { context: 8192 } }, model, ask('x'.repeat(4000))), 131072 - 1000 - R.LEAST, 'what the engine says wins');
  assert.strictEqual(R.roomFor({ asked: { context: 8192 } }, model, ask('hi')), 8192 - 1 - R.LEAST, 'else what it was started with');
  assert.strictEqual(R.roomFor({ values: { '-c': '8192' } }, model, ask('hi')), 8192 - 1 - R.LEAST, 'also where the plug-in does not name its context setting');
  assert.strictEqual(R.roomFor({}, model, ask('hi')), 16384, 'an engine that says nothing gets the usual length');
  assert.strictEqual(R.roomFor({}, { meta: { ctx: 4096 } }, ask('hi')), 4096 - 1 - R.LEAST, 'or the model\'s own limit when lower');
  assert.strictEqual(R.roomFor({}, null, ask('hi')), 16384);
  assert.strictEqual(R.roomFor({ asked: { context: 2048 } }, model, ask('x'.repeat(9000))), R.LEAST, 'never nothing');
});

test('a length somebody typed is kept, and nothing typed means none', () => {
  assert.deepStrictEqual([R.chosen('8192'), R.chosen(1), R.chosen(1e12)], [8192, 1, 1048576]);
  assert.deepStrictEqual([R.chosen(undefined), R.chosen(''), R.chosen(0), R.chosen('words')], [null, null, null, null]);
});

test('a refusal over the length is asked again shorter, any other is not', () => {
  assert.strictEqual(R.shorter(16384, 400, 'This model\'s maximum context length is 8192 tokens'), 4096);
  assert.strictEqual(R.shorter(R.LEAST, 400, 'maximum context length'), null);
  assert.strictEqual(R.shorter(16384, 400, 'tools are not supported'), null);
  assert.strictEqual(R.shorter(16384, 500, 'context'), null);
});

test('only text that repeats itself is called a loop', () => {
  assert.strictEqual(R.looping(`A good start. ${'I should check that again. '.repeat(400)}`), true);
  assert.strictEqual(R.looping('I should check that again. '.repeat(20)), false, 'too short to tell');
  assert.strictEqual(R.looping(Array.from({ length: 3000 }, (_, i) => i).join(' ')), false, 'counting is not repeating');
  assert.strictEqual(R.looping(Array.from({ length: 300 }, (_, i) => `| row ${i} | 0 | 0 | 0 |`).join('\n')), false, 'nor is a table');
});

test('an answer that loops, or never ends, is stopped and what it wrote is kept', async () => {
  const loop = new AbortController(), a = R.watch(loop, { quietMs: 60000 });
  for (let i = 0; i < 1000 && !loop.signal.aborted; i++) a.wrote('and again and again ');
  assert.deepStrictEqual([a.why, a.kept(), loop.signal.aborted], ['loop', true, true]); a.done();
  const long = new AbortController(), b = R.watch(long, { quietMs: 60000, totalMs: 20 });
  const quiet = new AbortController(), c = R.watch(quiet, { quietMs: 20 });
  await new Promise(r => setTimeout(r, 150));
  assert.deepStrictEqual([b.why, b.kept()], ['time', true]); assert.deepStrictEqual([c.why, c.kept()], ['quiet', false]); b.done(); c.done();
  const mine = new AbortController(), d = R.watch(mine, { quietMs: 60000 }); mine.abort(); d.done();
  assert.strictEqual(d.kept(), false, 'a cancel by the user is not one of these');
});
