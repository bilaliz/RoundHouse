'use strict';
// OpenAI's Responses format in front of an engine that has only chat completions (lib/features/responses.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { startHub, waitFor } = require('../harness');

const events = text => text.split('\n\n').filter(Boolean).map(b => { const [e, d] = b.split('\n'); const data = JSON.parse(d.slice(6)); assert.strictEqual(e, `event: ${data.type}`); return data; });

test('the Responses format: whole, streamed, tools, earlier answers, load on demand, failures', { timeout: 90000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-responses-')); const file = path.join(dir, 'reply.txt'); const script = s => fs.writeFileSync(file, typeof s === 'string' ? s : `<<STEPS>>${JSON.stringify(s)}`);
  script([{ think: 'It greets.', text: 'Hello there' }]);
  const hub = await startHub({ config: { answers: { all: { temperature: 0.3 }, models: {} } }, env: { FAKE_REPLY_FILE: file } }); t.after(async () => { await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const model = (await hub.api('tools/summary')).models[0];
  const post = (body, headers = {}, p = '/v1/responses') => fetch(`${hub.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  // a refusal has the format's own shape, not a stream
  let r = await post({ model: 'no-such-model', input: 'x', stream: true }), j = await r.json(); assert.strictEqual(r.status, 404, JSON.stringify(j)); assert.ok(j.error.message && j.error.type);
  // nothing runs yet: the model named is loaded for the request
  r = await post({ model: model.name, input: 'Say hello', instructions: 'Be kind.' }, { 'user-agent': 'codex_exec/9.9' }); j = await r.json();
  assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.deepStrictEqual([j.object, j.status, j.output.map(o => o.type)], ['response', 'completed', ['reasoning', 'message']]);
  assert.strictEqual(j.output[1].content[0].text, 'Hello there'); assert.deepStrictEqual([j.usage.input_tokens, j.usage.output_tokens, j.usage.input_tokens_details.cached_tokens], [120, 9, 20]);
  const run = await waitFor(async () => (await hub.api('tools/summary')).running.find(x => x.state === 'ready'), 5000, 'the running model');
  const engine = (await hub.api('status')).instances.find(i => i.id === run.id); const sent = async () => (await (await fetch(`http://127.0.0.1:${engine.port}/debug/body`)).json()).last;
  assert.deepStrictEqual((await sent()).messages, [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'Say hello' }]);

  // the person's own settings for answers were filled in
  assert.strictEqual((await sent()).temperature, 0.3); assert.match(r.headers.get('x-roundhouse-defaults'), /temperature=0\.3/);
  // an earlier answer continued by its id
  r = await post({ model: run.name, input: 'And again', previous_response_id: j.id }); const k = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(k));
  assert.deepStrictEqual((await sent()).messages.map(m => [m.role, m.content]), [['user', 'Say hello'], ['assistant', 'Hello there'], ['user', 'And again']]);
  assert.strictEqual((await (await fetch(`${hub.base}/v1/responses/${k.id}`)).json()).id, k.id);
  assert.strictEqual((await (await fetch(`${hub.base}/v1/responses/${k.id}`, { method: 'DELETE' })).json()).deleted, true);
  assert.strictEqual((await fetch(`${hub.base}/v1/responses/${k.id}`)).status, 404);
  r = await post({ model: run.name, input: 'x', previous_response_id: 'resp_gone' }); assert.strictEqual(r.status, 400); assert.deepStrictEqual((await r.json()).error.code, 'previous_response_not_found');

  // a tool call and its answer, streamed
  script([{ text: 'Looking. ', tools: [{ name: 'ls', args: { dir: '.' } }, { name: 'ls', args: { dir: 'b' } }] }, { text: 'Two files.' }]);
  const tools = [{ type: 'function', name: 'ls', parameters: { type: 'object', properties: { dir: { type: 'string' } } } }, { type: 'web_search' }]; const input = [{ role: 'user', content: 'What is here?' }];
  r = await post({ model: run.name, stream: true, store: false, input, tools }); assert.match(r.headers.get('content-type'), /event-stream/);
  let ev = events(await r.text()); let last = ev.at(-1);
  assert.strictEqual(ev[0].type, 'response.created'); assert.strictEqual(last.type, 'response.completed'); assert.strictEqual(last.response.id, ev[0].response.id);
  const calls = last.response.output.filter(o => o.type === 'function_call'); assert.deepStrictEqual(calls.map(c => c.arguments), ['{"dir":"."}', '{"dir":"b"}']);
  assert.strictEqual((await fetch(`${hub.base}/v1/responses/${last.response.id}`)).status, 404, '"store": false keeps nothing');
  r = await post({ model: run.name, stream: true, input: [...input, ...last.response.output, ...calls.map(c => ({ type: 'function_call_output', call_id: c.call_id, output: 'a, b' }))], tools });
  ev = events(await r.text()); assert.strictEqual(ev.filter(e => e.type === 'response.output_text.delta').map(e => e.delta).join(''), 'Two files.');
  const m = (await sent()).messages; assert.deepStrictEqual(m.map(x => x.role), ['user', 'assistant', 'tool', 'tool']); assert.strictEqual(m[1].tool_calls[1].id, m[3].tool_call_id);

  // the engine drops partway: failed, not a silent end
  script('one two three <<CUT>>');
  ev = events(await (await post({ model: run.name, stream: true, input: 'x' })).text()); assert.strictEqual(ev.at(-1).type, 'response.failed'); assert.match(ev.at(-1).response.error.message, /stopped/);
  // refusals in the format's own shape
  r = await post({ model: run.name, input: 'x', tools: [{ type: 'file_search' }] }); assert.strictEqual(r.status, 400);
  assert.strictEqual((await post('nonsense')).status, 400);

  const log = await waitFor(async () => { const x = JSON.stringify(await hub.api('metrics/requests')); return /"api":"responses"/.test(x) && x; }, 5000, 'the request log');
  assert.match(log, /"app":"Codex"/);
});

test('an engine with its own Responses address gets the request as it is; one with its own thinking field gets that', { timeout: 60000 }, async t => {
  const plug = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/fake.json'), 'utf8'));
  const hub = await startHub({ engines: [{ ...plug, id: 'own', name: 'Own', responses: 'native' }, { ...plug, id: 'think', name: 'Think', answers: { thinking: { effort: { field: 'chat_template_kwargs.level', values: ['low', 'max'] }, off: { think: false } } } }] }); t.after(() => hub.stop());
  const model = (await hub.api('tools/summary')).models[0]; const post = body => fetch(`${hub.base}/v1/responses`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const a = (await hub.api('tools/start', { method: 'POST', body: { model: model.id, engine: 'own', waitMs: 20000 } })).running;
  const r = await post({ model: a.name, input: 'x' }); assert.strictEqual(r.status, 404); assert.match(await r.text(), /not found: \/v1\/responses/, 'the engine itself was asked');
  await hub.api('tools/stop', { method: 'POST', body: { id: a.id } });
  const b = (await hub.api('tools/start', { method: 'POST', body: { model: model.id, engine: 'think', waitMs: 20000 } })).running; const port = (await hub.api('status')).instances.find(i => i.id === b.id).port;
  const sent = async effort => { await (await post({ model: b.name, input: 'x', max_output_tokens: 3, reasoning: { effort } })).text(); const l = (await (await fetch(`http://127.0.0.1:${port}/debug/body`)).json()).last; return [l.reasoning_effort, l.chat_template_kwargs, l.think]; };
  assert.deepStrictEqual(await sent('max'), [undefined, { level: 'max' }, undefined]);
  assert.deepStrictEqual(await sent('medium'), [undefined, undefined, undefined], 'a level it does not know is not sent');
  assert.deepStrictEqual(await sent('none'), [undefined, undefined, false]);
});
