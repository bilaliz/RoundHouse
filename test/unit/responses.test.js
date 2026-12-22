'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { toChat, writer, Refused } = require('../../lib/responses');

const msg = (role, text) => ({ type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] });
const chat = (b, before) => toChat({ model: 'm', ...b }, before).chat;

test('instructions and the first developer messages become one system message; later ones stay in the talk', () => {
  const c = chat({ instructions: 'Be short.', input: [msg('developer', 'Rules.'), msg('user', 'Where'), msg('user', 'am I?'), msg('assistant', 'Here.'), msg('developer', 'New rule.'), msg('user', 'And now?')] });
  assert.deepStrictEqual(c.messages, [{ role: 'system', content: 'Be short.\n\nRules.' }, { role: 'user', content: 'Where\n\nam I?' }, { role: 'assistant', content: 'Here.' }, { role: 'user', content: 'New rule.\n\nAnd now?' }]);
  assert.deepStrictEqual(chat({ input: 'hi' }).messages, [{ role: 'user', content: 'hi' }]);
  assert.deepStrictEqual([c.stream, c.stream_options], [true, { include_usage: true }]);
});

test('tool calls and their answers, reasoning left out, pictures after the answers', () => {
  const c = chat({ input: [msg('user', 'list'), { type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: 'secret' }] }, msg('assistant', 'Looking.'),
    { type: 'function_call', call_id: 'c1', name: 'ls', arguments: '{"a":1}' }, { type: 'function_call', call_id: 'c2', name: 'see', namespace: 'pics', arguments: '{}' },
    { type: 'function_call_output', call_id: 'c1', output: 'a.txt' }, { type: 'function_call_output', call_id: 'c2', output: [{ type: 'input_text', text: 'seen' }, { type: 'input_image', image_url: 'data:image/png;base64,AA' }] }] });
  assert.deepStrictEqual(c.messages.slice(1), [
    { role: 'assistant', content: 'Looking.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ls', arguments: '{"a":1}' } }, { id: 'c2', type: 'function', function: { name: 'pics__see', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'a.txt' }, { role: 'tool', tool_call_id: 'c2', content: 'seen' },
    { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }]);
  assert.doesNotMatch(JSON.stringify(c), /secret/);
});

test('tools: functions, groups and plain-text tools go over; web search is left out; others are refused', () => {
  const t = toChat({ model: 'm', input: 'x', parallel_tool_calls: false, tool_choice: { type: 'function', name: 'ls' }, tools: [{ type: 'function', name: 'ls', description: 'd', parameters: { type: 'object', properties: { a: {} } }, strict: false },
    { type: 'namespace', name: 'agents', tools: [{ type: 'function', name: 'close', parameters: {} }] }, { type: 'custom', name: 'patch', description: 'Edit', format: { type: 'grammar', syntax: 'lark', definition: 'start: X' } }, { type: 'web_search', external_web_access: false }] });
  assert.deepStrictEqual(t.chat.tools.map(x => x.function.name), ['ls', 'agents__close', 'patch']);
  assert.match(t.chat.tools[2].function.description, /lark grammar:\nstart: X/);
  assert.deepStrictEqual(t.left, ['web_search']); assert.strictEqual(t.chat.parallel_tool_calls, false);
  assert.deepStrictEqual(t.chat.tool_choice, { type: 'function', function: { name: 'ls' } });
  assert.throws(() => chat({ input: 'x', tools: [{ type: 'file_search' }] }), e => e instanceof Refused && /"file_search"/.test(e.message));
  assert.throws(() => chat({ input: 'x', tools: [{ type: 'web_search' }], tool_choice: 'required' }), /none that a model/);
  const only = chat({ input: 'x', tools: [{ type: 'web_search' }], tool_choice: 'auto' }); assert.ok(!('tools' in only) && !('tool_choice' in only));
  const long = toChat({ model: 'm', input: 'x', tools: [{ type: 'function', name: 'n'.repeat(100) }] }); assert.strictEqual(long.chat.tools[0].function.name.length, 64);
  assert.strictEqual(long.byName.get(long.chat.tools[0].function.name).name.length, 100);
});

test('format, length and thinking', () => {
  const c = chat({ input: 'x', max_output_tokens: 50, temperature: 0, reasoning: { effort: 'xhigh' }, text: { format: { type: 'json_schema', name: 'n', schema: { type: 'object' }, strict: true } } });
  assert.deepStrictEqual([c.max_tokens, c.temperature, c.reasoning_effort], [50, 0, 'high']);
  assert.deepStrictEqual(c.response_format, { type: 'json_schema', json_schema: { name: 'n', schema: { type: 'object' }, strict: true } });
  const off = chat({ input: 'x', reasoning: { effort: 'none' } }); assert.deepStrictEqual(off.chat_template_kwargs, { enable_thinking: false }); assert.ok(!('reasoning_effort' in off));
});

