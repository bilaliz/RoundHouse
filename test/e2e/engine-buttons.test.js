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
  assert.deepEqual(says('fake-a'), ['Start default', 'Update']); assert.deepEqual(says('fake-b'), ['Start', 'Update'], 'a way to start stays beside the update');
  assert.equal(W.doc.querySelector('[data-engine="fake-a"] .btn.go').textContent, 'Start default', 'one of them stands out');
});

test('Start on an engine lists the models it runs, and opens the start sheet for the one chosen on that engine', { timeout: 60000 }, async t => {
  const { tinyGguf } = require('../harness'), path = require('path');
  const hub = await startHub({ engines: ['fake-a', 'fake-b'] }); t.after(() => hub.stop());
  const W = await openWindow(hub, { view: 'engines' }); t.after(() => W.close());
  const btn = (id, text) => W.doc.querySelector(`[data-engine="${id}"] .c-acts`)?.querySelectorAll('button').find(b => b.textContent === text);
  // one model: nothing to choose
  (await W.until(() => btn('fake-b', 'Start'), 'Start')).click(); await W.until(() => W.doc.querySelector('.sheet .engine-opt.on')?.dataset.id === 'fake-b', 'the start sheet, on this engine'); W.get('closeSheet()');
  tinyGguf(path.join(hub.dir, 'models', 'second-Q4_K_M.gguf'), 'Second'); await hub.api('library/rescan', { method: 'POST' }); W.get("api('library').then(l => { S.lib = l; renderMain(); })");
  await W.until(() => W.get('S.lib.models.length') === 2 && btn('fake-a', 'Start'), 'both models'); btn('fake-a', 'Start').click();
  const rows = () => W.doc.querySelectorAll('.start-on-row'); await W.until(() => rows().length === 2, 'the list');
  [...rows()].find(r => /second/i.test(r.textContent)).querySelector('button').click();
  await W.until(() => /second/i.test(W.doc.querySelector('.sheet h2')?.textContent || '') && W.doc.querySelector('.sheet .engine-opt.on')?.dataset.id === 'fake-a', 'the start sheet of the one chosen'); assert.deepEqual(W.errors, []);
});

test('Update all asks once, names what is left out, and says how it goes', { timeout: 60000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'] }); t.after(() => hub.stop());
  const W = await openWindow(hub); t.after(() => W.close());
  const ask = W.w.fetch, json = o => Promise.resolve(new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } })), up = name => ({ name, how: 'single', installed: true, have: '1.0', latest: '1.1', newer: true, canInstall: true });
  let all = null, sent = null; const names = ['A', 'B'];
  W.w.fetch = async (u, o) => { u = String(u);
    if (/api\/updates(\/check)?$/.test(u)) return json({ count: 2, checkedAt: Date.now(), engines: { 'fake-a': up('A'), 'fake-b': up('B') } });
    if (/api\/updates\/all$/.test(u)) { if (!o || (o.method || 'GET') === 'GET') return json({ items: names.map((name, k) => ({ id: name, name, have: '1.0', latest: '1.1', size: 2e9, running: k === 1, skip: null })), hand: [{ id: 'c', name: 'Cee', latest: '2', note: 'It has an installer.' }] });
      sent = JSON.parse(o.body); all = { items: [{ id: 'A', name: 'A', state: 'updating' }, { id: 'B', name: 'B', state: 'waiting' }], endedAt: null, halting: false }; return json({ all }); }
    const r = await ask(u, o); if (!/api\/status/.test(u)) return r; const s = await r.json(); s.features = { ...s.features, updates: { count: 2, checking: false, jobs: [], fetched: 1, all } }; return json(s); };
  W.get("go('engines')"); (await W.until(() => W.button('Check for updates'), 'Check for updates')).click();
  (await W.until(() => W.button('Update all'), 'Update all')).click();
  await W.until(() => /Update 2 engines\?/.test(W.doc.querySelector('.dialog')?.textContent || ''), 'the question'); const q = W.doc.querySelector('.dialog');
  assert.match(q.textContent, /Stop the models running on B first/); assert.match(q.textContent, /Left out: Cee: It has an installer\./); W.button('Update them all', q).click();
  await W.until(() => /Updating A, 1 of 2/.test(W.doc.querySelector('.upd-all')?.textContent || ''), 'how it goes'); assert.deepEqual(sent, { stop: false }, 'nothing is stopped unless it is ticked');
  all = { items: [{ id: 'A', name: 'A', state: 'done' }, { id: 'B', name: 'B', state: 'skipped', error: 'A model was running on it.' }], endedAt: 1, halting: false };
  await W.until(() => /1 engine updated.*B: A model was running on it/.test(W.doc.querySelector('.upd-all').textContent), 'how it ended'); assert.deepEqual(W.errors, []);
});
