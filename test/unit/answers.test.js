'use strict';
// "How it answers" (spec section 27): the user's answer settings, filled in only where a request has none of its own.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const answers = require('../../lib/answers');
const { apply } = answers;

const CHAT = '/v1/chat/completions', COMP = '/v1/completions', RESP = '/v1/responses';
const D = { temperature: 0.6, top_k: 100, max_tokens: 8192, system: 'Be brief.', stop: ['###'], reasoning_effort: 'high', seed: 7 };
const user = [{ role: 'user', content: 'hi' }];

test('chat: missing and null are filled, 0, false, "" and [] are the app\'s own', () => {
  const r = apply({ model: 'm', messages: user, temperature: null, top_k: 0, seed: false, stop: [] }, CHAT, D, null);
  assert.strictEqual(r.body.temperature, 0.6, 'null counts as missing');
  assert.strictEqual(r.body.top_k, 0);
  assert.strictEqual(r.body.seed, false);
  assert.deepStrictEqual(r.body.stop, []);
  assert.strictEqual(r.body.max_tokens, 8192);
  assert.deepStrictEqual(r.body.messages, [{ role: 'system', content: 'Be brief.' }, ...user]);
  assert.strictEqual(r.body.reasoning_effort, 'high');
  assert.deepStrictEqual(r.applied.map(a => a.field).sort(), ['max_tokens', 'reasoning_effort', 'system', 'temperature']);
  const s = apply({ model: 'm', messages: user, temperature: '' }, CHAT, { temperature: 0.6 }, null);
  assert.strictEqual(s.body.temperature, '', 'an empty string is set by the app');
});

test('chat: the app\'s own body is never changed, and applying twice changes nothing more', () => {
  const body = { model: 'm', messages: user };
  const frozen = JSON.stringify(body);
  const once = apply(body, CHAT, D, null);
  assert.strictEqual(JSON.stringify(body), frozen);
  const twice = apply(once.body, CHAT, D, null);
  assert.deepStrictEqual(twice.body, once.body);
  assert.deepStrictEqual(twice.applied, []);
});

test('chat: system prompt, max_completion_tokens and the thinking level only when the app said nothing', () => {
  for (const role of ['system', 'developer']) {
    const r = apply({ messages: [{ role, content: 'mine' }, ...user] }, CHAT, D, null);
    assert.strictEqual(r.body.messages.length, 2, role);
    assert.ok(!r.applied.some(a => a.field === 'system'));
  }
  assert.strictEqual(apply({ messages: user, max_completion_tokens: 50 }, CHAT, D, null).body.max_tokens, undefined);
  for (const own of [{ reasoning_effort: 'low' }, { reasoning: { effort: 'low' } }, { chat_template_kwargs: { enable_thinking: false } }, { chat_template_kwargs: { reasoning_effort: 'low' } }]) {
    const r = apply({ messages: user, ...own }, CHAT, D, null);
    assert.ok(!r.applied.some(a => a.field === 'reasoning_effort'), JSON.stringify(own));
    assert.strictEqual(r.body.reasoning_effort, own.reasoning_effort);
  }
  // a body with no messages list gets no system message
  assert.ok(!apply({ prompt: 'x' }, CHAT, { system: 'S' }, null).applied.length);
});

test('completions: the numbers and stop words only', () => {
  const r = apply({ prompt: 'x' }, COMP, D, null);
  assert.deepStrictEqual(Object.keys(r.body).sort(), ['max_tokens', 'prompt', 'seed', 'stop', 'temperature', 'top_k']);
  assert.deepStrictEqual(r.skipped.map(s => s.field).sort(), ['reasoning_effort', 'system']);
});

test('responses: max_output_tokens, instructions and reasoning.effort; fields Responses does not have are skipped', () => {
  const r = apply({ input: 'hi' }, RESP, { ...D, top_p: 0.9 }, null);
  assert.deepStrictEqual(r.body, { input: 'hi', temperature: 0.6, top_p: 0.9, max_output_tokens: 8192, instructions: 'Be brief.', reasoning: { effort: 'high' } });
  assert.deepStrictEqual(r.skipped.map(s => s.field).sort(), ['seed', 'stop', 'top_k']);
  const own = apply({ input: 'hi', instructions: 'mine', max_output_tokens: 10, reasoning: { summary: 'auto' } }, RESP, D, null);
  assert.strictEqual(own.body.instructions, 'mine');
  assert.strictEqual(own.body.max_output_tokens, 10);
  assert.deepStrictEqual(own.body.reasoning, { summary: 'auto', effort: 'high' }, 'a reasoning object without effort gets the level');
  assert.deepStrictEqual(apply({ input: 'hi', reasoning: { effort: 'low' } }, RESP, D, null).body.reasoning, { effort: 'low' });
});