test('what cannot be done here is refused in plain words', () => {
  for (const [b, re] of [[{ input: 'x', background: true }, /background/], [{ input: 'x', conversation: 'c' }, /Conversations/], [{ input: 'x', prompt: { id: 'p' } }, /templates/], [{}, /input/], [{ input: [] }, /nothing to answer/],
    [{ input: [{ role: 'user', content: [{ type: 'input_image', file_id: 'f' }] }] }, /picture/], [{ input: [{ type: 'item_reference', id: 'i' }] }, /item itself/]]) assert.throws(() => chat(b), re);
});

const run = (pieces, b = {}, tools = []) => {
  const t = toChat({ model: 'm', input: 'x', tools }), ev = []; const w = writer({ b: { model: 'm', ...b }, model: 'm', byName: t.byName, emit: (type, d) => ev.push(JSON.parse(JSON.stringify(d))) });
  w.start(); for (const p of pieces) w.piece(p); return { ev, w };
};
test('events: thinking, text, two mixed tool calls, in order and numbered', () => {
  const { ev, w } = run([{ kind: 'think', text: 'hm' }, { kind: 'text', text: 'Hel' }, { kind: 'text', text: 'lo' }, { kind: 'tool', index: 0, id: 'c1', name: 'ls', args: '{"a"' }, { kind: 'tool', index: 1, id: 'c2', name: 'patch', args: '{"input":' }, { kind: 'tool', index: 0, args: ':1}' }, { kind: 'tool', index: 1, args: '"*** x"}' },
    { kind: 'finish', reason: 'tool_calls' }, { kind: 'usage', usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 3 } } }], {}, [{ type: 'function', name: 'ls' }, { type: 'custom', name: 'patch' }]);
  const r = w.end();
  const types = ev.map(e => e.type.replace('response.', ''));
  assert.deepStrictEqual(types, ['created', 'in_progress', 'output_item.added', 'reasoning_text.delta', 'reasoning_text.done', 'output_item.done',
    'output_item.added', 'content_part.added', 'output_text.delta', 'output_text.delta', 'output_text.done', 'content_part.done', 'output_item.done',
    'output_item.added', 'function_call_arguments.delta', 'output_item.added', 'function_call_arguments.delta',
    'function_call_arguments.done', 'output_item.done', 'custom_tool_call_input.delta', 'custom_tool_call_input.done', 'output_item.done', 'completed']);
  assert.deepStrictEqual(r.output.map(o => o.type), ['reasoning', 'message', 'function_call', 'custom_tool_call']);
  assert.deepStrictEqual([r.output[2].call_id, r.output[2].arguments, r.output[3].call_id, r.output[3].input], ['c1', '{"a":1}', 'c2', '*** x']);
  assert.deepStrictEqual(r.usage, { input_tokens: 10, input_tokens_details: { cached_tokens: 3 }, output_tokens: 4, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 14 });
  assert.deepStrictEqual(ev.map(e => e.sequence_number), ev.map((_, i) => i));
  const added = ev.filter(e => e.type.endsWith('output_item.added')), done = ev.filter(e => e.type.endsWith('output_item.done'));
  assert.deepStrictEqual(added.map(e => e.item.id).sort(), done.map(e => e.item.id).sort()); assert.deepStrictEqual(added.map(e => e.output_index), [0, 1, 2, 3]);
});

test('an answer that was cut is incomplete; one that broke is failed', () => {
  const a = run([{ kind: 'text', text: 'Hel' }, { kind: 'finish', reason: 'length' }]); const r = a.w.end();
  assert.deepStrictEqual([a.ev.at(-1).type, r.status, r.incomplete_details, r.output[0].status], ['response.incomplete', 'incomplete', { reason: 'max_output_tokens' }, 'incomplete']);
  assert.ok(r.usage.output_tokens > 0, 'counted from the text when the engine does not say');
  const b = run([{ kind: 'text', text: 'Hel' }]); const f = b.w.fail('The engine stopped.');
  assert.deepStrictEqual([b.ev.at(-1).type, f.status, f.error], ['response.failed', 'failed', { code: 'server_error', message: 'The engine stopped.' }]);
});
