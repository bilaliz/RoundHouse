'use strict';
// Tool calls on the Anthropic and Ollama addresses: several calls written at the same time arrive whole, and one that cannot
// be read is never passed on as a call without arguments.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub } = require('../harness');

const TOOLS = [{ name: 'write', args: { file: 'a.txt', text: 'first, with a "quote"' } }, { name: 'read', args: { file: 'b.txt' } }, { name: 'list' }];

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-tools-')), file = path.join(dir, 'reply.txt'); const script = s => fs.writeFileSync(file, `<<STEPS>>${JSON.stringify([s])}`); script({ text: 'hi' });
  const hub = await startHub({ env: { FAKE_REPLY_FILE: file } }); t.after(async () => { await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const name = (await hub.api('tools/summary')).models[0].name;
  const post = (p, body) => fetch(`${hub.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: name, messages: [{ role: 'user', content: 'go' }], ...body }) });
  // what an app puts together from the stream; a piece for a block that is not open is a fault
  const stream = async () => {
    const text = await (await post('/v1/messages', { max_tokens: 100, stream: true })).text(); const blocks = []; let open = null, stop = null, error = null;
    for (const line of text.split('\n').filter(l => l.startsWith('data:'))) {
      const e = JSON.parse(line.slice(5));
      if (e.type === 'content_block_start') { assert.equal(open, null); assert.equal(e.index, blocks.length); open = e.index; blocks.push({ ...e.content_block, json: '' }); }
      else if (e.type === 'content_block_delta') { assert.equal(e.index, open); const b = blocks[open], d = e.delta; if (d.type === 'input_json_delta') b.json += d.partial_json; else b.text = (b.text || '') + (d.text || ''); }
      else if (e.type === 'content_block_stop') { assert.equal(e.index, open); open = null; }
      else if (e.type === 'message_delta') stop = e.delta.stop_reason; else if (e.type === 'error') error = e.error;
    }
    return { blocks, stop, error };
  };
  return { script, post, stream };
}

test('several tool calls written at the same time arrive whole', { timeout: 60000 }, async t => {
  const H = await setup(t); H.script({ text: 'I will.', tools: TOOLS, late: 'Done.' });
  const s = await H.stream(); assert.deepEqual(s.blocks.map(b => b.type), ['text', 'tool_use', 'tool_use', 'tool_use', 'text']); assert.equal(s.stop, 'tool_use'); assert.equal(s.blocks[4].text, 'Done.');
  assert.deepEqual(s.blocks.filter(b => b.type === 'tool_use').map(b => ({ name: b.name, args: JSON.parse(b.json || '{}') })), TOOLS.map(x => ({ name: x.name, args: x.args || {} })));
  const whole = await (await H.post('/v1/messages', { max_tokens: 100 })).json(); assert.deepEqual(whole.content.filter(b => b.type === 'tool_use').map(b => b.input), TOOLS.map(x => x.args || {})); assert.equal(whole.stop_reason, 'tool_use');
  const o = await (await H.post('/api/chat', { stream: false })).json(); assert.deepEqual(o.message.tool_calls.map(c => c.function.arguments), TOOLS.map(x => x.args || {}));
});

test('a call that cannot be read is an error, not a call without arguments', { timeout: 60000 }, async t => {
  const H = await setup(t); H.script({ tools: [{ name: 'delete', raw: '{"folder": "old' }] });
  let r = await H.post('/v1/messages', { max_tokens: 100 }); assert.equal(r.status, 502); assert.match((await r.json()).error.message, /"delete" that cannot be read/);
  r = await H.post('/api/chat', { stream: false }); assert.equal(r.status, 502); assert.match((await r.json()).error, /"delete"/);
  assert.match(await (await H.post('/api/chat', { stream: true })).text(), /cannot be read/);
  const s = await H.stream(); assert.equal(s.blocks[0].json, '{"folder": "old', 'an app that reads along sees what was written');
  // cut off by the length limit: said so, on every address
  H.script({ text: 'Now.', tools: [{ name: 'delete', raw: '{"folder": "old' }], finish: 'length' });
  assert.equal((await H.stream()).stop, 'max_tokens');
  const whole = await (await H.post('/v1/messages', { max_tokens: 100 })).json(); assert.equal(whole.stop_reason, 'max_tokens'); assert.deepEqual(whole.content.map(b => b.type), ['text']);
  const o = await (await H.post('/api/chat', { stream: false })).json(); assert.equal(o.done_reason, 'length'); assert.equal(o.message.tool_calls, undefined);
  // the JSON packed into a string once more
  H.script({ tools: [{ name: 'read', raw: JSON.stringify('{"file":"b.txt"}') }] });
  assert.deepEqual((await (await H.post('/v1/messages', { max_tokens: 100 })).json()).content[0].input, { file: 'b.txt' });
});