test('only the three paths, only JSON objects', () => {
  for (const p of ['/v1/embeddings', '/v1/audio/speech', '/v1/images/generations', '/v1/rerank', '/v1/models']) assert.deepStrictEqual(apply({ input: 'x' }, p, D, null).applied, []);
  assert.deepStrictEqual(apply([1], CHAT, D, null).applied, []);
  assert.deepStrictEqual(apply({ messages: user }, CHAT, {}, null).applied, []);
});

test('a plug-in\'s rename, ignores and limits apply to RoundHouse\'s values only, never to the app\'s', () => {
  const plugin = { rename: { repeat_penalty: 'repetition_penalty' }, ignores: ['min_p'], limits: { top_k: [0, 64] }, thinking: { effort: { field: 'reasoning_effort', values: ['low', 'high'] } } };
  const d = { repeat_penalty: 1.1, min_p: 0.05, top_k: 100, reasoning_effort: 'medium' };
  const r = apply({ messages: user }, CHAT, d, plugin);
  assert.strictEqual(r.body.repetition_penalty, 1.1);
  assert.strictEqual(r.body.repeat_penalty, undefined);
  assert.strictEqual(r.body.min_p, undefined);
  assert.strictEqual(r.body.top_k, 64);
  assert.strictEqual(r.body.reasoning_effort, undefined);
  assert.deepStrictEqual(r.skipped, [{ field: 'min_p', why: 'the engine ignores it' }, { field: 'reasoning_effort', why: 'the engine does not know the level "medium"' }]);
  // the app's own fields: not renamed, not clamped, not dropped
  const app = apply({ messages: user, repeat_penalty: 1.3, min_p: 0.2, top_k: 500, reasoning_effort: 'medium' }, CHAT, d, plugin);
  assert.deepStrictEqual([app.body.repeat_penalty, app.body.repetition_penalty, app.body.min_p, app.body.top_k, app.body.reasoning_effort], [1.3, undefined, 0.2, 500, 'medium']);
  assert.ok(!apply({ messages: user, repetition_penalty: 1.2 }, CHAT, d, plugin).applied.some(a => a.field === 'repeat_penalty'), 'the engine\'s own name counts as set');
  // "off": the fields that turn thinking off, for "none"
  const off = apply({ messages: user }, CHAT, { reasoning_effort: 'none' }, { thinking: { effort: { field: 'reasoning_effort' }, off: { chat_template_kwargs: { enable_thinking: false } } } });
  assert.deepStrictEqual(off.body.chat_template_kwargs, { enable_thinking: false });
});

test('the header names what was used, never the prompt', () => {
  const r = apply({ messages: user }, CHAT, D, null);
  const hdr = answers.header(r.applied);
  assert.match(hdr, /temperature=0\.6/); assert.match(hdr, /max_tokens=8192/); assert.match(hdr, /system=yes/); assert.match(hdr, /stop=yes/);
  assert.ok(!hdr.includes('Be brief') && !hdr.includes('###'));
});

test('settings are checked; empty means not set; the model\'s own win over every model\'s', () => {
  assert.deepStrictEqual(answers.clean({ temperature: '0.6', top_k: '', stop: 'a\n\nb', system: '  ', max_tokens: 8192 }), { temperature: 0.6, stop: ['a', 'b'], max_tokens: 8192 });
  assert.throws(() => answers.clean({ temperature: 9 }), /Temperature must be from 0 to 5/);
  assert.throws(() => answers.clean({ top_k: 1.5 }), /whole number/);
  assert.throws(() => answers.clean({ colour: 1 }), /not an answer setting/);
  assert.throws(() => answers.clean({ reasoning_effort: 'very high' }), /one word/);
  assert.throws(() => answers.clean([1]), /must be an object/);
  const config = { answers: { all: { temperature: 0.7, system: 'All' }, models: { m1: { temperature: 0.2 } } } };
  assert.deepStrictEqual(answers.forModel(config, 'm1'), { temperature: 0.2, system: 'All' });
  assert.deepStrictEqual(answers.forModel(config, 'other'), { temperature: 0.7, system: 'All' });
  assert.deepStrictEqual(answers.forModel({}, 'x'), {});
});

test('a plug-in\'s "answers" block is checked', () => {
  assert.strictEqual(answers.checkPlugin({ rename: { repeat_penalty: 'repetition_penalty' }, ignores: [], limits: { top_k: [0, 64] }, thinking: { effort: { field: 'reasoning_effort', values: ['low'] } }, checked: '1.2.21' }), null);
  assert.match(answers.checkPlugin({ ignores: ['colour'] }), /"ignores"/);
  assert.match(answers.checkPlugin({ limits: { top_k: [64, 0] } }), /"limits"/);
  assert.match(answers.checkPlugin({ rename: { system: 'x' } }), /"rename"/);
  assert.match(answers.checkPlugin({ thinking: { effort: {} } }), /"thinking.effort"/);
  assert.match(answers.checkPlugin([]), /object/);
});
