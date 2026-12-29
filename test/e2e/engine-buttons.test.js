'use strict';
// The buttons on an engine's line: one with a default model has Start default, and Update beside it when there is one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startHub } = require('../harness');
const { openWindow } = require('../window');

test('an engine with a default model shows its update too', { timeout: 60000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'] }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => m.format === 'gguf'); assert.ok(model);
  await hub.api('presets/defaults/fake-a', { method: 'POST', body: { model: model.id } });
  const W = await openWindow(hub); t.after(() => W.close());
  // GitHub is not asked in tests: the answer to "Check for updates" is made here
  const ask = W.w.fetch, up = name => ({ name, how: 'single', installed: true, have: '1.0', latest: '1.1', newer: true, canInstall: true });
  const said = { count: 2, checkedAt: Date.now(), engines: { 'fake-a': up('A'), 'fake-b': up('B') } };
  W.w.fetch = (u, o) => (/\/?api\/updates(\/check)?$/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify(said), { headers: { 'Content-Type': 'application/json' } })) : ask(u, o));
  W.get("go('engines')"); (await W.until(() => W.button('Check for updates'), 'Check for updates')).click();
  const says = id => W.doc.querySelector(`[data-engine="${id}"] .c-acts`).querySelectorAll('button').slice(1).map(b => b.textContent);
  await W.until(() => says('fake-b').includes('Update'), 'the update to show');
  assert.deepEqual(says('fake-a'), ['Start default', 'Update']); assert.deepEqual(says('fake-b'), ['Update']);
  assert.equal(W.doc.querySelector('[data-engine="fake-a"] .btn.go').textContent, 'Start default', 'one of them stands out');
});
