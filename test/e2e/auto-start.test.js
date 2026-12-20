'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startHub } = require('../harness');

// A model nobody has started, set as a default or saved a preset for: an app asks for it by name, and the one
// installed engine that runs it starts it by itself.
test('a model never set up starts by name on the engine that runs it', { timeout: 60000 }, async t => {
  const hub = await startHub();
  t.after(() => hub.stop());

  const lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  assert.ok(model, 'test model in the library');
  assert.deepStrictEqual(model.runs, ['fake']);

  // apps see it in the model list before it was ever started
  const listed = await (await fetch(`${hub.base}/v1/models`)).json();
  assert.ok(listed.data.some(x => x.id === model.name), JSON.stringify(listed.data.map(x => x.id)));

  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model.name, max_tokens: 4, messages: [{ role: 'user', content: 'one two three four' }] }) });
  const text = await r.text();
  assert.strictEqual(r.status, 200, text);
  assert.strictEqual(JSON.parse(text).choices[0].message.content.split(' ').length, 4);

  const inst = (await hub.api('status')).instances.find(i => i.model === model.id);
  assert.ok(inst && inst.engine === 'fake' && inst.status === 'ready', JSON.stringify(inst));
});
