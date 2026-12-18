'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');

test('start an engine, chat through the gateway, see the performance record', { timeout: 60000 }, async t => {
  const hub = await startHub();
  t.after(() => hub.stop());

  const lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  assert.ok(model, `test model not in the library: ${JSON.stringify(lib.models.map(m => m.name))}`);

  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'the engine to be ready');

  // the recorder opens a run on its next sample (every 3 s); answers before that are not recorded
  await waitFor(async () => ((await hub.api(`perf/model/${encodeURIComponent(model.id)}`)).live || []).length, 10000, 'the run record');

  // non-streaming and streaming answers through the one gateway address
  const ask = stream => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: instance.alias, stream, max_tokens: 8, messages: [{ role: 'user', content: 'one two three four five six seven eight' }] }) });
  const plain = await ask(false); assert.strictEqual(plain.status, 200);
  const answer = await plain.json();
  assert.strictEqual(answer.choices[0].message.content.split(' ').length, 8);
  const streamed = await (await ask(true)).text();
  assert.match(streamed, /data: \[DONE\]/);

  // unknown engine addresses are not passed on
  assert.strictEqual((await fetch(`${hub.base}/v1/slots`)).status, 404);

  // the performance recorder saw both answers
  const perf = await waitFor(async () => { const r = await hub.api(`perf/model/${encodeURIComponent(model.id)}`); const live = (r.live || [])[0]; return live && (live.requests || []).length >= 2 && live; }, 10000, 'two recorded answers');
  assert.ok(perf.requests.every(q => q.status === 200), JSON.stringify(perf.requests));
  assert.ok(perf.requests.some(q => q.completion === 8), 'completion tokens recorded');
});
